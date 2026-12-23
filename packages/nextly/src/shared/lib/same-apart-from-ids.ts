/**
 * Whether two rows hold the same values once the ids the system gives rows
 * are set aside: the test by which a row sent without its id is known to be
 * the stored row at its place, for its id and for the passwords it keeps.
 *
 * Only the system's ids are set aside, read from the schema: a repeater row's
 * own `id`, at any depth, and an inline field-group instance's. An `id` the
 * schema declares as a field is the author's value, and is compared like any
 * other: two rows told apart only by it are different rows. A reference is
 * compared as the reference a write stores, so a row read at depth, with
 * its relationships populated, still matches the row stored from it.
 *
 * @module shared/lib/same-apart-from-ids
 */
import { declaresOwnId } from "../../collections/fields/repeater-row-identity";
import { normalizeRelationshipValue } from "../../domains/collections/services/collection-utils";

import { deepEqual } from "./deep-equal";
import { fieldNamesWithReadRules } from "./field-level-registry";

/** The field shape this reads: a name, a type, and the fields it holds. */
interface RowField {
  readonly name?: string;
  readonly type: string;
  readonly fields?: readonly RowField[];
  /** A relationship's target, a list where it may point at several. */
  readonly relationTo?: unknown;
  /** The field's own rules: one that names `read` may hide the field from a writer. */
  readonly access?: { readonly read?: unknown };
}

/**
 * The fields of one inline field-group instance a field holds, or nothing
 * where the field is no field-group field or the instance's fields are not
 * known. Given by the caller, which knows the field groups the write reaches.
 */
export type InstanceFieldsOf = (
  field: RowField,
  instance: Record<string, unknown>
) => readonly RowField[] | undefined;

/** How a value is copied for comparison: the instance schemas it can read. */
interface Copying {
  readonly instanceFields: InstanceFieldsOf | undefined;
  /** The fields a rule may hide from some writer, by name (`fieldNamesWithReadRules`). */
  readonly hidden: ReadonlySet<string>;
}

/**
 * Whether a sent row holds what the stored one does, once the system's row
 * ids are set aside, and only in what the sent row carries (`asSentHoldsIt`).
 * A field whose rules name `read`, here or anywhere (`fieldNamesWithReadRules`), is left out on
 * both sides, so the answer never turns on a value some writer may not read. `fields` are the row's own fields; without them the
 * row's own `id` and the `id` of every row of a list it holds, at any depth,
 * are set aside, as the pairing of rows reads ids (`rowId`), for a row or an
 * instance whose fields are not known. `instanceFields` opens inline field-group instances, so the row ids
 * of a repeater inside one are set aside too. A key holding `undefined`
 * counts as absent, as storing the value as JSON leaves it out.
 */
export function sameApartFromIds(
  sent: unknown,
  stored: unknown,
  fields?: readonly RowField[],
  instanceFields?: InstanceFieldsOf
): boolean {
  const copying: Copying = {
    instanceFields,
    hidden: fieldNamesWithReadRules(),
  };
  const sentCopy = withoutRowIds(sent, fields, copying);
  return deepEqual(
    sentCopy,
    asSentHoldsIt(withoutRowIds(stored, fields, copying), sentCopy)
  );
}

/**
 * The stored value narrowed to the keys the sent one carries, at every depth: a value a writer
 * leaves out of a row (one they may not read, or one they do not send) is not compared, so the
 * row is still the stored one, and the save judges leaving it out as it judges any omission. A
 * key the sent row carries and the stored one lacks, a list of another length, or another value,
 * still tells the two apart.
 */
function asSentHoldsIt(stored: unknown, sent: unknown): unknown {
  if (Array.isArray(stored) && Array.isArray(sent)) {
    return stored.length === sent.length
      ? stored.map((row, index) => asSentHoldsIt(row, sent[index]))
      : stored;
  }
  if (!isRecord(stored) || !isRecord(sent)) return stored;
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(sent)) {
    if (Object.hasOwn(stored, key))
      out[key] = asSentHoldsIt(stored[key], sent[key]);
  }
  return out;
}

/** The named fields of one level, layout containers opened onto it. */
function namedFields(fields: readonly RowField[]): Map<string, RowField> {
  const named = new Map<string, RowField>();
  for (const field of fields) {
    if (field.name === undefined || field.name === "") {
      for (const [name, inner] of namedFields(field.fields ?? [])) {
        named.set(name, inner);
      }
    } else {
      named.set(field.name, field);
    }
  }
  return named;
}

