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
 * And what the tool's row in the adapter's table takes away (`ToolShape`):
 * inputs it doesn't offer, inputs it sets itself, and the property of a list's
 * result that says what `page` says.
 *
 * @module schemas
 * @experimental
 */
import type { ToolTableRow } from "./names";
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

/** `format` on a tool whose answer is never cut: one open record, or one its row keeps whole. */
const WHOLE_FORMAT_PROPERTY: JsonSchema = {
  ...FORMAT_PROPERTY,
  description: "Both formats give the whole answer here.",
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
    "Where the list stands. `next` is the cursor for the next page (send it back as `after`), or null on the last page. A page can hold no items and still have a `next`: the list goes on.",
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

/**
 * Whether `schema` describes an object whose fields it doesn't name, taking
 * any: an entry, whose fields its own collection decides.
 */
export function isOpenRecord(schema: JsonSchema): boolean {
  return (
    schema.type === "object" &&
    Object.keys(propertiesOf(schema) ?? {}).length === 0 &&
    (schema.additionalProperties === true ||
      isRecord(schema.additionalProperties))
  );
}

/** What a tool's row takes away from what its operation takes and answers. */
export type ToolShape = Pick<
  ToolTableRow,
  "leftOut" | "required" | "fixed" | "pageStatedIn" | "whole"
>;

/** The names of the operation's inputs the tool doesn't take. */
function untakenInputs(shape: ToolShape): readonly string[] {
  return [...(shape.leftOut ?? []), ...Object.keys(shape.fixed ?? {})];
}

/** What is wrong with what `shape` takes away from a tool with these schemas. */
function shapeProblems(
  label: string,
  shape: ToolShape,
  input: JsonSchema,
  output: JsonSchema
): string[] {
  const inputs = propertiesOf(input) ?? {};
  const required: readonly unknown[] = Array.isArray(input.required)
    ? input.required
    : [];
  const { pageStatedIn } = shape;
  return [
    ...untakenInputs(shape)
      .filter(name => !Object.hasOwn(inputs, name))
      .map(
        name =>
          `${label}: its row leaves out or sets the input "${name}", which its operation doesn't take`
      ),
    ...(shape.required ?? [])
      .filter(
        name =>
          !Object.hasOwn(inputs, name) || untakenInputs(shape).includes(name)
      )
      .map(
        name =>
          `${label}: its row requires the input "${name}", which the tool doesn't take`
      ),
    ...(shape.leftOut ?? [])
      .filter(name => required.includes(name))
      .map(
        name =>
          `${label}: its row leaves out the input "${name}", which its operation requires`
      ),
    ...(pageStatedIn !== undefined &&
    !Object.hasOwn(propertiesOf(output) ?? {}, pageStatedIn)
      ? [
          `${label}: its row says its page is stated in "${pageStatedIn}", which its operation's output doesn't have`,
        ]
      : []),
  ];
}

/** `schema` without the properties `names`, required or not. */
function withoutProperties(
  schema: JsonSchema,
  names: readonly string[]
): JsonSchema {
  if (names.length === 0) return schema;
  const properties = propertiesOf(schema);
  return {
    ...schema,
    ...(properties
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).filter(([key]) => !names.includes(key))
          ),
        }
      : {}),
    ...(Array.isArray(schema.required)
      ? {
          required: schema.required.filter(
            key => typeof key !== "string" || !names.includes(key)
          ),
        }
      : {}),
  };
}

/** `schema` with the inputs `names` listed as required too. */
function requiring(schema: JsonSchema, names: readonly string[]): JsonSchema {
  if (names.length === 0) return schema;
  const already: readonly unknown[] = Array.isArray(schema.required)
    ? schema.required
    : [];
  return { ...schema, required: [...new Set([...already, ...names])] };
}

