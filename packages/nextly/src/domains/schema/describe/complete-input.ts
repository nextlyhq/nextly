/**
 * Walks what was given for an entry beside the entry as its writer reads it: every name and shape
 * is judged, and what a save writes whole is completed. A group is given as the parts that change,
 * and a row of a list as its `id` and the parts that change; the rest comes from the entry. A row
 * left out of its list is a problem, unless its removal is asked for by its `id`.
 *
 * @module domains/schema/describe/complete-input
 */
import { isRichTextValue } from "@nextlyhq/blocks-engine";

import { isVirtualField } from "../../../collections/fields/virtual";
import type { ValidatableField } from "../../../shared/lib/entry-validation";
import { isFieldGroupFieldType } from "../../field-groups/storage/field-group-field-type";
import {
  clearFieldGroupType,
  currentFieldGroupTypeKey,
  fieldGroupTypeKeys,
  isFieldGroupTypeKey,
  readFieldGroupType,
} from "../../field-groups/storage/field-group-type-key";
import { getFieldType } from "../field-types/field-type-registry";

import type { Inside, Level, Told } from "./describe-source";
import {
  absolute,
  beneath,
  fieldsOf,
  knownField,
  problem,
  stepsTo,
  type Entity,
  type Judging,
  type Place,
} from "./input-judging";
import { judgedLinks } from "./input-links";
import { isItem, listed, pathOf, rowId, type Item } from "./input-places";

/** What an entry has beside its fields, none of which is given with its content. */
const ENTRY_KEYS: Readonly<Record<string, string>> = {
  id: "It is the entry's own.",
  _rev: "The revision is given beside the fields, not among them.",
  status:
    "What is saved here is a draft. Publishing is a step of its own, for a person.",
  createdAt: "The site keeps it.",
  updatedAt: "The site keeps it.",
  firstPublishedAt: "The site keeps it.",
};

/** What a row or an item of a field group has beside its fields. */
const ROW_KEYS: ReadonlySet<string> = new Set([
  "id",
  ...fieldGroupTypeKeys,
  "_order",
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
]);

/** How the items of a container are judged. */
interface Items {
  /** The fields an item has, by what it says it is. */
  readonly levelFor: (item: Item) => Level | undefined;
  /** The field, as it is stored, where its items are a field group's, which has rules of its own. */
  readonly fieldGroup: ValidatableField | undefined;
  readonly needs: string;
}

/** Why `each` is no field that is set here, if it isn't. */
function notSetHere({ field, stored }: Told): string | undefined {
  if (isVirtualField(stored as Parameters<typeof isVirtualField>[0])) {
    return "This field's value is worked out by the site. Leave it out.";
  }
  // A document of its own, whose parts only its own editor knows how to change.
  return getFieldType(field.type)?.storage === "json"
    ? "This kind of field can't be changed here, only in the admin. Leave it out."
    : undefined;
}

const levelsOf =
  (inside: Exclude<Inside, { kind: "nothing" }>) =>
  (item: Item): Level | undefined => {
    if (inside.kind === "level") return inside.level;
    const type = readFieldGroupType(item);
    return type === undefined ? undefined : inside.members.get(type);
  };

/** What was given under `each`, judged and completed: undefined where it can't be used at all. */
async function judgedValue(
  each: Told,
  given: unknown,
  seen: unknown,
  place: Place,
  judging: Judging
): Promise<unknown> {
  const refusal = notSetHere(each);
  if (refusal !== undefined) {
    problem(judging, absolute(place), "FIELD_NOT_SET_HERE", refusal);
    return undefined;
  }
  const { told, needs, inside } = await knownField(each, judging);
  const steps = stepsTo(place);
  const whole = inside.kind === "nothing";
  judging.named.set(pathOf(steps), { steps, whole, needs });
  if (inside.kind === "nothing") {
    return plainValue(each, given, place, judging);
  }
  const items: Items = {
    levelFor: levelsOf(inside),
    fieldGroup: isFieldGroupFieldType(each.field.type)
      ? (each.stored as ValidatableField)
      : undefined,
    needs,
  };
  if (told.many) return judgedRows(given, seen, place, judging, items);
  // One item that may be of several field groups is read as a list of it.
  const one: unknown = Array.isArray(seen) ? seen[0] : seen;
  if (given !== null) return judgedItem(given, one, place, judging, items);
  // Cleared; a list is not, whose rows are each named to be removed.
  if (isItem(one)) judging.taken.push({ at: steps });
  return null;
}

