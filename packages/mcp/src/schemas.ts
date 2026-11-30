/**
 * A tool's input and output JSON Schemas, made once from its operation's
 * schemas when the door starts.
 *
 * Two things are added to what the operation declares:
 *
 * - every tool takes `format` (`concise`, the default, or `detailed`), which
 *   decides how much of the result an answer carries;
 * - a list tool (one whose input takes `limit` and `after`, the operation
 *   list's paging words) answers with `page` beside its result, holding the
 *   cursor for the next page.
 *
 * @module schemas
 * @experimental
 */
import type { AgentOperation } from "./operation";

/** The JSON Schema dialect tools are described in, the protocol's default. */
const JSON_SCHEMA_TARGET = "draft-2020-12";

/** The input property that picks how much an answer carries. */
export const FORMAT_KEY = "format";

/** The two answer formats; the first is the default. */
export const FORMATS: readonly ["concise", "detailed"] = [
  "concise",
  "detailed",
] as const;

export type AnswerFormat = (typeof FORMATS)[number];

/** The input properties that make a tool a list tool. */
export const LIMIT_KEY = "limit";
export const AFTER_KEY = "after";

/** The output property a list tool's page travels in. */
export const PAGE_KEY = "page";

/** The page size when a call names none, and the most a call may ask for. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

type JsonSchema = Readonly<Record<string, unknown>>;

const FORMAT_PROPERTY: JsonSchema = {
  type: "string",
  enum: [...FORMATS],
  default: "concise",
  description:
    "How much the answer carries: `concise` (the default) gives the fields that identify each item; `detailed` gives every field.",
};

const LIMIT_PROPERTY: JsonSchema = {
  type: "integer",
  minimum: 1,
  maximum: MAX_PAGE_SIZE,
  default: DEFAULT_PAGE_SIZE,
  description: `How many items one page holds: ${DEFAULT_PAGE_SIZE} unless given, at most ${MAX_PAGE_SIZE}.`,
};

const AFTER_PROPERTY: JsonSchema = {
  type: "string",
  description:
    "The `page.next` cursor from the previous answer, to get the page after it. Send it with the same other inputs as the call that returned it.",
};

const PAGE_PROPERTY: JsonSchema = {
  type: "object",
  description:
    "Where the list stands. `next` is the cursor for the next page (send it back as `after`), or null on the last page.",
  properties: {
    next: { type: ["string", "null"] },
    limit: { type: "integer" },
    total: { type: "integer" },
    truncated: { type: "boolean" },
  },
  required: ["next", "limit"],
  additionalProperties: false,
};

/** A tool's two schemas, and whether it pages. */
export interface ToolSchemas {
  readonly input: JsonSchema;
  readonly output: JsonSchema;
  readonly paged: boolean;
}

/**
 * A frozen copy, so a schema handed to every request can't be changed by one.
 * Built from entries rather than by assignment, as every copy here is, so a
 * property named `__proto__` stays a property instead of setting the copy's
 * prototype.
 */
function frozen<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(entry => frozen<unknown>(entry))) as T;
  }
  if (typeof value === "object" && value !== null) {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          frozen<unknown>(entry),
        ])
      )
    ) as T;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A property's schema: an object, or `true` or `false` (a property that takes
 * anything, or nothing), which JSON Schema allows and which keep their meaning.
 */
export type PropertySchema = JsonSchema | boolean;

/** The properties of an object schema, or `undefined` when it has none to read. */
export function propertiesOf(
  schema: JsonSchema
): Readonly<Record<string, PropertySchema>> | undefined {
  const properties = schema.properties;
  if (!isRecord(properties)) return undefined;
  return Object.fromEntries(
    Object.entries(properties).filter(
      (entry): entry is [string, PropertySchema] =>
        isRecord(entry[1]) || typeof entry[1] === "boolean"
    )
  );
}

