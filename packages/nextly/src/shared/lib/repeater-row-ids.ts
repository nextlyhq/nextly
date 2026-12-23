/**
 * Saved ids for repeater rows.
 *
 * A repeater is stored whole, as one JSON value, so a row has no identity of
 * its own unless the value carries one. Every write gives each row an `id`
 * here, at every depth: a repeater on the entry, in a group, in another
 * repeater's rows, and in a field group held inline in any of those. An id
 * lets a reader follow one row across saves, reorders and restores, and lets
 * the write paths pair a row with the one it replaces.
 *
 * The rule, per sent row of one list:
 * - a non-empty string id, the first time the list carries it, is kept;
 * - an id the list already carried earlier gets a fresh one;
 * - a row without one takes the stored row's id only where the match is
 *   unambiguous: the stored row at the same index, unchanged (equal once every
 *   `id` key is set aside), whose id no other row of the list carries. Any
 *   other row without one (moved, edited or inserted by a writer that sends no
 *   ids) gets a fresh id. Pairing it any looser way, by position alone, would
 *   hand a moved row another row's id.
 *
 * Each row's own fields are then walked with the stored row holding the same
 * final id, so a nested repeater's rows pair with the rows they replace.
 *
 * The instances of a field-group list held inline in a row get an id too, minted once and moved
 * with the instance: one sent with an id keeps it, one sent without gets a fresh one, so a
 * language's text inside an instance is kept by that id.
 *
 * Run as the LAST step before a value is shaped for storage: after field-rule
 * merging and password keeping, so the ids never change what those decide,
 * and after populated references are reduced to ids, so an unchanged row
 * compares equal to the stored one.
 *
 * A field group placed directly on the entry is stored in its own table and
 * walked by that table's write, so an entry-level walk leaves it alone, as
 * the password walk does.
 *
 * @module shared/lib/repeater-row-ids
 */

import { randomUUID } from "node:crypto";

import { declaresOwnId } from "../../collections/fields/repeater-row-identity";
import { extractFieldGroupReferences } from "../../domains/field-groups/storage/field-group-field-type";

import { refuseMalformedRowId, rowId } from "./denied-change";
import {
  instanceFields,
  instanceFieldsFor,
  isPlainRecord,
  parsedValue,
  reachesFieldWhere,
  rewriteValue,
  sameInstance,
  type FieldGroupReach,
  type NamedField,
} from "./password-fields";
import { isMalformedRowId } from "./row-pairing";
import { sameApartFromIds, type InstanceFieldsOf } from "./same-apart-from-ids";

/** What one walk carries through every level. */
interface RowIdWalk {
  reach: FieldGroupReach;
  newId: () => string;
  /** See {@link RowIdOptions.malformedIds}. */
  malformedIds: "refuse" | "keep";
  /**
   * Every id the stored value, and each document of `alsoStored`, holds at any depth: built the
   * first time a malformed id is met, which is rare, so no ordinary write pays for it.
   */
  storedIds: () => ReadonlySet<string>;
}

/** How a write gives its rows ids. */
export interface RowIdOptions {
  /** For tests: writes take a random UUID. */
  newId?: () => string;
  /**
   * A sent row whose id holds a control character or half of a surrogate pair (`isMalformedRowId`):
   * refused (`"refuse"`, a save) where the stored list does not carry it, since giving the row
   * another id behind its sender's back would let a later resend of it double; one the stored
   * list carries is the system's own and kept. A restore or a field rewrite (`"keep"`) writes what
   * the system holds and keeps every such id.
   */
  malformedIds?: "refuse" | "keep";
  /**
   * Other documents the system holds whose row ids count as stored for that check, as the stored
   * value's own do wherever they sit in it: a held change being published holds rows its earlier
   * save kept, whose live rows may since have gone.
   */
  alsoStored?: readonly unknown[];
}

/**
 * Give every repeater row in `data` an id, in place, at every depth, by the
 * rule in the module comment. `stored` is the value as stored (JSON text
 * allowed), or `undefined` for a create, where every row without an id gets a
 * fresh one. `stored` is only read, never changed. A container held as JSON
 * text in `data` is written back as text.
 *
 * A row id no text keeps is refused where the writer introduced it (`options.malformedIds`).
 */
