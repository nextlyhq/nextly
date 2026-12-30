/**
 * Asks the fields themselves of the values in some input, required ones among them, as the save
 * asks them of the entry and of each item of a field group.
 *
 * @module domains/schema/describe/input-values
 */
import { registeredAdapter } from "../../../di/registered-adapter";
import {
  NOT_AN_ENTRY_WRITE,
  refusedOnlyForRequired,
  untouchedOptionalInstance,
  validateEntryData,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";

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
import { takenFrom } from "./input-rules";

type Issue = Awaited<ReturnType<typeof validateEntryData>>[number];

/**
 * Tells of every value that can't be saved; nothing of what is at a path in `refused`. `made` is
 * what the save makes of each new entity.
 */
export async function askTheFields(
  data: Item,
  refused: ReadonlySet<string>,
  made: ReadonlyMap<Entity, Item>,
  judging: Judging
): Promise<void> {
  const fields = await fieldsOf(judging.top, judging);
  const texts = new Set(
    fields.flatMap(({ field, translated }) => (translated ? [field.name] : []))
  );
  for (const each of judging.entities) {
    const { entity, isNew, judged } = each;
    const own = entity.kind === "fieldGroup";
    // An item with a table of its own is a row there.
    const isRow = own && !entity.inline;
    const isBlank = isLeftBlank(each, data, refused, judging);
    // A draft's required fields wait for publishing, those of an item saved by itself never do. A
    // field's own `validate` is run by the save alone, once.
    const issues = await validateEntryData(
      made.get(entity) ?? judged,
      entity.fields as ValidatableField[],
      {
        mode: isNew ? "create" : "update",
        draft: !entity.inOwnRow && judging.keepsDraft,
        localizedFieldNames: own ? new Set() : texts,
        enforceLocalizedRequired: judging.requiresTexts,
        write: NOT_AN_ENTRY_WRITE,
        fieldGroupRow: isRow,
        dialect: registeredAdapter()?.dialect,
        untouchedInstance: isBlank && !isRow,
      }
    );
    // The save makes no row of it then.
    if (isBlank && isRow && refusedOnlyForRequired(issues)) continue;
    for (const issue of issues) {
      if (!isRefused(entity, issue.path, refused)) {
        await tellIssue(entity, issue, judging);
      }
    }
  }
}

/**
 * Whether `each` is an item that a field needing none holds with nothing in it, which the save takes
 * for no item. One that is there already is one, unless it is held among another's values: that is
 * asked as the save stores it, without what is refused and with what stays there unseen.
 */
function isLeftBlank(
  { entity, judged, isNew }: JudgedEntity,
  data: Item,
  refused: ReadonlySet<string>,
  { entry }: Judging
): boolean {
  const { heldBy, inline, at } = entity;
  if (heldBy === undefined || judged.id !== undefined) return false;
  if (!isNew && !inline) return false;
  const stored =
    isNew || entry === undefined
      ? undefined
      : takenFrom(entry.stored, { at }, data);
  return untouchedOptionalInstance(
    heldBy,
    inline ? withKept(withoutRefused(judged, at, refused), stored) : judged,
    entity.fields as ValidatableField[]
  );
}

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
  if (!isItem(given)) return given;
  return Object.fromEntries(
    Object.entries(given)
      .filter(([name]) => !refused.has(pathOf([...at, name])))
      .map(([name, value]) => [
        name,
        withoutRefused(value, [...at, name], refused),
      ])
  );
}

/** `given` with what `stored` has beside it, at every depth. */
function withKept(given: unknown, stored: unknown): unknown {
  const held: unknown = Array.isArray(stored) ? stored[0] : stored;
  if (!isItem(given) || !isItem(held)) return given;
  const kept: Item = { ...held };
  for (const [name, value] of Object.entries(given)) {
    kept[name] = withKept(value, held[name]);
  }
  return kept;
}

const pathIn = ({ at }: Entity, path: string): string =>
  path === "" ? pathOf(at) : pathOf([...at, path]);

/** Whether `path` is that of a field that is refused, or in one. */
function isRefused(
  entity: Entity,
  path: string,
  refused: ReadonlySet<string>
): boolean {
  if (refused.size === 0) return false;
  for (const place of placesAround(pathIn(entity, path))) {
    if (refused.has(place)) return true;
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
 * Tells of what the save fills in itself, or finds missing, where it makes what holds it: the
 * entry, a row, an item. Anything else nobody named came from the entry. A field the writer isn't
 * told of is told as the save tells it, without its name.
 */
async function tellOfTheRest(
  entity: Entity,
  { path, code, message }: Issue,
  judging: Judging
): Promise<void> {
  const missing = code === "REQUIRED";
  // The site makes the address of an entry from its title.
  if (missing && entity.kind !== "fieldGroup" && path === "slug") return;
  const made = madeAt(entity, path);
  if (made === undefined) return;
  const { holder, level, name } = made;
  const each = (await fieldsOf(level, judging)).find(
    ({ field }) => field.name === name
  );
  if (each === undefined) {
    problem(
      judging,
      pathIn(entity, holder),
      code,
      missing
        ? "This needs a value in a field that you can't see, so it can't be saved from here."
        : "The site fills in a value here that can't be used, in a field that you can't see, so it can't be saved from here."
    );
    return;
  }
  const { needs } = await knownField(each, judging);
  const otherwise = missing
    ? "This field needs a value."
    : "The value the site fills in here can't be used. Give one.";
  problem(
    judging,
    pathIn(entity, holder === "" ? name : `${holder}.${name}`),
    code,
    judging.asked.tellable(message) ? message : otherwise,
    needs
  );
}

/** The innermost level the save makes that holds `path`, and the field of it that does. */
function madeAt({ made }: Entity, path: string) {
  for (const holder of placesAround(path)) {
    const level = holder === path ? undefined : made.get(holder);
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
