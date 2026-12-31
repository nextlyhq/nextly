/**
 * Asks the fields themselves of the values in some input, required ones among them, as the save
 * asks them of the entry and of each item of a field group. The type a plugin brings is told of no
 * write, and so refuses whatever only some may change, unless the check is asked to tell it as the
 * save does: which entry is written and by whom.
 *
 * @module domains/schema/describe/input-values
 */
import type { FieldConfig } from "../../../collections/fields/types";
import { getService } from "../../../di/service-access";
import {
  type JudgedEntryWrite,
  NOT_AN_ENTRY_WRITE,
  type NotAnEntryWrite,
  refusedOnlyForRequired,
  untouchedOptionalInstance,
  validateEntryData,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";
import { fieldWriteCaller } from "../../../shared/lib/field-write-caller";
import { slugAsStored } from "../../collections/services/slug-as-stored";
import { entryWriteContext } from "../../collections/services/stored-field-read";
import { appLocalization } from "../../i18n/configured-locales";
import { containedComponentResolver } from "../../versions/tag-component-types";

import {
  fieldsOf,
  knownField,
  problem,
  type Entity,
  type JudgedEntity,
  type Judging,
} from "./input-judging";
import {
  isItem,
  pathOf,
  placesAround,
  type Item,
  type Steps,
} from "./input-places";
import { RowsById, takenFrom, type AskedOfRules } from "./input-rules";

type Issue = Awaited<ReturnType<typeof validateEntryData>>[number];

/** Some input once the rules are asked: what the values of each entity in it are judged by. */
export interface InputLeft extends AskedOfRules {
  readonly data: Item;
  /** What the save makes of each new entity. */
  readonly made: ReadonlyMap<Entity, Item>;
}

/**
 * Tells of every value that can't be saved; nothing of what is at a path the rules refuse. Answers
 * the new items the save makes no row of, for there is nothing in them.
 */
export async function askTheFields(
  input: InputLeft,
  judging: Judging
): Promise<ReadonlySet<Entity>> {
  const absent = new Set<Entity>();
  const inGroups = resolvers();
  const rows = new RowsById();
  const told = [input.refused, judging.unusable];
  for (const each of judging.entities) {
    const values = asSaved(each, input, rows);
    const issues = [
      ...addressIssues(each, values, judging),
      ...(await issuesOf(each, values, await inGroups(each.entity), judging)),
    ];
    if (
      refusedOnlyForRequired(issues) &&
      isLeftBlank(each, input.refused, judging)
    ) {
      absent.add(each.entity);
      continue;
    }
    for (const issue of issues) {
      if (told.some(places => isIn(each.entity, issue.path, places))) continue;
      await tellIssue(each.entity, issue, judging);
    }
  }
  return absent;
}

/**
 * What is wrong with an entry's address, by the rule its save stores one by. The address the entry
 * is saved at is kept as it is.
 */
function addressIssues(
  { entity: { kind, slug: collection } }: JudgedEntity,
  { slug }: Item,
  { entry }: Judging
): Issue[] {
  if (kind !== "collection" || typeof slug !== "string") return [];
  if (slug.trim() === "" || slug === entry?.stored.slug) return [];
  const read = slugAsStored(collection, slug);
  return "problem" in read
    ? [{ path: "slug", code: "INVALID_FORMAT", message: read.problem }]
    : [];
}

/**
 * The write the values of `entity` are judged as. Where the check is asked to tell a field's type
 * what the save does (`typesToldOfSave`), it is the change of the entry by whoever makes it, which
 * reads what is stored and writes nothing; and no write otherwise. An item of a field group is
 * judged by the save as it writes it, so its types are told of none here.
 */
function writeOf(
  entity: Entity,
  judging: Judging
): JudgedEntryWrite | NotAnEntryWrite {
  if (entity.kind === "fieldGroup" || !judging.typesToldOfSave) {
    return NOT_AN_ENTRY_WRITE;
  }
  const {
    entry,
    locale,
    grants,
    asked: { caller },
  } = judging;
  return {
    ...entryWriteContext({
      kind: entity.kind,
      slug: entity.slug,
      // A Single has no ID a write names it by.
      ...(entity.kind === "single" || entry?.id === undefined
        ? {}
        : { id: entry.id }),
      ...(locale === undefined ? {} : { locale }),
      connection: {
        db: getService("adapter"),
        executor: undefined,
        defaultLocale: appLocalization()?.defaultLocale ?? null,
      },
    }),
    caller: fieldWriteCaller({
      grants,
      ...(caller === undefined
        ? {}
        : {
            user: { ...caller.user },
            ...(caller.authenticatedScope === undefined
              ? {}
              : { authenticatedScope: caller.authenticatedScope }),
          }),
    }),
  };
}

/** What the save's own validation says of `values`, those of one entity. */
function issuesOf(
  { entity, isNew }: JudgedEntity,
  values: Item,
  componentFields: Awaited<ReturnType<typeof containedComponentResolver>>,
  judging: Judging
): Promise<Issue[]> {
  const { top, keepsDraft, requiresTexts, asked, typesToldOfSave } = judging;
  // An item with a table of its own is a row there, which waits for no publishing.
  const isRow = entity.kind === "fieldGroup";
  return validateEntryData(values, entity.fields as ValidatableField[], {
    mode: isNew ? "create" : "update",
    ...(typesToldOfSave && asked.caller !== undefined
      ? { req: { user: { ...asked.caller.user } } }
      : {}),
    draft: !isRow && keepsDraft,
    localizedFieldNames: new Set(isRow ? [] : top.translates.texts),
    enforceLocalizedRequired: requiresTexts,
    write: writeOf(entity, judging),
    // Run by the save alone, once.
    ownValidators: false,
    componentFields,
    fieldGroupRow: isRow,
    dialect: getService("adapter").dialect,
  });
}

/** The save's own answer to which fields the field groups held in others' values have. */
function resolvers() {
  const read = new Map<string, Promise<FieldConfig[] | null>>();
  const known = new Map<
    string,
    ReturnType<typeof containedComponentResolver>
  >();
  const fieldsOfGroup = (slug: string): Promise<FieldConfig[] | null> => {
    const fields =
      read.get(slug) ??
      getService("fieldGroupDataService").getComponentFields(slug);
    read.set(slug, fields);
    return fields;
  };
  return ({ kind, slug, fields }: Entity) => {
    const isRow = kind === "fieldGroup";
    const key = isRow ? slug : "";
    const resolver =
      known.get(key) ??
      containedComponentResolver(fields as FieldConfig[], fieldsOfGroup, isRow);
    known.set(key, resolver);
    return resolver;
  };
}

/** The values the save judges: a new one's as it makes them, any other's as the rules leave them. */
function asSaved(
  { entity, judged, isNew }: JudgedEntity,
  { data, left, made }: InputLeft,
  rows: RowsById
): Item {
  if (isNew) return made.get(entity) ?? judged;
  if (left === undefined) return judged;
  if (entity.kind !== "fieldGroup") return left;
  const kept = takenFrom(left, { at: entity.at }, data, rows);
  return isItem(kept) ? kept : judged;
}

/**
 * Whether a new item of a field that needs none has nothing in it. One in a change that waits is
 * asked once the rules have taken from it what the writer may not give, any other as it is given.
 */
const isLeftBlank = (
  { entity, judged, isNew }: JudgedEntity,
  refused: ReadonlySet<string>,
  { waits }: Judging
): boolean =>
  isNew &&
  entity.heldBy !== undefined &&
  untouchedOptionalInstance(
    entity.heldBy,
    waits ? withoutRefused(judged, entity.at, refused) : judged,
    entity.fields as ValidatableField[]
  );

/** `given`, which stands at `at`, without what is at a path in `refused`. */
function withoutRefused(
  given: unknown,
  at: Steps,
  refused: ReadonlySet<string>
): unknown {
  if (refused.size === 0) return given;
  if (Array.isArray(given)) {
    return given.map((row, index) =>
      withoutRefused(row, [...at, index], refused)
    );
  }
  if (!isItem(given) || given instanceof Date) return given;
  return Object.fromEntries(
    Object.entries(given)
      .filter(([name]) => !refused.has(pathOf([...at, name])))
      .map(([name, value]) => [
        name,
        withoutRefused(value, [...at, name], refused),
      ])
  );
}

const pathIn = ({ at }: Entity, path: string): string =>
  path === "" ? pathOf(at) : pathOf([...at, path]);

/** Whether `path` is one of `places`, or in one. */
function isIn(
  entity: Entity,
  path: string,
  places: ReadonlySet<string>
): boolean {
  if (places.size === 0) return false;
  for (const place of placesAround(pathIn(entity, path))) {
    if (places.has(place)) return true;
  }
  return false;
}

async function tellIssue(
  entity: Entity,
  issue: Issue,
  judging: Judging
): Promise<void> {
  const path = pathIn(entity, issue.path);
  const named = namedAt(path, judging);
  if (named === undefined) return tellOfTheRest(entity, issue, judging);
  const tellable = judging.asked.tellable(issue.message);
  const message = tellable ? issue.message : "This value can't be used.";
  problem(judging, path, issue.code, message, named.needs);
}

/**
 * Tells of what nobody named in something that was given: a value the save fills in, one that is
 * stored there, or none where one is needed. A field the writer isn't told of is told as the save
 * tells it, without its name.
 */
async function tellOfTheRest(
  entity: Entity,
  { path, code, message }: Issue,
  judging: Judging
): Promise<void> {
  const missing = code === "REQUIRED";
  const at = levelAt(entity, path);
  if (at === undefined) return;
  const { holder, level, name } = at;
  const told = await fieldsOf(level, judging);
  const each = told.find(({ field }) => field.name === name);
  if (each === undefined) {
    problem(
      judging,
      pathIn(entity, holder),
      code,
      missing
        ? "This needs a value in a field that you can't see, so it can't be saved from here."
        : "This holds a value that can't be used, in a field that you can't see, so it can't be saved from here."
    );
    return;
  }
  const { needs } = await knownField(each, judging);
  const otherwise = missing
    ? "This field needs a value."
    : "The value that is here can't be used. Give one.";
  problem(
    judging,
    pathIn(entity, holder === "" ? name : `${holder}.${name}`),
    code,
    judging.asked.tellable(message) ? message : otherwise,
    needs
  );
}

/** The innermost level that was given that holds `path`, and the field of it that does. */
function levelAt({ levels }: Entity, path: string) {
  for (const holder of placesAround(path)) {
    const level = holder === path ? undefined : levels.get(holder);
    if (level === undefined) continue;
    const inner = holder === "" ? path : path.slice(holder.length + 1);
    return { holder, level, name: inner.split(/[.[]/, 1)[0] ?? "" };
  }
  return undefined;
}

/** What the writer named at `path`, or the value that holds it in a list of its own. */
function namedAt(path: string, { named }: Judging) {
  const own = named.get(path);
  if (own !== undefined) return own;
  for (
    let at = path.lastIndexOf("[");
    at > 0;
    at = path.lastIndexOf("[", at - 1)
  ) {
    const holder = named.get(path.slice(0, at));
    if (holder?.whole === true) return holder;
  }
  return undefined;
}
