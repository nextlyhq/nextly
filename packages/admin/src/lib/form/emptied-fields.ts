/**
 * What putting one copy of a document's values in place of another would
 * empty: how many fields that hold something now would hold nothing.
 *
 * Asked of a recovery point before anything takes it in. One can hold nothing
 * where the document holds something because an author cleared a field, or
 * because an editor recorded a form that had lost its texts. The two look the
 * same, so neither is guessed at: the author is told the number and decides.
 * A row taken out of a list is no emptied field, and a list left with no row
 * at all is one.
 *
 * Read by the fields the document declares, so each counts once, whatever its
 * value is made of: the text of a block in a page is no field, and a page
 * counts only where all of its blocks are gone.
 *
 * @module lib/form/emptied-fields
 */
import type { FieldConfig } from "nextly/config";
import {
  isFieldGroupFieldType,
  readFieldGroupType,
} from "nextly/field-group-type";

import { isRichTextEmpty } from "@admin/lib/field-validation";

import { instanceFields, nestedFields } from "./stored-references";

type Values = Record<string, unknown>;

const isValues = (value: unknown): value is Values =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const valuesOf = (value: unknown): Values => (isValues(value) ? value : {});

const nameOf = (field: FieldConfig): string | undefined => {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" && name !== "" ? name : undefined;
};

/** Whether nothing in a value says anything. A switch that is off does. */
function saysNothing(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return isValues(value) && Object.values(value).every(saysNothing);
}

/** Whether a field that holds no others holds nothing. */
function isEmpty(field: FieldConfig, value: unknown): boolean {
  if (field.type === "richText") return isRichTextEmpty(value);
  // A page builder's document: its blocks, not what surrounds them.
  if (isValues(value) && Array.isArray(value.nodes)) {
    return value.nodes.length === 0;
  }
  return saysNothing(value);
}

/** Whether `now` was filled in and `next` is not: no author fills in an off. */
function wasEmptied(
  next: unknown,
  now: unknown,
  empty: (value: unknown) => boolean
): boolean {
  return now !== false && !empty(now) && empty(next);
}

