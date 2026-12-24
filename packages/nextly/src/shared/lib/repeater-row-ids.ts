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
  malformedIds: MalformedRowIds;
  /**
   * Every id the stored value's rows carry at any depth, and the held change's (`alsoHeld`): built
   * the first time a malformed id is met, which is rare, so no ordinary write pays for it.
   */
  storedIds: () => ReadonlySet<string>;
  /** See {@link RowIdOptions.deferred}. */
  deferred?: DeferredRowId[];
}

/** A row id the walk would refuse, kept for a judgement made later: see `settleDeferredRowIds`. */
export interface DeferredRowId {
  /** The row's path in the document, for the refusal to name. */
  at: string;
  id: string;
}

/**
 * How a write treats a sent row whose id no text keeps and which the system does not hold: see
 * {@link RowIdOptions.malformedIds}.
 */
export type MalformedRowIds = "refuse" | "keep" | "renew";

/** How a write gives its rows ids. */
export interface RowIdOptions {
  /** For tests: writes take a random UUID. */
  newId?: () => string;
  /**
   * A sent row whose id holds a control character or half of a surrogate pair (`isMalformedRowId`):
   * refused (`"refuse"`, a save) where the stored list does not carry it, since giving the row
   * another id behind its sender's back would let a later resend of it double; one the stored
   * list carries is the system's own and kept. A restore or a field rewrite (`"keep"`) writes what
   * the system holds and keeps every such id. A copy (`"renew"`) gives such a row a fresh id: its
   * rows are new, and the id is the copied document's, never its writer's.
   */
  malformedIds?: MalformedRowIds;
  /**
   * The row ids a held change being published carries (`heldRowIdsOf`), which count as stored for
   * that check: it holds rows its earlier save kept, whose live rows may since have gone.
   */
  alsoHeld?: () => ReadonlySet<string>;
  /**
   * Where a write learns only later which held change it saves onto: each id it would refuse is
   * recorded here instead, the row keeping it, and `settleDeferredRowIds` refuses each that
   * change does not hold once it is read, before anything is written.
   */
  deferred?: DeferredRowId[];
}

/**
 * Whether `value` holds, anywhere, a string `id` no text keeps (`isMalformedRowId`): a check made
 * of nothing but the value, so a write asks for the row ids a held change holds only where an id
 * could need them.
 */
export function holdsMalformedRowId(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsMalformedRowId);
  if (!isPlainRecord(value)) return false;
  const id = rowId(value);
  if (id !== undefined && isMalformedRowId(id)) return true;
  return Object.values(value).some(holdsMalformedRowId);
}

/**
 * Refuse each of `deferred` that the held change a write saves onto does not hold (`held`), or
 * every one where it saves onto none: the refusal the walk recorded instead of making.
 */
export function settleDeferredRowIds(
  deferred: readonly DeferredRowId[],
  held?: () => ReadonlySet<string>
): void {
  for (const { at, id } of deferred) {
    if (held?.().has(id) !== true) refuseMalformedRowId(at);
  }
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
  const storedIds = once(() => {
    const ids = new Set(options.alsoHeld?.());
    forEachRow(stored, fields, reach, true, row => addRowId(row, ids));
    return ids;
  });
  const walk: RowIdWalk = {
    reach,
    newId: options.newId ?? randomUUID,
    malformedIds: options.malformedIds ?? "refuse",
    storedIds,
    deferred: options.deferred,
  };
  assignLevel(data, stored, fields, walk, true, new WeakSet(), "");
}

/**
 * The ids the rows of `document`, a held change of a document of `fields`, carry at any depth, read
 * the first time they are asked: its field groups placed on the document too, which a held change
 * holds inline, each read by the fields `fieldsOf` names for it.
 */
export function heldRowIdsOf(
  document: unknown,
  fields: readonly NamedField[],
  fieldsOf: FieldGroupReach["fieldsOf"]
): () => ReadonlySet<string> {
  return once(() => {
    const ids = new Set<string>();
    forEachRow(document, fields, { fieldsOf, direct: true }, true, row =>
      addRowId(row, ids)
    );
    return ids;
  });
}

/** `make`'s value, made the first time it is asked and kept. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/** `row`'s id, where it carries one, added to `into`. */
function addRowId(row: Record<string, unknown>, into: Set<string>): void {
  const id = rowId(row);
  if (id !== undefined) into.add(id);
}

/**
 * Each row of `level` the system gives an id, at any depth, as {@link assignLevel} reaches them
 * ({@link heldContainerOf}): a repeater's row (not one whose rows declare an `id` of their own)
 * and an instance of a field-group list. A row moved under another parent, or under a parent given
 * a fresh id, is found where it now is; a JSON value, or a text holding JSON, is content, and an
 * `id` in it is never taken for a row's.
 */