/** A property schema as an object to read keywords from: `{}` for `true` or `false`. */
export function schemaObject(schema: PropertySchema | undefined): JsonSchema {
  return isRecord(schema) ? schema : {};
}

/** Whether `schema` describes an object (by its `type`, or with no type at all). */
function describesObject(schema: JsonSchema): boolean {
  return schema.type === undefined || schema.type === "object";
}

/** One side of an operation's schema as JSON Schema, or the problem converting it. */
function describedSide(
  operation: AgentOperation,
  side: "input" | "output",
  label: string
): JsonSchema | string {
  const converter = operation[side]["~standard"].jsonSchema;
  if (!converter) {
    return `${label}: its ${side} schema can't describe itself as JSON Schema; declare it with a library that implements ~standard.jsonSchema (Zod 4.2 or later)`;
  }
  try {
    return converter[side]({ target: JSON_SCHEMA_TARGET });
  } catch {
    return `${label}: its ${side} schema failed to convert to JSON Schema`;
  }
}

/** Where a schema keeps definitions a reference can name: 2020-12's and draft-07's. */
const DEFINITION_KEYS: readonly string[] = ["$defs", "definitions"];

/** Keywords that may sit beside a root reference: they only describe it. */
const ROOT_REFERENCE_COMPANIONS: ReadonlySet<string> = new Set([
  "$schema",
  "$comment",
  "title",
  "description",
  ...DEFINITION_KEYS,
]);

/** The definition the operation's own root is kept under when its references point at it. */
const OPERATION_ROOT = "nextlyMcpOperationRoot";

/** Keywords whose value is one schema. */
const SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "items",
  "additionalItems",
  "contains",
  "additionalProperties",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);

/** Keywords whose value is a list of schemas (`items` is one in draft-07). */
const SCHEMA_LIST_KEYWORDS: ReadonlySet<string> = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
  "items",
]);

/**
 * Keywords whose value maps names to schemas. A name there is a property's or
 * a definition's, never a keyword: a property called `default` holds a schema.
 */
const SCHEMA_MAPS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependencies",
  ...DEFINITION_KEYS,
]);

/**
 * Keywords that name a schema so a reference can reach it by that name rather
 * than by its place. On the root, such a reference would reach the extended
 * root whatever the adapter does with references by place.
 */
const ROOT_NAMES: readonly string[] = [
  "$anchor",
  "$dynamicAnchor",
  "$recursiveAnchor",
];

/**
 * Whether `root` declares a name a reference could reach it by: an `$anchor`
 * or `$dynamicAnchor` (a name), or `$recursiveAnchor: true`. A
 * `$recursiveAnchor` of `false` declares nothing.
 */
function declaresRootName(root: JsonSchema): boolean {
  return (
    typeof root.$anchor === "string" ||
    typeof root.$dynamicAnchor === "string" ||
    root.$recursiveAnchor === true
  );
}

/**
 * A reference's fragment as a JSON Pointer reads it, its URI escapes decoded
 * (`#/%24defs/Child` is `#/$defs/Child`), or `undefined` for a reference that
 * isn't text or has a malformed escape.
 */
function decodedRef(ref: unknown): string | undefined {
  if (typeof ref !== "string") return undefined;
  try {
    return decodeURIComponent(ref);
  } catch {
    return undefined;
  }
}

/** The definition `ref` names in `schema` (`#/$defs/Name`), if it names one. */
function definitionAt(
  schema: JsonSchema,
  ref: unknown
): JsonSchema | undefined {
  const decoded = decodedRef(ref);
  if (decoded === undefined) return undefined;
  const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(decoded);
  if (!match) return undefined;
  const [, where = "", escaped = ""] = match;
  const definitions = schema[where];
  // A JSON Pointer writes `~` as `~0` and `/` as `~1`.
  const name = escaped.replace(/~1/g, "/").replace(/~0/g, "~");
  if (!isRecord(definitions) || !Object.hasOwn(definitions, name)) {
    return undefined;
  }
  const target = definitions[name];
  return isRecord(target) ? target : undefined;
}