/** A value that holds no fields of its own; its field says later whether it takes it. */
async function plainValue(
  each: Told,
  given: unknown,
  place: Place,
  judging: Judging
): Promise<unknown> {
  if (given === null) return null;
  const { told, needs } = await knownField(each, judging);
  const path = absolute(place);
  if (told.type === "richText" && !isRichTextValue(given)) {
    problem(judging, path, "INVALID_TYPE", "This isn't rich text.", needs);
    return undefined;
  }
  return told.type === "relationship" || told.type === "upload"
    ? judgedLinks(each.stored, told, given, path, judging)
    : given;
}

/** The definition of a field that holds a list, as far as telling one takes. */
const holdsList = (field: unknown): field is { name: string } =>
  isItem(field) &&
  typeof field.name === "string" &&
  (field.type === "chips" || field.hasMany === true);

/** Whether `seen` gives a list of its own as text, which is no list a save takes back. */
const givesAListAsText = (level: Level, seen: Item | undefined): boolean =>
  level.fields.some(
    field => holdsList(field) && typeof seen?.[field.name] === "string"
  );

/** The fields the item `given` has, over the one it changes: told of where it doesn't say. */
function levelOfItem(
  given: Item,
  seen: Item | undefined,
  place: Place,
  judging: Judging,
  items: Items
): Level | undefined {
  const own = readFieldGroupType(seen);
  // An item that says its field group, rightly or not, is judged by that.
  const says = fieldGroupTypeKeys.some(key => Object.hasOwn(given, key));
  const typed = says ? given : { ...given, [currentFieldGroupTypeKey]: own };
  const level = items.levelFor(typed);
  const keepsItsOwn = own === undefined || readFieldGroupType(typed) === own;
  if (level !== undefined && keepsItsOwn) return level;
  problem(
    judging,
    `${absolute(place)}.${currentFieldGroupTypeKey}`,
    "INVALID_OPTION",
    seen === undefined
      ? "This doesn't say which field group the item is."
      : "An item keeps its field group. Remove it and add another to change that.",
    seen === undefined ? items.needs : undefined
  );
  return undefined;
}

/** One group, or one item of a list, over what the writer reads of it. */
async function judgedItem(
  given: unknown,
  held: unknown,
  place: Place,
  judging: Judging,
  items: Items
): Promise<unknown> {
  if (!isItem(given)) {
    const message = "This takes an object with its fields by name.";
    problem(judging, absolute(place), "INVALID_TYPE", message, items.needs);
    return undefined;
  }
  const seen = isItem(held) ? held : undefined;
  const level = levelOfItem(given, seen, place, judging, items);
  if (level === undefined) return undefined;
  const slug = level.within?.component;
  if (items.fieldGroup === undefined || slug === undefined) {
    return judgedLevel(level, given, seen, place, judging);
  }
  if (givesAListAsText(level, seen)) {
    problem(
      judging,
      absolute(place),
      "FIELD_NOT_SET_HERE",
      "This holds a list that can't be saved from here, so none of it can be changed here."
    );
    return undefined;
  }
  // One in a group or a list is a value of that, saved and validated with what holds it.
  const names = place.steps.filter(step => typeof step === "string");
  if (names.length > 1) {
    return judgedLevel(level, given, seen, place, judging, true);
  }
  const entity: Entity = {
    kind: "fieldGroup",
    slug,
    at: stepsTo(place),
    fields: level.fields,
    levels: new Map(),
    heldBy: items.fieldGroup,
  };
  return judgedEntity(entity, level, given, seen, judging);
}

/** All that was given for one entity, kept to be asked of its fields. */
export async function judgedEntity(
  entity: Entity,
  level: Level,
  given: Item,
  seen: Item | undefined,
  judging: Judging
): Promise<Item> {
  const place = { entity, steps: [] };
  const isItem = entity.kind === "fieldGroup";
  const judged = await judgedLevel(level, given, seen, place, judging, isItem);
  judging.entities.push({ entity, judged, isNew: seen === undefined });
  return judged;
}

/** A list, whose rows are told apart by their IDs: none is lost that wasn't named. */
async function judgedRows(
  given: unknown,
  held: unknown,
  place: Place,
  judging: Judging,
  items: Items
): Promise<unknown> {
  const path = absolute(place);
  if (given !== null && !Array.isArray(given)) {
    const message = "This field takes a list.";
    problem(judging, path, "INVALID_TYPE", message, items.needs);
    return undefined;
  }
  const seen = Array.isArray(held) ? held.filter(isItem) : [];
  const byId = new Map<string, Item>();
  for (const row of seen) {
    const id = rowId(row);
    if (id !== undefined) byId.set(id, row);
  }
  if (byId.size < seen.length) {
    problem(
      judging,
      path,
      "FIELD_NOT_SET_HERE",
      "The rows of this list have no IDs to tell them apart, so it can only be changed in the admin."
    );
    return undefined;
  }
  const kept = new Set<string>();
  const rows: unknown[] = [];
  for (const [at, row] of ((given ?? []) as unknown[]).entries()) {
    const where = beneath(place, at);
    const judged = isKnownRow(row, byId, kept, where, judging)
      ? await judgedItem(row, byId.get(rowId(row) ?? ""), where, judging, items)
      : row;
    if (judged === undefined) judging.unusable.add(absolute(where));
    rows.push(judged);
  }
  settleRows(byId, kept, place, judging);
  return rows;
}