/** A row's id as one text, however it is stored; none for a row without one. */
function idOf(row: unknown): string | undefined {
  const { id } = valuesOf(row);
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/**
 * Finds a row in `list` by another copy of it: by its id, or by its place
 * where neither was ever given one. Undefined where it isn't there.
 */
function rowsFrom(
  list: unknown
): (row: unknown, index: number) => Values | undefined {
  const rows = (Array.isArray(list) ? list : []).filter(isValues);
  return (row, index) => {
    const id = idOf(row);
    if (id !== undefined) return rows.find(each => idOf(each) === id);
    const there = rows[index];
    return idOf(there) === undefined ? there : undefined;
  };
}

/**
 * A repeater's or a list of field groups' rows, each with its own fields; the
 * list itself, once, where it held rows and has none left.
 */
function emptiedInRows(
  next: unknown,
  now: readonly unknown[],
  fieldsOf: (row: Values) => readonly FieldConfig[]
): number {
  if (saysNothing(next)) return now.length > 0 ? 1 : 0;
  const rowOf = rowsFrom(next);
  return now.reduce<number>((count, row, index) => {
    if (!isValues(row)) return count;
    const found = rowOf(row, index);
    // Taken out, or made into another kind of field group, which is the same.
    if (
      found === undefined ||
      readFieldGroupType(found) !== readFieldGroupType(row)
    ) {
      return count;
    }
    return count + emptiedIn(fieldsOf(row), found, row);
  }, 0);
}

/** One field, or what it holds. */
function emptiedOf(field: FieldConfig, next: unknown, now: unknown): number {
  if (field.type === "group") {
    return isValues(now)
      ? emptiedIn(nestedFields(field), valuesOf(next), now)
      : 0;
  }
  if (field.type === "repeater") {
    return Array.isArray(now)
      ? emptiedInRows(next, now, () => nestedFields(field))
      : 0;
  }
  if (isFieldGroupFieldType(field.type)) {
    const rowFields = (row: Values) => instanceFields(field, row);
    if (Array.isArray(now)) return emptiedInRows(next, now, rowFields);
    if (!isValues(now)) return 0;
    const { id: _now, ...instance } = now;
    const { id: _next, ...replaced } = valuesOf(next);
    return emptiedInRows([replaced], [instance], rowFields);
  }
  return wasEmptied(next, now, value => isEmpty(field, value)) ? 1 : 0;
}

/** One field with what `next` leaves out inside it as `now` holds it. */
function wholeField(field: FieldConfig, next: unknown, now: unknown): unknown {
  if (field.type === "group") {
    return isValues(next) && isValues(now)
      ? wholeLevel(nestedFields(field), next, now)
      : next;
  }
  const rows = field.type === "repeater";
  if (!rows && !isFieldGroupFieldType(field.type)) return next;
  const wholeRow = (row: unknown, was: unknown): unknown =>
    isValues(row) &&
    isValues(was) &&
    readFieldGroupType(row) === readFieldGroupType(was)
      ? wholeLevel(
          rows ? nestedFields(field) : instanceFields(field, was),
          row,
          was
        )
      : row;
  if (!Array.isArray(next)) return wholeRow(next, now);
  const rowOf = rowsFrom(now);
  return next.map((row, index) => wholeRow(row, rowOf(row, index)));
}

/** A group's or a row's values with each one `next` leaves out as `now` has it. */
function wholeLevel(
  fields: readonly FieldConfig[],
  next: Values,
  now: Values
): Values {
  return { ...now, ...next, ...wholeFields(fields, next, now) };
}

/** The fields `next` names, each whole. */
function wholeFields(
  fields: readonly FieldConfig[],
  next: Values,
  now: Values
): Values {
  return fields.reduce<Values>((whole, field) => {
    const name = nameOf(field);
    if (name === undefined) {
      return { ...whole, ...wholeFields(nestedFields(field), next, now) };
    }
    return name in next
      ? { ...whole, [name]: wholeField(field, next[name], now[name]) }
      : whole;
  }, {});
}

/** Keys a level holds beside its fields, which no author fills. */
const NOT_A_FIELD: ReadonlySet<string> = new Set([
  "id",
  "createdAt",
  "updatedAt",
]);

/** How many of one level's fields `next` empties. */
function emptiedIn(
  fields: readonly FieldConfig[],
  next: Values,
  now: Values
): number {
  const declared = new Set<string>();
  const ofFields = (level: readonly FieldConfig[]): number =>
    level.reduce((count, field) => {
      const name = nameOf(field);
      // A group with no name only lays its fields out on this level.
      if (name === undefined) return count + ofFields(nestedFields(field));
      declared.add(name);
      return count + emptiedOf(field, next[name], now[name]);
    }, 0);
  const counted = ofFields(fields);
  // What the fields don't name, such as a title the document has of its own;
  // which field group a row is says nothing an author wrote.
  const type = readFieldGroupType(now);
  const others = Object.entries(now).filter(
    ([key, value]) =>
      !declared.has(key) &&
      !NOT_A_FIELD.has(key) &&
      !key.startsWith("_") &&
      value !== type &&
      wasEmptied(next[key], value, saysNothing)
  );
  return counted + others.length;
}

/** A recovery point as taking it into the document would have it. */
export interface TakenIn {
  /** The point's values, whole: see {@link takenInto}. */
  values: unknown;
  /** How many fields that hold something now they leave with nothing. */
  emptied: number;
}

/**
 * What putting `next` in place of `now` gives, by the fields the document
 * declares, and how many of them it empties: those in groups, rows and field
 * groups among them.
 *
 * A field `next` says nothing of stays as it is. Inside a group, a row or a
 * field group it is put back from `now`, since a save of one that leaves a
 * text out empties that text: a page whose inputs are drawn would show it
 * still there, and a view that draws none would lose it.
 */
export function takenInto(
  now: unknown,
  next: unknown,
  fields: readonly FieldConfig[]
): TakenIn {
  if (!isValues(next) || !isValues(now)) return { values: next, emptied: 0 };
  const values = { ...next, ...wholeFields(fields, next, now) };
  const named = Object.fromEntries(
    Object.entries(now).filter(([key]) => key in values)
  );
  return { values, emptied: emptiedIn(fields, values, named) };
}