/** Both described sides with what `shape` takes away gone, or what is wrong with it. */
function shapedSides(
  label: string,
  shape: ToolShape,
  input: JsonSchema,
  output: JsonSchema
):
  | { readonly input: JsonSchema; readonly output: JsonSchema }
  | { readonly problems: readonly string[] } {
  const untaken = untakenInputs(shape);
  const { pageStatedIn, required = [] } = shape;
  if (
    untaken.length === 0 &&
    required.length === 0 &&
    pageStatedIn === undefined
  ) {
    return { input, output };
  }
  // The properties of a schema declared with an ID are its definition's.
  const from = rootInPlace(input) ?? input;
  const to = rootInPlace(output) ?? output;
  const problems = shapeProblems(label, shape, from, to);
  return problems.length > 0
    ? { problems }
    : {
        input: requiring(withoutProperties(from, untaken), required),
        output: withoutProperties(
          to,
          pageStatedIn === undefined ? [] : [pageStatedIn]
        ),
      };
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
 * Keywords whose value is a reference by place. `$dynamicRef` with a JSON
 * Pointer fragment, rather than an anchor's name, resolves as `$ref` does.
 */
const REFERENCE_KEYWORDS: ReadonlySet<string> = new Set([
  "$ref",
  "$dynamicRef",
]);

/** What a relative `$id` is resolved against, so two of them compare. */
const RELATIVE_BASE = "https://nextly-mcp.invalid/";

/**
 * The fragment of `ref` when it resolves to the document whose address is
 * `base` (the root's `$id`): `https://example.com/menu.json#/properties/x`
 * against `https://example.com/menu.json` is `#/properties/x`. `undefined` for
 * any other document, or when the root has no address to compare.
 */
function fragmentInDocument(
  ref: string,
  base: string | undefined
): string | undefined {
  if (base === undefined) return undefined;
  try {
    const document = new URL(base, RELATIVE_BASE);
    const target = new URL(ref, document);
    document.hash = "";
    const hash = target.hash;
    target.hash = "";
    return target.href === document.href ? `#${hash.slice(1)}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The fragment of `ref` when it points into the document's root rather than
 * at one of its definitions: a fragment (`#`, `#/properties/x`), or an address
 * that resolves to the document itself against `base`. Read as a JSON Pointer
 * with its URI escapes decoded, so `#/%24defs/Child` is a definition.
 */
function rootFragment(
  ref: unknown,
  base: string | undefined
): string | undefined {
  if (typeof ref !== "string") return undefined;
  const fragment = ref.startsWith("#") ? ref : fragmentInDocument(ref, base);
  const decoded = decodedRef(fragment);
  const intoRoot =
    decoded !== undefined &&
    (decoded === "#" ||
      (decoded.startsWith("#/") &&
        !DEFINITION_KEYS.some(key => decoded.startsWith(`#/${key}/`))));
  return intoRoot ? fragment : undefined;
}

/**
 * A subschema with every reference into the document's root pointed at the
 * kept copy of it instead. A subschema with an `$id` is a resource of its own:
 * `#` inside it is that resource, not the document's root, so it is left as
 * it is. Anything that isn't a schema object (`true`, `false`) has nothing to
 * re-home. `base` is the document's own address, when it has one.
 */
function rehomed(schema: unknown, base: string | undefined): unknown {
  if (!isRecord(schema) || Object.hasOwn(schema, "$id")) return schema;
  return rehomedKeywords(schema, base);
}

/**
 * `schema`'s keywords with their references into the root re-homed. Walked by
 * position, as a schema is read: only the keywords JSON Schema defines as
 * holding schemas are walked into. Every other keyword's value is data or an
 * annotation (`default`, `examples`, an `x-` extension), kept as it is even
 * when it holds something shaped like a `$ref`.
 */
function rehomedKeywords(
  schema: JsonSchema,
  base: string | undefined
): JsonSchema {
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      asRehomedKeyword(schema, key, value, base),
      rehomedKeyword(key, value, base),
    ])
  );
}

/**
 * The keyword a re-homed reference is written under. A `$dynamicRef` with a
 * JSON Pointer fragment means just what `$ref` means, but some validators read
 * `$dynamicRef` by an anchor's name alone and resolve a pointer against the
 * root whatever it says, so a re-homed one is written as `$ref`, which every
 * validator reads alike. Where the schema already has a `$ref` of its own, the
 * `$dynamicRef` keeps its keyword.
 */
function asRehomedKeyword(
  schema: JsonSchema,
  key: string,
  value: unknown,
  base: string | undefined
): string {
  return key === "$dynamicRef" &&
    !Object.hasOwn(schema, "$ref") &&
    rootFragment(value, base) !== undefined
    ? "$ref"
    : key;
}

/** One keyword's value with its references into the root re-homed. */
function rehomedKeyword(
  key: string,
  value: unknown,
  base: string | undefined
): unknown {
  if (REFERENCE_KEYWORDS.has(key)) {
    const fragment = rootFragment(value, base);
    return fragment === undefined
      ? value
      : `#/$defs/${OPERATION_ROOT}${fragment.slice(1)}`;
  }
  const walk = (entry: unknown): unknown => rehomed(entry, base);
  if (SCHEMA_MAPS.has(key) && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, walk(entry)])
    );
  }
  if (SCHEMA_LIST_KEYWORDS.has(key) && Array.isArray(value)) {
    return value.map(walk);
  }
  return SCHEMA_KEYWORDS.has(key) ? walk(value) : value;
}