export function assignRepeaterRowIds(
  data: Record<string, unknown>,
  stored: Record<string, unknown> | undefined,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  options: RowIdOptions = {}
): void {
  let storedIds: Set<string> | undefined;
  const walk: RowIdWalk = {
    reach,
    newId: options.newId ?? randomUUID,
    malformedIds: options.malformedIds ?? "refuse",
    storedIds: () => {
      if (storedIds === undefined) {
        storedIds = new Set();
        for (const held of [stored, ...(options.alsoStored ?? [])]) {
          collectIds(held, storedIds);
        }
      }
      return storedIds;
    },
  };
  assignLevel(data, stored, fields, walk, true, new WeakSet(), "");
}

/**
 * Every string `id` `value` holds, at any depth, a container stored as JSON text read as its value:
 * the ids the system holds for a row, wherever the row sits, so one moved under another parent, or
 * under a parent given a fresh id, is still known.
 */
function collectIds(value: unknown, into: Set<string>): void {
  const held = parsedValue(value);
  if (Array.isArray(held)) {
    for (const item of held) collectIds(item, into);
    return;
  }
  if (!isPlainRecord(held)) return;
  const id = rowId(held);
  if (id !== undefined) into.add(id);
  for (const key of Object.keys(held)) collectIds(held[key], into);
}

/**
 * How a write treats the rows it carries, by whether it restores the version `sourceVersionNo` or
 * none (`null` or `undefined`): a restore writes what a version holds, so it keeps every row id in
 * it (`malformedIds`) and rows without ids beside the stored ones (`keepDeniedAtStored`'s
 * `idlessCopies`), `"keep"`; any other write `"refuse"`s both.
 */
export function restorePolicyOf(
  sourceVersionNo: number | null | undefined
): "refuse" | "keep" {
  return sourceVersionNo === undefined || sourceVersionNo === null
    ? "refuse"
    : "keep";
}

/**
 * Whether `fields` can hold a repeater row, at any depth, through the field
 * groups `reach` follows: lets a write skip reading the stored value it would
 * pair rows with when there is nothing to pair.
 */
export function reachesRepeaterField(
  fields: readonly NamedField[],
  reach: FieldGroupReach
): boolean {
  return reachesFieldWhere(fields, reach, field => field.type === "repeater");
}

/** {@link assignRepeaterRowIds} at one level of the value. */
function assignLevel(
  level: Record<string, unknown>,
  stored: Record<string, unknown> | undefined,
  fields: readonly NamedField[],
  walk: RowIdWalk,
  atEntry: boolean,
  open: WeakSet<object>,
  path: string
): void {
  for (const field of fields) {
    if (!field.name) {
      // A layout container keeps its fields on this level. `open` holds the
      // ones open on this path, so one that reaches itself terminates.
      if (!field.fields || open.has(field)) continue;
      open.add(field);
      assignLevel(level, stored, field.fields, walk, atEntry, open, path);
      open.delete(field);
      continue;
    }
    // Own keys only: a field may be named like a member every object inherits.
    if (!Object.hasOwn(level, field.name)) continue;
    const previous =
      stored && Object.hasOwn(stored, field.name)
        ? parsedValue(stored[field.name])
        : undefined;
    assignHeld(level, field.name, field, previous, walk, atEntry, {
      at: path ? `${path}.${field.name}` : field.name,
    });
  }
}