/** A copy of one row without the id the system gives it, nor its rows'. */
function withoutRowIds(
  row: unknown,
  fields: readonly RowField[] | undefined,
  copying: Copying
): unknown {
  if (!isRecord(row)) return row;
  const own = fields === undefined || !declaresOwnId(fields);
  return copyLevel(row, fields, own, copying);
}

/**
 * One level copied for comparison: `dropId` leaves out its own `id`, and
 * each repeater it holds is copied row by row, each without its system id.
 * Values the schema does not describe are compared as they are.
 */
function copyLevel(
  level: Record<string, unknown>,
  fields: readonly RowField[] | undefined,
  dropId: boolean,
  copying: Copying
): Record<string, unknown> {
  const named = fields === undefined ? undefined : namedFields(fields);
  // A null prototype, so an own `__proto__` key is copied as a key and
  // compared, rather than setting the copy's prototype and dropping out.
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, held] of Object.entries(level)) {
    if (held === undefined || (dropId && key === "id")) continue;
    const field = named?.get(key);
    // A field a rule may hide from its writer is never compared, on either side: whether a row
    // is a stored one must not turn on a value its writer may not read, or the answer would tell
    // them that value.
    if (field?.access?.read !== undefined || copying.hidden.has(key)) continue;
    out[key] = copyValue(held, field, fields === undefined, copying);
  }
  return out;
}

/** One value of a level copied for comparison: by its field, or as no schema describes it. */
function copyValue(
  held: unknown,
  field: RowField | undefined,
  schemaless: boolean,
  copying: Copying
): unknown {
  // An instant as the text it is stored and read as, so a row read back holds the same value.
  const value = held instanceof Date ? held.toISOString() : held;
  if (field !== undefined) return copyHeld(value, field, copying);
  return schemaless ? withoutListRowIds(value, copying) : value;
}

/**
 * A value no schema describes, copied for comparison as the pairing of rows reads it (`rowId`):
 * each row of a list at any depth without its own `id`, and every other value as it is. A group's
 * own `id`, outside a list, is kept.
 */
function withoutListRowIds(value: unknown, copying: Copying): unknown {
  if (Array.isArray(value)) {
    return value.map(row =>
      isRecord(row) ? copyLevel(row, undefined, true, copying) : row
    );
  }
  return isRecord(value) ? copyLevel(value, undefined, false, copying) : value;
}

/** How each kind of field's value is copied for comparison. */
const COPY_BY_TYPE: Readonly<
  Record<string, (value: unknown, field: RowField, copying: Copying) => unknown>
> = {
  // Reduced as a write reduces it, so a populated row equals its id.
  relationship: (value, field) =>
    normalizeRelationshipValue(value, Array.isArray(field.relationTo)),
  upload: value => uploadReference(value),
  repeater: (value, field, copying) =>
    Array.isArray(value)
      ? value.map(row => withoutRowIds(row, field.fields ?? [], copying))
      : value,
  group: (value, field, copying) =>
    isRecord(value)
      ? copyLevel(value, field.fields ?? [], false, copying)
      : value,
};

/** One field's value copied for comparison, by what the field is. */
function copyHeld(value: unknown, field: RowField, copying: Copying): unknown {
  const byType = COPY_BY_TYPE[field.type];
  if (byType !== undefined) return byType(value, field, copying);
  return copyInstances(value, field, copying);
}

/**
 * Inline field-group instances, each without its own id (the server's) and
 * with its repeaters' row ids set aside; any other value as it is.
 */
function copyInstances(
  value: unknown,
  field: RowField,
  copying: Copying
): unknown {
  const resolve = copying.instanceFields;
  if (resolve === undefined) return value;
  const copy = (instance: unknown): unknown => {
    if (!isRecord(instance)) return instance;
    const fields = resolve(field, instance);
    return fields === undefined
      ? instance
      : copyLevel(instance, fields, true, copying);
  };
  return Array.isArray(value) ? value.map(copy) : copy(value);
}

/** An upload's value as the id it stores: a populated file is its id. */
function uploadReference(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(uploadReference);
  return isRecord(value) && "id" in value ? value.id : value;
}

/** A non-null, non-array object that isn't a date. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}