/** The document's own address: the root's `$id`, when it has one. */
function addressOf(root: JsonSchema): string | undefined {
  return typeof root.$id === "string" ? root.$id : undefined;
}

/**
 * Whether any reference inside `root` points into it: whether re-homing
 * changes anything, so the two can never disagree on what a reference into
 * the root is.
 */
function refersToRoot(root: JsonSchema): boolean {
  return (
    JSON.stringify(rehomedKeywords(root, addressOf(root))) !==
    JSON.stringify(root)
  );
}

/**
 * Whether `root` uses `$recursiveRef` anywhere. Its value can only be `#`, so
 * it can't be pointed at the kept root, and it resolves to the extended one.
 * Read from the schema's text: a value shaped like it in data also counts,
 * which refuses a schema the adapter could have served rather than serving one
 * wrongly.
 */
function usesRecursiveRef(root: JsonSchema): boolean {
  return JSON.stringify(root).includes('"$recursiveRef"');
}

/** What stops one side of a schema being extended, worded for its tool. */
interface SideProblems {
  readonly rootReference: string;
  readonly rootNamed: string;
  readonly recursiveRef: string;
  readonly taken: string;
}

function sideProblems(label: string, side: "input" | "output"): SideProblems {
  return {
    rootReference: `${label}: its ${side} schema's root is a reference the adapter can't read in place; only a reference to one of the schema's own definitions, which has no $id of its own, with nothing beside it but descriptions, can be`,
    rootNamed: `${label}: its ${side} schema's root declares a name (${ROOT_NAMES.join(", ")}) a reference could reach it by, so the properties the adapter adds would reach that reference too`,
    recursiveRef: `${label}: its ${side} schema uses $recursiveRef, which can only point at the root, so the properties the adapter adds would reach it too`,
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
  if (usesRecursiveRef(root)) return problems.recursiveRef;
  if (!refersToRoot(root)) return root;
  const { $defs, ...own } = root;
  const definitions = isRecord($defs) ? $defs : {};
  if (Object.hasOwn(definitions, OPERATION_ROOT)) return problems.taken;
  // The root is the document itself, so its own `$id` is no boundary here:
  // it is the address references to the root are resolved against.
  const base = addressOf(root);
  const home = rehomedKeywords(own, base);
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
      ...(rehomedKeyword("$defs", definitions, base) as JsonSchema),
      [OPERATION_ROOT]: kept,
    },
  };
}

/**
 * What an object schema's limits on its keys become once the adapter adds the
 * property `added` beside the operation's own: `maxProperties` and
 * `minProperties` count it, and `propertyNames` lets its name through. It is
 * no part of what the operation counted or named, so without this a call or an
 * answer carrying it would break the operation's own limits, or meet them in
 * place of one of the operation's own keys.
 *
 * Only a property that is there earns the extra count. One that is always
 * there (`page` on a list's answer) raises both limits outright. An optional
 * one (`format` on a call) raises them only when present, so a call is held to
 * the operation's own limits over the operation's own keys, as the operation's
 * own check holds it.
 */
function keyLimitsWith(
  schema: JsonSchema,
  added: string,
  alwaysPresent: boolean
): JsonSchema {
  return {
    ...(alwaysPresent
      ? countsWithAlways(schema)
      : countsWithWhenSent(schema, added)),
    ...(Object.hasOwn(schema, "propertyNames")
      ? {
          propertyNames: {
            anyOf: [schema.propertyNames, { enum: [added] }],
          },
        }
      : {}),
  };
}

/** A schema's own count of keys, when it states one. */
function countOf(schema: JsonSchema, keyword: string): number | undefined {
  const count = schema[keyword];
  return typeof count === "number" ? count : undefined;
}

/** The key counts with one more property that is always there: both one higher. */
function countsWithAlways(schema: JsonSchema): JsonSchema {
  const max = countOf(schema, "maxProperties");
  const min = countOf(schema, "minProperties");
  return {
    ...(max === undefined ? {} : { maxProperties: max + 1 }),
    ...(min === undefined ? {} : { minProperties: min + 1 }),
  };
}

/**
 * The key counts with one more property, `added`, that is there only when
 * sent. The most keys rise by one, and fall back to the operation's own when
 * it isn't sent. The least keys rise by one only when it is, so it can't stand
 * in for one of the operation's own. Both conditions join the operation's own
 * `allOf`.
 */
