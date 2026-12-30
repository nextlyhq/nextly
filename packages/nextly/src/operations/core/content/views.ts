/**
 * A project's own content commands: `nextly posts list` and `nextly content posts list` for the
 * collection `posts`, `nextly site-settings get` for a Single.
 *
 * Each is a view of one of the content operations, never an operation of its own: it has that
 * operation's ID and code, and puts the collection or Single into its input, so a run of it is a
 * run of `content.list`, judged and answered as one. One that saves takes a flag besides for each
 * plain field of its collection or Single (`valueFlags`), whose value goes into the same input.
 *
 * The operation list holds none of them. They are made where the project's schema is known, for the
 * command line and the command listing, so every other door keeps one operation for each kind of
 * work however many collections a site has.
 *
 * A collection whose name is one of the command line's own words (`jobs`), or leads a plugin's
 * commands, is reached under `content` alone; every one is reached there.
 *
 * @module operations/core/content/views
 * @experimental
 */
import { z } from "zod";

import type { ValueFlag } from "../../../cli/render/input-flags";
import { isVirtualField } from "../../../collections/fields/virtual";
import {
  sensitiveFieldPaths,
  type SensitiveFieldSource,
} from "../../../domains/webhooks/sensitive-fields";
import { permissionSlug } from "../../../schemas/_zod/rbac";
import { addressableFields } from "../../../shared/addressable-fields";
import type { OperationDefinition } from "../../definition";
import { derivedToolName } from "../../tool-names";

/** A collection or a Single, as far as making its commands needs it. */
export interface ContentEntity {
  readonly kind: "collection" | "single";
  readonly slug: string;
  readonly fields: readonly unknown[];
  /** Whether its entries are drafts until they are published. */
  readonly drafts: boolean;
}

/**
 * A content operation as one collection's or Single's command.
 *
 * @experimental
 */
export type ContentView = OperationDefinition & {
  /** What the command puts into the input: the collection or Single it is of. */
  readonly preset: Readonly<Record<string, string>>;
  /** The fields its command takes as flags of their own, the same on every write of one entity. */
  readonly valueFlags?: readonly ValueFlag[];
  /** The help line of the group its command is under. */
  readonly groupSummary: string;
};

/** The operations made into commands of a collection, and of a Single, by their verb. */
const VERBS: Readonly<Record<ContentEntity["kind"], ReadonlySet<string>>> = {
  collection: new Set([
    "list",
    "get",
    "describe",
    "create",
    "update",
    "delete",
    "publish",
    "unpublish",
  ]),
  single: new Set(["get", "describe", "update", "publish", "unpublish"]),
};

/** The verbs that move an entry between draft and published, which only one with drafts has. */
const DRAFT_VERBS: ReadonlySet<string> = new Set(["publish", "unpublish"]);

/** The content operation's verb, or undefined for an operation that is none. */
function contentVerb(operation: OperationDefinition): string | undefined {
  const [noun, verb, ...rest] = operation.id.split(".");
  return noun === "content" && rest.length === 0 ? verb : undefined;
}

/** A declared field, as far as naming it and making its flag needs it. */
interface ShownField {
  readonly name: string;
  readonly type?: unknown;
  readonly hasMany?: unknown;
  readonly relationTo?: unknown;
  readonly virtual?: unknown;
  readonly options?: unknown;
}

/**
 * `entity`'s fields that anyone who reads it is shown, for the command's help. Which are hidden is
 * the reads' own rule, asked of the fields as they are declared: a group without a name hides what
 * is in it, which its fields alone no longer tell.
 */
function shownFields(entity: ContentEntity): ShownField[] {
  const hidden = new Set(
    sensitiveFieldPaths(entity.fields as readonly SensitiveFieldSource[])
  );
  return addressableFields(entity.fields).flatMap(each => {
    const { name, access, ...field } = each as Partial<ShownField> & {
      access?: { read?: unknown };
    };
    // One that a rule may withhold is not named here either.
    return typeof name === "string" &&
      !hidden.has(name) &&
      access?.read === undefined
      ? [{ ...field, name }]
      : [];
  });
}