/**
 * `schema` with a root reference read in place: a schema declared with an ID
 * (Zod's `.meta({ id })`) describes itself as `{ $ref: "#/$defs/Id", $defs }`,
 * and the adapter reads and extends the root's own keywords, so it takes the
 * definition's. Its definitions stay where they are, so every other reference
 * still finds them. A root reference to anything else, or with keywords that
 * do more than describe beside it, can't be read in place: `undefined`. Nor
 * can one to a definition that is a resource of its own (`$id`): its own
 * references resolve against it, and moved to the root they would resolve
 * against the document instead.
 */
function rootInPlace(schema: JsonSchema): JsonSchema | undefined {
  if (!Object.hasOwn(schema, "$ref")) return schema;
  const target = definitionAt(schema, schema.$ref);
  const others = Object.keys(schema).filter(
    key => key !== "$ref" && !ROOT_REFERENCE_COMPANIONS.has(key)
  );
  if (
    !target ||
    Object.hasOwn(target, "$ref") ||
    Object.hasOwn(target, "$id") ||
    others.length > 0
  ) {
    return undefined;
  }
  const { $ref: _ref, ...companions } = schema;
  return { ...target, ...companions };
}

/**
 * Whether `ref` points into the schema's root rather than at one of its
 * definitions, read as a JSON Pointer with its URI escapes decoded.
 */
function pointsAtRoot(ref: unknown): ref is string {
  const decoded = decodedRef(ref);
  return (
    decoded !== undefined &&
    (decoded === "#" ||
      (decoded.startsWith("#/") &&
        !DEFINITION_KEYS.some(key => decoded.startsWith(`#/${key}/`))))
  );
}

/**
 * A subschema with every reference into the document's root pointed at the
 * kept copy of it instead. A subschema with an `$id` is a resource of its own:
 * `#` inside it is that resource, not the document's root, so it is left as
 * it is. Anything that isn't a schema object (`true`, `false`) has nothing to
 * re-home.
 */
function rehomed(schema: unknown): unknown {
  if (!isRecord(schema) || Object.hasOwn(schema, "$id")) return schema;
  return rehomedKeywords(schema);
}

/**
 * `schema`'s keywords with their references into the root re-homed. Walked by
 * position, as a schema is read: only the keywords JSON Schema defines as
 * holding schemas are walked into. Every other keyword's value is data or an
 * annotation (`default`, `examples`, an `x-` extension), kept as it is even
 * when it holds something shaped like a `$ref`.
 */
function rehomedKeywords(schema: JsonSchema): JsonSchema {
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      rehomedKeyword(key, value),
    ])
  );
}

/** One keyword's value with its references into the root re-homed. */
function rehomedKeyword(key: string, value: unknown): unknown {
  if (key === "$ref") {
    return pointsAtRoot(value)
      ? `#/$defs/${OPERATION_ROOT}${value.slice(1)}`
      : value;
  }
  if (SCHEMA_MAPS.has(key) && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, rehomed(entry)])
    );
  }
  if (SCHEMA_LIST_KEYWORDS.has(key) && Array.isArray(value)) {
    return value.map(rehomed);
  }
  return SCHEMA_KEYWORDS.has(key) ? rehomed(value) : value;
}

/**
 * Whether any reference inside `schema` points into the root: whether
 * re-homing changes anything, so the two can never disagree on what a
 * reference into the root is.
 */
function refersToRoot(schema: JsonSchema): boolean {
  return JSON.stringify(rehomedKeywords(schema)) !== JSON.stringify(schema);
}

/** What stops one side of a schema being extended, worded for its tool. */
interface SideProblems {
  readonly rootReference: string;
  readonly rootNamed: string;
  readonly taken: string;
}

