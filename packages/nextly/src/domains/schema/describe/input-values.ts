/**
 * Asks the fields themselves of the values in some input, required ones among them, as the save
 * asks them of the entry and of each item of a field group.
 *
 * @module domains/schema/describe/input-values
 */
import { detachData } from "../../../shared/lib/detach";
import {
  NOT_AN_ENTRY_WRITE,
  validateEntryData,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../../shared/lib/field-defaults";
import {
  applyFieldWriteAccess,
  getFieldFunctions,
} from "../../../shared/lib/field-level-registry";

import {
  fieldsOf,
  knownField,
  problem,
  type Entity,
  type JudgedEntity,
  type Judging,
} from "./input-judging";
import { pathOf, placesAround, type Item } from "./input-places";
import { inWriteLanguage, writerOf } from "./input-rules";

type Issue = Awaited<ReturnType<typeof validateEntryData>>[number];

/** Tells of every value that can't be saved; nothing of what is at a path in `refused`. */
export async function askTheFields(
  refused: ReadonlySet<string>,
  judging: Judging
): Promise<void> {
  const fields = await fieldsOf(judging.top, judging);
  const texts = new Set(
    fields.flatMap(({ field, translated }) => (translated ? [field.name] : []))
  );
  for (const each of judging.entities) {
    const { entity, isNew } = each;
    const own = entity.kind === "fieldGroup";
    // A draft's required fields wait for publishing, those of an item saved by itself never do. A
    // field's own `validate` is run by the save alone, once.
    const issues = await validateEntryData(
      await asSaved(each, judging),
      entity.fields as ValidatableField[],
      {
        mode: isNew ? "create" : "update",
        draft: (!own || entity.inline) && judging.keepsDraft,
        localizedFieldNames: own ? new Set() : texts,
        enforceLocalizedRequired: judging.requiresTexts,
        write: NOT_AN_ENTRY_WRITE,
      }
    );
    for (const issue of issues) {
      if (!isRefused(entity, issue.path, refused)) {
        await tellIssue(entity, issue, judging);
      }
    }
  }
}

/**
 * The values the save judges: a new one's with its defaults, those its maker may set. A default
 * reads what is given only as far as they may give it.
 */
async function asSaved(
  { entity, judged, isNew }: JudgedEntity,
  judging: Judging
): Promise<Item> {
  const data = detachData(judged);
  if (!isNew) return data;
  const { kind, slug } = entity;
  const fields = entity.fields as ValidatableField[];
  const write = {
    ...writerOf(judging),
    kind,
    slug,
    data,
    operation: "create" as const,
  };
  await inWriteLanguage(judging, async () => {
    await applyFieldWriteAccess(write);
    applyFieldDefaults(data, fields, getFieldFunctions(kind, slug));
    await applyFieldWriteAccess(write);
  });
  return data;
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