/** {@link assignLevel} through the value one named field holds. */
function assignHeld(
  level: Record<string, unknown>,
  name: string,
  field: NamedField,
  previous: unknown,
  walk: RowIdWalk,
  atEntry: boolean,
  /** The field's path in the document, for a refusal to name. */
  place: { at: string }
): void {
  // A container first: a reference rewritten into one keeps the slug it
  // named, and its fields already say what it holds.
  if (field.type === "repeater") {
    const rowFields = field.fields ?? [];
    // A repeater whose rows declare a field of their own named `id` keeps
    // that value as authored: its rows get no system id, and only what they
    // hold is walked.
    const assign = declaresOwnId(rowFields) ? walkRowsOnly : assignRows;
    rewriteValue(level, name, value => {
      if (Array.isArray(value)) {
        assign(
          value,
          Array.isArray(previous) ? previous : [],
          rowFields,
          walk,
          place.at
        );
      }
      return value;
    });
    return;
  }
  if (field.type === "group" && field.fields) {
    const groupFields = field.fields;
    rewriteValue(level, name, value => {
      if (isPlainRecord(value)) {
        const storedGroup = isPlainRecord(previous) ? previous : undefined;
        assignLevel(
          value,
          storedGroup,
          groupFields,
          walk,
          false,
          new WeakSet(),
          place.at
        );
      }
      return value;
    });
    return;
  }
  const references = extractFieldGroupReferences(field);
  if (references.single === undefined && references.many === undefined) {
    return;
  }
  // One placed directly on the entry is stored, and given its ids, by the
  // write of its own table.
  if (atEntry && walk.reach.direct !== true) return;
  rewriteValue(level, name, value => {
    assignInstances(value, previous, references, walk, place.at);
    return value;
  });
}

/**
 * The fields of rows given no id, each walked with the stored row at its
 * place: what that row holds is matched again by its own rules, which ask
 * for an unchanged row before any stored id passes on, so nothing moves.
 */
function walkRowsOnly(
  rows: unknown[],
  previous: readonly unknown[],
  fields: readonly NamedField[],
  walk: RowIdWalk,
  path: string
): void {
  rows.forEach((row, index) => {
    if (!isPlainRecord(row)) return;
    const atIndex = previous[index];
    const partner = isPlainRecord(atIndex) ? atIndex : undefined;
    assignLevel(
      row,
      partner,
      fields,
      walk,
      false,
      new WeakSet(),
      `${path}[${String(index)}]`
    );
  });
}

/** The ids of one repeater's rows, then each row's own fields. */
function assignRows(
  rows: unknown[],
  previous: readonly unknown[],
  fields: readonly NamedField[],
  walk: RowIdWalk,
  path: string
): void {
  // Every id the list carries, so a row without one never takes a stored id
  // another row of the list names, wherever in the list that row is.
  const carried = new Set<string>();
  for (const row of rows) {
    const id = rowId(row);
    if (id !== undefined) carried.add(id);
  }
  const storedById = new Map<string, Record<string, unknown>>();
  for (const storedRow of previous) {
    const id = rowId(storedRow);
    if (id !== undefined && isPlainRecord(storedRow) && !storedById.has(id)) {
      storedById.set(id, storedRow);
    }
  }
  const used = new Set<string>();
  rows.forEach((row, index) => {
    if (!isPlainRecord(row)) return;
    const at = `${path}[${String(index)}]`;
    refuseIntroducedMalformedId(row, walk, at);
    const { id, partner } = rowIdentity(row, index, previous, {
      fields,
      instanceFields: instanceFieldsFor(walk.reach),
      carried,
      used,
      storedById,
      newId: walk.newId,
    });
    used.add(id);
    row.id = id;
    assignLevel(row, partner, fields, walk, false, new WeakSet(), at);
  });
}

/**
 * Refuse a sent row whose id holds a control character or half of a surrogate pair
 * (`isMalformedRowId`) where the writer introduced it: nothing the system holds carries it
 * (`storedIds`, anywhere in the stored value, not only in the list at the row's place), and the
 * walk refuses (`malformedIds`). One the system holds is its own, read and sent back as it was,
 * and kept, so a row saved under such an id before stays savable, publishable and restorable,
 * moved under another parent included.
 */
function refuseIntroducedMalformedId(
  row: Record<string, unknown>,
  walk: RowIdWalk,
  at: string
): void {
  const given = rowId(row);
  if (
    walk.malformedIds === "refuse" &&
    given !== undefined &&
    isMalformedRowId(given) &&
    !walk.storedIds().has(given)
  ) {
    refuseMalformedRowId(at);
  }
}

/**
 * The id one sent row is stored under, and the stored row its own fields are
 * walked with: the one holding that id, or none for a fresh id.
 */