function countsWithWhenSent(schema: JsonSchema, added: string): JsonSchema {
  const max = countOf(schema, "maxProperties");
  const min = countOf(schema, "minProperties");
  const conditions = [
    ...(max === undefined
      ? []
      : [{ if: { not: { required: [added] } }, then: { maxProperties: max } }]),
    ...(min === undefined
      ? []
      : [{ if: { required: [added] }, then: { minProperties: min + 1 } }]),
  ];
  if (conditions.length === 0) return {};
  const ownAllOf = Array.isArray(schema.allOf) ? schema.allOf : [];
  return {
    ...(max === undefined ? {} : { maxProperties: max + 1 }),
    allOf: [...ownAllOf, ...conditions],
  };
}

/**
 * What stops `schema` taking the adapter's `added` property, if a pattern
 * property matches its name: JSON Schema holds a property to every matching
 * pattern's schema as well as its own, so the operation's pattern would judge
 * the adapter's property. Rewriting another's pattern to step around one name
 * would be fragile, so such a schema stops the door instead. `side` begins the
 * problem's words.
 */
function patternProblem(
  schema: JsonSchema,
  added: string,
  side: string
): string | undefined {
  const patterns = isRecord(schema.patternProperties)
    ? Object.keys(schema.patternProperties)
    : [];
  const matching = patterns.find(pattern => {
    try {
      return new RegExp(pattern, "u").test(added);
    } catch {
      // A pattern JavaScript can't read can't be judged here either way.
      return false;
    }
  });
  return matching === undefined
    ? undefined
    : `${side} has a pattern property "${matching}" that matches "${added}", the property the adapter adds, so the operation's pattern would judge it`;
}

/** What stops a list tool's output carrying `page`, if anything. */
function pageProblem(output: JsonSchema, label: string): string | undefined {
  const properties = propertiesOf(output);
  if (!describesObject(output) || !properties) {
    return `${label}: it pages, so its output must be an object with properties to carry "${PAGE_KEY}"`;
  }
  return PAGE_KEY in properties
    ? `${label}: its output already has a "${PAGE_KEY}" property, which the adapter adds to every list`
    : patternProblem(output, PAGE_KEY, `${label}: its output`);
}

/** The tool's input schema: the operation's, with paging stated and `format` added. */
function toolInputSchema(
  input: JsonSchema,
  properties: Readonly<Record<string, PropertySchema>>,
  paged: boolean,
  format: JsonSchema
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
    properties: { ...properties, ...paging, [FORMAT_KEY]: format },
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

/** Both sides of the operation's schema, as its tool shows them, or what is wrong with them. */
function shownSides(
  label: string,
  operation: AgentOperation,
  shape: ToolShape
): ReturnType<typeof shapedSides> {
  const input = describedSide(operation, "input", label);
  const output = describedSide(operation, "output", label);
  if (typeof input === "string" || typeof output === "string") {
    return {
      problems: [input, output].filter(
        (side): side is string => typeof side === "string"
      ),
    };
  }
  return shapedSides(label, shape, input, output);
}

/** What stops the input taking `format`, which the adapter adds to every tool, if anything. */
function formatProblem(
  input: JsonSchema,
  properties: Readonly<Record<string, PropertySchema>>,
  label: string
): string | undefined {
  return FORMAT_KEY in properties
    ? `${label}: its input already has a "${FORMAT_KEY}" property, which the adapter adds to every tool`
    : patternProblem(input, FORMAT_KEY, `${label}: its input`);
}

/**
 * The tool's schemas for `operation`, with what its row's `shape` takes away,
 * or the problems that stop it being served. `name` only labels the problems.
 */
export function toolSchemas(
  name: string,
  operation: AgentOperation,
  shape: ToolShape = {}
): ToolSchemas | { readonly problems: readonly string[] } {
  const label = `The tool "${name}" (operation "${operation.id}")`;
  const shaped = shownSides(label, operation, shape);
  if ("problems" in shaped) return shaped;
  // Every input gains `format`, so the input is always extended.
  const input = readyToExtend(shaped.input, sideProblems(label, "input"), true);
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
    shaped.output,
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
    formatProblem(input, properties, label),
    outputProblem,
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length > 0 || typeof output === "string") return { problems };
  return {
    input: toolInputSchema(
      input,
      properties,
      paged,
      shape.whole === true || (!paged && isOpenRecord(output))
        ? WHOLE_FORMAT_PROPERTY
        : FORMAT_PROPERTY
    ),
    output: toolOutputSchema(output, paged),
    paged,
  };
}
