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

import { addressableFieldsOf } from "../addressable-fields";

import { rowId } from "./denied-change";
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
import { sameApartFromIds, type InstanceFieldsOf } from "./same-apart-from-ids";

/** What one walk carries through every level. */
interface RowIdWalk {
  reach: FieldGroupReach;
  newId: () => string;
}

/**
 * Give every repeater row in `data` an id, in place, at every depth, by the
 * rule in the module comment. `stored` is the value as stored (JSON text
 * allowed), or `undefined` for a create, where every row without an id gets a
 * fresh one. `stored` is only read, never changed. A container held as JSON
 * text in `data` is written back as text.
 *
 * `newId` is for tests; writes take a random UUID.
 */
export function assignRepeaterRowIds(
  data: Record<string, unknown>,
  stored: Record<string, unknown> | undefined,
  fields: readonly NamedField[],
  reach: FieldGroupReach,
  newId: () => string = randomUUID
): void {
  assignLevel(data, stored, fields, { reach, newId }, true, new WeakSet());
}

/**
 * The field-group instances `components` holds, by field name, with every repeater row in them
 * given its saved id as the field-group save gives it ({@link assignRepeaterRowIds}): paired with
 * the instance each replaces in `stored`, so a row sent unchanged without its id is the stored row
 * at its place, and its text in another language stays with it. An instance in a list pairs by
 * its own id; one without an id is new. A copy: neither argument is changed.
 */
export function withSavedRowIds(
  components: Record<string, unknown>,
  stored: Record<string, unknown>,
  fields: readonly NamedField[],
  reach: FieldGroupReach
): Record<string, unknown> {
  const byName = new Map(
    addressableFieldsOf(fields).flatMap(field =>
      typeof field.name === "string" ? [[field.name, field] as const] : []
    )
  );
  const withIds = (
    field: NamedField,
    instance: unknown,
    previous: unknown
  ): unknown => {
    if (!isPlainRecord(instance)) return instance;
    const copy = structuredClone(instance);
    // The instance's own fields, by the field group it names, as the field-group save reads them.
    const own = instanceFields(copy, extractFieldGroupReferences(field), {
      reach,
      untypedZoneRows: "unknown",
    });
    if (!own) return copy;
    const storedInstance = isPlainRecord(previous) ? previous : undefined;
    assignRepeaterRowIds(copy, storedInstance, own, reach);
    // A field group placed directly in this one is a row of its own, which the walk above leaves
    // to that row's own save: its rows are given their ids the same way, by its stored instance.
    const placed = Object.fromEntries(
      addressableFieldsOf(own).flatMap(child => {
        if (
          typeof child.name !== "string" ||
          !Object.hasOwn(copy, child.name)
        ) {
          return [];
        }
        const { single, many } = extractFieldGroupReferences(child);
        return single === undefined && many === undefined
          ? []
          : [[child.name, copy[child.name]] as const];
      })
    );
    if (Object.keys(placed).length === 0) return copy;
    return {
      ...copy,
      ...withSavedRowIds(placed, storedInstance ?? {}, own, reach),
    };
  };
  return Object.fromEntries(
    Object.entries(components).map(([name, value]) => {
      const field = byName.get(name);
      if (!field) return [name, value];
      const previous = parsedValue(stored[name]);
      if (Array.isArray(value)) {
        const storedList = Array.isArray(previous) ? previous : [];
        return [
          name,
          value.map(instance =>
            withIds(
              field,
              instance,
              storedList.find(
                row =>
                  rowId(row) !== undefined && rowId(row) === rowId(instance)
              )
            )
          ),
        ];
      }
      // One instance, stored by itself or as a list of one.
      const one = Array.isArray(previous) ? previous[0] : previous;
      return [name, withIds(field, value, one)];
    })
  );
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
  open: WeakSet<object>
): void {
  for (const field of fields) {
    if (!field.name) {
      // A layout container keeps its fields on this level. `open` holds the
      // ones open on this path, so one that reaches itself terminates.
      if (!field.fields || open.has(field)) continue;
      open.add(field);
      assignLevel(level, stored, field.fields, walk, atEntry, open);
      open.delete(field);
      continue;
    }
    // Own keys only: a field may be named like a member every object inherits.
    if (!Object.hasOwn(level, field.name)) continue;
    const previous =
      stored && Object.hasOwn(stored, field.name)
        ? parsedValue(stored[field.name])
        : undefined;
    assignHeld(level, field.name, field, previous, walk, atEntry);
  }
}

/** {@link assignLevel} through the value one named field holds. */
function assignHeld(
  level: Record<string, unknown>,
  name: string,
  field: NamedField,
  previous: unknown,
  walk: RowIdWalk,
  atEntry: boolean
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
        assign(value, Array.isArray(previous) ? previous : [], rowFields, walk);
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
          new WeakSet()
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
    assignInstances(value, previous, references, walk);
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
  walk: RowIdWalk
): void {
  rows.forEach((row, index) => {
    if (!isPlainRecord(row)) return;
    const atIndex = previous[index];
    const partner = isPlainRecord(atIndex) ? atIndex : undefined;
    assignLevel(row, partner, fields, walk, false, new WeakSet());
  });
}

/** The ids of one repeater's rows, then each row's own fields. */
function assignRows(
  rows: unknown[],
  previous: readonly unknown[],
  fields: readonly NamedField[],
  walk: RowIdWalk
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
    assignLevel(row, partner, fields, walk, false, new WeakSet());
  });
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
  walk: RowIdWalk
): void {
  // An untyped zone row's schema is a guess, so nothing is walked in it.
  const lookup = { reach: walk.reach, untypedZoneRows: "unknown" as const };
  const visit = (
    instance: Record<string, unknown>,
    candidate:
      | { stored: Record<string, unknown>; byIdentity: boolean }
      | undefined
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
    assignLevel(instance, partner, fields, walk, false, new WeakSet());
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
      const candidate = storedInstanceFor(instance, index, storedList);
      const given = rowId(instance);
      const id = given !== undefined && !used.has(given) ? given : walk.newId();
      instance.id = id;
      used.add(id);
      visit(instance, candidate);
    });
    return;
  }
  if (isPlainRecord(value) && isPlainRecord(previous)) {
    visit(value, {
      stored: previous,
      byIdentity: sameInstance(value, previous),
    });
  } else if (isPlainRecord(value)) {
    visit(value, undefined);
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