function forEachRow(
  level: unknown,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  atEntry: boolean,
  visit: (row: Record<string, unknown>) => void
): void {
  if (!isPlainRecord(level)) return;
  const walkFields = (list: readonly NamedField[], open: WeakSet<object>) => {
    for (const field of list) {
      if (!field.name) {
        if (!field.fields || open.has(field)) continue;
        open.add(field);
        walkFields(field.fields, open);
        open.delete(field);
      } else if (Object.hasOwn(level, field.name)) {
        forEachRowHeld(
          parsedValue(level[field.name]),
          field,
          reach,
          atEntry,
          visit
        );
      }
    }
  };
  walkFields(fields, new WeakSet());
}

/** {@link forEachRow} through the value one named field holds. */
function forEachRowHeld(
  value: unknown,
  field: NamedField,
  reach: FieldGroupReach,
  atEntry: boolean,
  visit: (row: Record<string, unknown>) => void
): void {
  const held = heldContainerOf(field, reach, atEntry);
  if (held?.kind === "group") {
    forEachRow(value, held.fields, reach, false, visit);
    return;
  }
  if (held === undefined || !Array.isArray(value)) {
    // A field's one instance is no row of a list, but what it holds is walked.
    if (held?.kind === "instances") {
      forEachRowIn(value, held.references, reach, visit);
    }
    return;
  }
  for (const row of value) {
    if (!isPlainRecord(row)) continue;
    if (held.kind === "instances") {
      visit(row);
      forEachRowIn(row, held.references, reach, visit);
    } else {
      if (!held.authoredIds) visit(row);
      forEachRow(row, held.fields, reach, false, visit);
    }
  }
}

/** {@link forEachRow} through what one field-group instance holds, by its field group's fields. */
function forEachRowIn(
  instance: unknown,
  references: { single?: string; many?: string[] },
  reach: FieldGroupReach,
  visit: (row: Record<string, unknown>) => void
): void {
  if (!isPlainRecord(instance)) return;
  const inner = instanceFields(instance, references, {
    reach,
    untypedZoneRows: "unknown",
  });
  if (inner !== undefined) forEachRow(instance, inner, reach, false, visit);
}

/**
 * What one named field holds that the row-id walks descend into, the one answer both the walk
 * giving ids ({@link assignHeld}) and the walk reading them ({@link forEachRow}) follow: a
 * repeater's rows, which get no system id where they declare an `id` of their own; a group's
 * fields; or field-group instances, except one placed directly on the entry where `reach` does
 * not follow it, which the write of its own table gives ids. `undefined` for anything else.
 */
function heldContainerOf(
  field: NamedField,
  reach: FieldGroupReach,
  atEntry: boolean
):
  | { kind: "rows"; fields: readonly NamedField[]; authoredIds: boolean }
  | { kind: "group"; fields: readonly NamedField[] }
  | { kind: "instances"; references: { single?: string; many?: string[] } }
  | undefined {
  // A container first: a reference rewritten into one keeps the slug it named, and its fields
  // already say what it holds.
  if (field.type === "repeater") {
    const rowFields = field.fields ?? [];
    return {
      kind: "rows",
      fields: rowFields,
      authoredIds: declaresOwnId(rowFields),
    };
  }
  if (field.type === "group" && field.fields) {
    return { kind: "group", fields: field.fields };
  }
  const references = extractFieldGroupReferences(field);
  if (references.single === undefined && references.many === undefined) {
    return undefined;
  }
  return atEntry && reach.direct !== true
    ? undefined
    : { kind: "instances", references };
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
  const held = heldContainerOf(field, walk.reach, atEntry);
  if (held?.kind === "rows") {
    const rowFields = held.fields;
    // A repeater whose rows declare a field of their own named `id` keeps
    // that value as authored: its rows get no system id, and only what they
    // hold is walked.
    const assign = held.authoredIds ? walkRowsOnly : assignRows;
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
  if (held?.kind === "group") {
    const groupFields = held.fields;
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
  if (held?.kind !== "instances") return;
  rewriteValue(level, name, value => {
    assignInstances(value, previous, held.references, walk, place.at);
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
    settleIntroducedMalformedId(row, walk, at);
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
 * A sent row whose id holds a control character or half of a surrogate pair (`isMalformedRowId`),
 * where nothing the system holds carries it (`storedIds`, any row of the stored value, not only the
 * list at the row's place): refused as its writer's (`"refuse"`), or, in a copy (`"renew"`), taken
 * off so the row gets a fresh one. One the system holds is its own, read and sent back as it was,
 * and kept, so a row saved under such an id before stays savable, publishable and restorable,
 * moved under another parent included.
 */
function settleIntroducedMalformedId(
  row: Record<string, unknown>,
  walk: RowIdWalk,
  at: string
): void {
  const given = rowId(row);
  if (
    walk.malformedIds === "keep" ||
    given === undefined ||
    !isMalformedRowId(given) ||
    walk.storedIds().has(given)
  ) {
    return;
  }
  if (walk.malformedIds === "renew") delete row.id;
  else if (walk.deferred !== undefined) walk.deferred.push({ at, id: given });
  else refuseMalformedRowId(at);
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
      settleIntroducedMalformedId(instance, walk, at);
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