/** Whether `row` is new or one of the list, given once; told of where it is neither. */
function isKnownRow(
  row: unknown,
  byId: ReadonlyMap<string, Item>,
  kept: Set<string>,
  place: Place,
  judging: Judging
): boolean {
  if (!isItem(row) || row.id === undefined) return true;
  const id = rowId(row);
  const known = id !== undefined && byId.has(id);
  if (known && !kept.has(id)) {
    kept.add(id);
    return true;
  }
  problem(
    judging,
    `${absolute(place)}.id`,
    "UNKNOWN_ROW",
    known
      ? "This row is given twice."
      : "This list has no row with this ID. Leave the ID out for a new row."
  );
  return false;
}

/** The rows of a list that were not given: each is removed where that was asked for, or told of. */
function settleRows(
  byId: ReadonlyMap<string, Item>,
  kept: ReadonlySet<string>,
  place: Place,
  judging: Judging
): void {
  const path = absolute(place);
  const leftOut: string[] = [];
  for (const id of byId.keys()) {
    if (!judging.remove.has(id)) {
      if (!kept.has(id)) leftOut.push(id);
      continue;
    }
    judging.removed.add(id);
    if (kept.has(id)) {
      const message = `The row ${id} is given, and its removal is asked for. Do one of the two.`;
      problem(judging, path, "ROW_KEPT_AND_REMOVED", message);
    } else judging.taken.push({ at: stepsTo(place), row: id });
  }
  if (leftOut.length > 0) {
    problem(
      judging,
      path,
      "ROWS_LEFT_OUT",
      `These rows are in the list and were not given: ${listed(leftOut)}.`,
      'Give each as {"id": "<its ID>"} to keep it as it is, or ask for its removal by its ID.'
    );
  }
}

/** The fields given on one level, over what the writer reads there. */
async function judgedLevel(
  level: Level,
  given: Item,
  seen: Item | undefined,
  place: Place,
  judging: Judging,
  /** Whether it is all of an item of a field group. */
  isWholeItem = false
): Promise<Item> {
  const fields = await fieldsOf(level, judging);
  // An entry's own fields are saved one by one; what is inside one of them is saved whole.
  const judged: Item = isEntry(place) ? {} : { ...seen };
  place.entity.levels.set(pathOf(place.steps), level);
  for (const [name, value] of Object.entries(given)) {
    const each = fields.find(({ field }) => field.name === name);
    const where = beneath(place, name);
    if (each !== undefined) {
      const held = seen?.[name];
      const result = await judgedValue(each, value, held, where, judging);
      if (result !== undefined) judged[name] = result;
    } else if (isWholeItem && isFieldGroupTypeKey(name)) {
      // Only an item of a field group says which one it is.
      clearFieldGroupType(judged);
      judged[currentFieldGroupTypeKey] = value;
    } else if (isEntry(place) || !ROW_KEYS.has(name)) {
      tellUnknown(name, fields, place, judging);
    } else if (value !== seen?.[name]) {
      const message = "The site keeps it. Leave it out.";
      problem(judging, absolute(where), "FIELD_NOT_SET_HERE", message);
    }
  }
  return judged;
}

const isEntry = ({ entity, steps }: Place): boolean =>
  entity.kind !== "fieldGroup" && steps.length === 0;

/** Tells of a name that is no field the writer is told of. */
function tellUnknown(
  name: string,
  fields: readonly Told[],
  place: Place,
  judging: Judging
): void {
  const path = absolute(beneath(place, name));
  if (isEntry(place) && Object.hasOwn(ENTRY_KEYS, name)) {
    const message = `${ENTRY_KEYS[name]} Leave it out.`;
    problem(judging, path, "FIELD_NOT_SET_HERE", message);
    return;
  }
  problem(
    judging,
    path,
    "UNKNOWN_FIELD",
    "There is no field of this name that you can use here.",
    `One of: ${listed(fields.map(({ field }) => field.name))}`
  );
}