function sideProblems(label: string, side: "input" | "output"): SideProblems {
  return {
    rootReference: `${label}: its ${side} schema's root is a reference the adapter can't read in place; only a reference to one of the schema's own definitions, which has no $id of its own, with nothing beside it but descriptions, can be`,
    rootNamed: `${label}: its ${side} schema's root declares a name (${ROOT_NAMES.join(", ")}) a reference could reach it by, so the properties the adapter adds would reach that reference too`,
    taken: `${label}: its ${side} schema already has a definition called "${OPERATION_ROOT}", which the adapter keeps the schema's root under`,
  };
}

/**
 * `schema` as the tool serves it: its root reference read in place where it
 * can be, and, when the adapter extends it (`extended`), ready for that. The
 * adapter adds properties at the root (`format`, and `page` on a list's
 * answer), so a reference into the root (`"#"`, which a recursive schema
 * without an ID uses) would take them in too: every nested child of a list
 * would have to carry `page`. So when one does, the root as the operation
 * declared it is kept as a definition of its own, and those references point
 * there instead. A side the adapter doesn't extend is served as declared
 * when its root can't be read in place.
 */
function readyToExtend(
  schema: JsonSchema,
  problems: SideProblems,
  extended: boolean
): JsonSchema | string {
  const root = rootInPlace(schema);
  if (root === undefined) return extended ? problems.rootReference : schema;
  if (!extended) return root;
  if (declaresRootName(root)) return problems.rootNamed;
  if (!refersToRoot(root)) return root;
  const { $defs, ...own } = root;
  const definitions = isRecord($defs) ? $defs : {};
  if (Object.hasOwn(definitions, OPERATION_ROOT)) return problems.taken;
  // The root is the document itself, so its own `$id` is no boundary here.
  const home = rehomedKeywords(own);
  // The kept copy is a plain definition: the document's own dialect, base
  // address and definitions stay on the root, where references resolve.
  const kept = Object.fromEntries(
    Object.entries(home).filter(
      ([key]) =>
        key !== "$schema" && key !== "$id" && !DEFINITION_KEYS.includes(key)
    )
  );
  return {
    ...home,
    // Walked as the map it is: a definition called `default` is a schema.
    $defs: {
      ...(rehomedKeyword("$defs", definitions) as JsonSchema),
      [OPERATION_ROOT]: kept,
    },
  };
}

/**
 * What an object schema's limits on its keys become once the adapter adds the
 * property `added` beside the operation's own: `maxProperties` counts it, and
 * `propertyNames` lets its name through. It is no part of what the operation
 * counted or named, so without this a call or an answer carrying it would
 * break the operation's own limits.
 *
 * Only a property that is there earns the extra count. One that is always
 * there (`page` on a list's answer) raises the limit outright. An optional one
 * (`format` on a call) raises it only when present, so a call without it is
 * held to the operation's own limit, as the operation's own check holds it.
 */
function keyLimitsWith(
  schema: JsonSchema,
  added: string,
  alwaysPresent: boolean
): JsonSchema {
  const max = schema.maxProperties;
  const ownAllOf = Array.isArray(schema.allOf) ? schema.allOf : [];
  const counted =
    typeof max !== "number"
      ? {}
      : alwaysPresent
        ? { maxProperties: max + 1 }
        : {
            maxProperties: max + 1,
            allOf: [
              ...ownAllOf,
              {
                if: { not: { required: [added] } },
                then: { maxProperties: max },
              },
            ],
          };
  return {
    ...counted,
    ...(Object.hasOwn(schema, "propertyNames")
      ? {
          propertyNames: {
            anyOf: [schema.propertyNames, { enum: [added] }],
          },
        }
      : {}),
  };
}