/** What a flag for one value of a field of each type carries. Any other type is given as JSON. */
const FLAG_KINDS: ReadonlyMap<unknown, ValueFlag["kind"]> = new Map<
  unknown,
  ValueFlag["kind"]
>([
  ["text", "string"],
  ["textarea", "string"],
  ["email", "string"],
  ["code", "string"],
  ["icon", "string"],
  ["date", "string"],
  ["select", "string"],
  ["radio", "string"],
  // The ID of what it links to.
  ["relationship", "string"],
  ["upload", "string"],
  ["number", "number"],
  ["checkbox", "boolean"],
  ["richText", "file"],
]);

/**
 * The flags for `entity`'s own fields: one for each that holds one plain value, and a file for a
 * rich text. None for a list, for what holds fields of its own, or for a field that isn't named in
 * help; `--data` gives those.
 *
 * `taken` is every input of the commands that save content, so a flag means one field on each of
 * them: a field called `rev` has none on `create`, since `--rev` is the revision on `update`.
 */
function valueFlagsOf(
  entity: ContentEntity,
  taken: ReadonlySet<string>
): ValueFlag[] {
  return shownFields(entity).flatMap(field => {
    const kind = FLAG_KINDS.get(field.type);
    const isOne =
      field.hasMany !== true &&
      !Array.isArray(field.relationTo) &&
      !isVirtualField(field);
    return kind === undefined || !isOne || taken.has(field.name)
      ? []
      : [{ field: field.name, kind }];
  });
}

/** The inputs of every operation of `operations` that saves content. */
const inputsOfSaves = (
  operations: readonly OperationDefinition[]
): ReadonlySet<string> =>
  new Set(
    operations.flatMap(({ content, input }) =>
      content === "write" && input instanceof z.ZodObject
        ? Object.keys(input.shape)
        : []
    )
  );

/**
 * The input of `operation` as `entity`'s command takes it: without the collection or Single, which
 * the command puts in, and with an entry's ID required, or left out for a Single.
 */
function viewInput(
  operation: OperationDefinition,
  entity: ContentEntity
): OperationDefinition["input"] {
  if (!(operation.input instanceof z.ZodObject)) return operation.input;
  const shape: Record<string, z.ZodType> = {};
  for (const [name, field] of Object.entries<z.ZodType>(
    operation.input.shape
  )) {
    if (name === "collection" || name === "single") continue;
    if (name === "id") {
      if (entity.kind === "single") continue;
      shape.id = (
        field instanceof z.ZodOptional ? (field.unwrap() as z.ZodType) : field
      ).describe("The entry's ID");
      continue;
    }
    shape[name] = field;
  }
  const names = shownFields(entity).map(({ name }) => name);
  // What a read returns; a write's `fields` are the values it saves.
  if (
    operation.content === "read" &&
    shape.fields !== undefined &&
    names.length > 0
  ) {
    shape.fields = shape.fields.describe(
      `Return only these fields, such as ${names.join(", ")}`
    );
  }
  return z.object(shape).strict();
}

/** The first way to call `operation` for `entity`'s kind, as its command takes it. */
function viewExample(
  operation: OperationDefinition,
  entity: ContentEntity,
  summary: string
): OperationDefinition["examples"][number] {
  const own = operation.examples.find(
    ({ input }) =>
      typeof input === "object" && input !== null && entity.kind in input
  );
  const { [entity.kind]: _named, ...input } = (own?.input ?? {}) as Record<
    string,
    unknown
  >;
  return { summary, input };
}