function rowIdentity(
  row: Record<string, unknown>,
  index: number,
  previous: readonly unknown[],
  list: {
    fields: readonly NamedField[];
    instanceFields: InstanceFieldsOf;
    carried: ReadonlySet<string>;
    used: ReadonlySet<string>;
    storedById: ReadonlyMap<string, Record<string, unknown>>;
    newId: () => string;
  }
): { id: string; partner: Record<string, unknown> | undefined } {
  const given = rowId(row);
  if (given !== undefined) {
    // A repeat names a row the list already has, so this one is a copy.
    if (list.used.has(given)) return { id: list.newId(), partner: undefined };
    return { id: given, partner: list.storedById.get(given) };
  }
  // Compared before anything below rewrites the row's nested ids.
  const atIndex = previous[index];
  const storedId = rowId(atIndex);
  if (
    storedId !== undefined &&
    isPlainRecord(atIndex) &&
    !list.carried.has(storedId) &&
    !list.used.has(storedId) &&
    sameApartFromIds(row, atIndex, list.fields, list.instanceFields)
  ) {
    return { id: storedId, partner: atIndex };
  }
  return { id: list.newId(), partner: undefined };
}

/**
 * {@link assignLevel} through the instances one inline field-group field
 * holds, each with the stored instance it replaces: the one its id names
 * (or, both without ids, the one at its place), or, for one sent without an
 * id, the stored one at its place when unchanged apart from the system's
 * ids, as a row is paired. An instance whose fields are not known is left as
 * it is.
 */
function assignInstances(
  value: unknown,
  previous: unknown,
  references: { single?: string; many?: string[] },
  walk: RowIdWalk,
  path: string
): void {
  // An untyped zone row's schema is a guess, so nothing is walked in it.
  const lookup = { reach: walk.reach, untypedZoneRows: "unknown" as const };
  const visit = (
    instance: Record<string, unknown>,
    candidate:
      | { stored: Record<string, unknown>; byIdentity: boolean }
      | undefined,
    at: string
  ) => {
    const fields = instanceFields(instance, references, lookup);
    if (fields === undefined) return;
    // Paired only with a stored instance of the same field group, and, for
    // one matched by place alone, only when it is unchanged.
    const partner =
      candidate !== undefined &&
      instanceFields(candidate.stored, references, lookup) === fields &&
      (candidate.byIdentity ||
        sameApartFromIds(
          instance,
          candidate.stored,
          fields,
          instanceFieldsFor(walk.reach)
        ))
        ? candidate.stored
        : undefined;
    assignLevel(instance, partner, fields, walk, false, new WeakSet(), at);
  };
  if (Array.isArray(value)) {
    const storedList = Array.isArray(previous) ? previous : [];
    // Each instance of a list keeps one id, minted once: a repeater or group holding the list
    // keeps one structure in every language, and an instance's text in each language is kept by
    // its id. Sent, the id is kept (a repeat in the list names a copy, which gets its own); sent
    // without one, the instance gets a fresh id, never a stored instance's by its place.
    const used = new Set<string>();
    value.forEach((instance, index) => {
      if (!isPlainRecord(instance)) return;
      const at = `${path}[${String(index)}]`;
      refuseIntroducedMalformedId(instance, walk, at);
      const candidate = storedInstanceFor(instance, index, storedList);
      const given = rowId(instance);
      const id = given !== undefined && !used.has(given) ? given : walk.newId();
      instance.id = id;
      used.add(id);
      visit(instance, candidate, at);
    });
    return;
  }
  if (isPlainRecord(value) && isPlainRecord(previous)) {
    visit(
      value,
      { stored: previous, byIdentity: sameInstance(value, previous) },
      path
    );
  } else if (isPlainRecord(value)) {
    visit(value, undefined, path);
  }
}

/**
 * The stored instance one sent instance of a list may replace: the one its
 * id names, or, sent without an id, the one at its place, to be judged
 * unchanged before it is taken.
 */
function storedInstanceFor(
  instance: Record<string, unknown>,
  index: number,
  storedList: readonly unknown[]
): { stored: Record<string, unknown>; byIdentity: boolean } | undefined {
  const id = rowId(instance);
  if (id !== undefined) {
    const match = storedList.find(stored => rowId(stored) === id);
    return isPlainRecord(match)
      ? { stored: match, byIdentity: true }
      : undefined;
  }
  const atIndex = storedList[index];
  return isPlainRecord(atIndex)
    ? { stored: atIndex, byIdentity: rowId(atIndex) === undefined }
    : undefined;
}