/** What stops a list tool's output carrying `page`, if anything. */
function pageProblem(output: JsonSchema, label: string): string | undefined {
  const properties = propertiesOf(output);
  if (!describesObject(output) || !properties) {
    return `${label}: it pages, so its output must be an object with properties to carry "${PAGE_KEY}"`;
  }
  return PAGE_KEY in properties
    ? `${label}: its output already has a "${PAGE_KEY}" property, which the adapter adds to every list`
    : undefined;
}

/** The tool's input schema: the operation's, with paging stated and `format` added. */
function toolInputSchema(
  input: JsonSchema,
  properties: Readonly<Record<string, PropertySchema>>,
  paged: boolean
): JsonSchema {
  const paging = paged
    ? {
        [LIMIT_KEY]: {
          ...schemaObject(properties[LIMIT_KEY]),
          ...LIMIT_PROPERTY,
        },
        [AFTER_KEY]: {
          ...schemaObject(properties[AFTER_KEY]),
          ...AFTER_PROPERTY,
        },
      }
    : {};
  // `limit` takes a default, so a list tool never requires it, whatever the
  // operation's own schema says; its other required inputs stay required.
  const required = Array.isArray(input.required) ? input.required : undefined;
  const toolRequired = paged
    ? required?.filter(key => key !== LIMIT_KEY)
    : required;
  return frozen({
    ...input,
    type: "object",
    ...(toolRequired === undefined ? {} : { required: toolRequired }),
    properties: { ...properties, ...paging, [FORMAT_KEY]: FORMAT_PROPERTY },
    // `format` is optional on a call.
    ...keyLimitsWith(input, FORMAT_KEY, false),
  });
}

/** The tool's output schema: the operation's, with `page` added for a list. */
function toolOutputSchema(output: JsonSchema, paged: boolean): JsonSchema {
  if (!paged) return frozen({ ...output });
  // `page` is always there on a list's answer (one without it is refused), so
  // the schema says so, beside the keys the operation already requires.
  const required = Array.isArray(output.required) ? output.required : [];
  return frozen({
    ...output,
    type: "object",
    properties: { ...propertiesOf(output), [PAGE_KEY]: PAGE_PROPERTY },
    required: [...required, PAGE_KEY],
    // `page` is on every list answer: one without it is refused.
    ...keyLimitsWith(output, PAGE_KEY, true),
  });
}

/**
 * The tool's schemas for `operation`, or the problems that stop it being
 * served. `name` only labels the problems.
 */
export function toolSchemas(
  name: string,
  operation: AgentOperation
): ToolSchemas | { readonly problems: readonly string[] } {
  const label = `The tool "${name}" (operation "${operation.id}")`;
  const describedInput = describedSide(operation, "input", label);
  const describedOutput = describedSide(operation, "output", label);
  if (
    typeof describedInput === "string" ||
    typeof describedOutput === "string"
  ) {
    return {
      problems: [describedInput, describedOutput].filter(
        (side): side is string => typeof side === "string"
      ),
    };
  }
  // Every input gains `format`, so the input is always extended.
  const input = readyToExtend(
    describedInput,
    sideProblems(label, "input"),
    true
  );
  if (typeof input === "string") return { problems: [input] };
  const properties = propertiesOf(input);
  if (!describesObject(input) || !properties) {
    return {
      problems: [`${label}: its input schema is not an object with properties`],
    };
  }
  const paged = LIMIT_KEY in properties && AFTER_KEY in properties;
  // Only a list's output gains `page`.
  const output = readyToExtend(
    describedOutput,
    sideProblems(label, "output"),
    paged
  );
  const outputProblem =
    typeof output === "string"
      ? output
      : paged
        ? pageProblem(output, label)
        : undefined;
  const problems = [
    FORMAT_KEY in properties
      ? `${label}: its input already has a "${FORMAT_KEY}" property, which the adapter adds to every tool`
      : undefined,
    outputProblem,
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length > 0 || typeof output === "string") return { problems };
  return {
    input: toolInputSchema(input, properties, paged),
    output: toolOutputSchema(output, paged),
    paged,
  };
}