/** What `verb` does to `entity`, in one line. */
function viewSummary(
  operation: OperationDefinition,
  verb: string,
  { kind, slug }: ContentEntity
): string {
  if (kind === "single" && verb === "get") return `Show the Single ${slug}`;
  if (verb === "list") return `List the entries of ${slug}, newest first`;
  if (verb === "get") return `Show one entry of ${slug}`;
  if (verb === "describe")
    return `Show the fields of ${slug}, and what each takes`;
  return `${operation.summary}: ${slug}`;
}

/** Whether `operation` is given the values of an entry's fields, by name. */
const takesValues = ({ input }: OperationDefinition): boolean =>
  input instanceof z.ZodObject && "fields" in input.shape;

/** `operation` as the command `words` of `entity`. */
function viewOf(
  operation: OperationDefinition,
  verb: string,
  entity: ContentEntity,
  words: readonly string[],
  taken: ReadonlySet<string>
): ContentView {
  const { kind, slug } = entity;
  const summary = viewSummary(operation, verb, entity);
  const { positional: declared, permission, ...rest } = operation;
  const positional = (declared ?? []).filter(
    field => kind === "collection" || field !== "id"
  );
  return {
    ...rest,
    command: words,
    aliases: [],
    summary,
    description: `${summary}. Runs ${operation.id} on the ${kind === "single" ? "Single" : "collection"} ${slug}. ${operation.description}`,
    input: viewInput(operation, entity),
    // The one permission the run is judged on, now that what it names is known.
    permission:
      permission.kind === "entity"
        ? {
            kind: "permission",
            name: permissionSlug(permission.action, slug),
          }
        : permission,
    ...(positional.length === 0 ? {} : { positional }),
    examples: [viewExample(operation, entity, summary)],
    // An agent calls the operation, with the collection in its input.
    toolName: operation.toolName ?? derivedToolName(operation.command),
    preset: { [kind]: slug },
    // Where its input has the values it saves, a plain one is a flag too.
    ...(operation.content === "write" && takesValues(operation)
      ? { valueFlags: valueFlagsOf(entity, taken) }
      : {}),
    groupSummary: `Work with the ${kind === "single" ? "Single" : "collection"} ${slug} (experimental)`,
  };
}

/**
 * The commands of each of `entities`, made from whichever content operations `operations` holds:
 * under its own name unless `isTaken` says the name is another command's, and under `content`
 * always.
 *
 * @experimental
 */
export function contentViews(
  entities: readonly ContentEntity[],
  operations: readonly OperationDefinition[],
  isTaken: (noun: string) => boolean
): ContentView[] {
  const taken = inputsOfSaves(operations);
  return entities.flatMap(entity => {
    const forms = [
      ...(isTaken(entity.slug) ? [] : [[entity.slug]]),
      ["content", entity.slug],
    ];
    return operations.flatMap(operation => {
      const verb = contentVerb(operation);
      if (verb === undefined || !VERBS[entity.kind].has(verb)) return [];
      if (DRAFT_VERBS.has(verb) && !entity.drafts) return [];
      return forms.map(form =>
        viewOf(operation, verb, entity, [...form, verb], taken)
      );
    });
  });
}

/** What of a project's configuration its content commands are made from. */
interface DeclaredEntity {
  readonly slug: string;
  readonly fields?: readonly unknown[];
  readonly status?: unknown;
}

/**
 * The collections and Singles a configuration declares, those its plugins add among them. One made
 * in the admin is in the database alone, which is not read here; `nextly content list` and
 * `nextly content get` reach it by its slug.
 */
export function contentEntities(config: {
  readonly collections?: readonly DeclaredEntity[];
  readonly singles?: readonly DeclaredEntity[];
}): ContentEntity[] {
  const of = (kind: ContentEntity["kind"]) => (each: DeclaredEntity) => ({
    kind,
    slug: each.slug,
    fields: each.fields ?? [],
    drafts: each.status === true,
  });
  return [
    ...(config.collections ?? []).map(of("collection")),
    ...(config.singles ?? []).map(of("single")),
  ];
}
