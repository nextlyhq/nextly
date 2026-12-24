/**
 * Whether a field-group instance in its own table is a stored row or one a save writes as new: the
 * one rule every pass that asks follows, so none of them tells the two apart differently. The field
 * rules' judgement asks it, so does a publish's check of the document a promotion writes, and so
 * does the combining of a change kept by part, which leaves a new row's unsent text unset.
 */
import {
  holdsInstances,
  type SharedStructureShape,
} from "../i18n/shared-structure";

import type { FieldGroupInstanceVisit } from "./field-group-instances";
import { instanceHeld, namesNoInstance } from "./one-instance";
import { readFieldGroupType } from "./storage/field-group-type-key";

/** Where a visit reaches an instance: what the rule reads of it. */
type Reached = Pick<
  FieldGroupInstanceVisit,
  "instance" | "field" | "slug" | "single" | "alone" | "outer"
>;

/**
 * A stored instance's identity: the identity of the stored instance holding it
 * ("" for one on the document), the field holding it, its field group, and its
 * id there. The save looks an instance up among the rows its own field holds
 * under its own parent row, so an id from another field, or from under another
 * instance, names no row here, and the instance is created.
 */
export function instanceKey(
  parent: string,
  field: string,
  slug: string,
  id: string
): string {
  return JSON.stringify([parent, field, slug, id]);
}

/**
 * The key a single field group's field has its stored instance under,
 * whatever id an instance is sent with: the save updates the row that field's
 * instance is, so any instance sent for it is that row. A dynamic zone's
 * blocks, even a single one, are matched by id.
 */
function singleInstanceKey(
  parent: string,
  field: string,
  slug: string
): string {
  return instanceKey(parent, field, slug, "");
}

/**
 * The stored instance one in its own table is matched to under `parent`, by the id it carries or
 * as its field's one instance, with the identity the instances placed in it name as their parent;
 * none without stored instances, or under a parent that matched none.
 *
 * A field of one field group replaces its instance in place under whatever id it is sent; one of
 * several takes an instance sent under no id for its stored one where it is of that one's field
 * group, as every other pass of the save does (`isStoredOne`), and one under another id for
 * another instance.
 */
function matchedStored(
  existing: ReadonlyMap<string, string> | undefined,
  parent: string | undefined,
  at: Pick<
    FieldGroupInstanceVisit,
    "instance" | "field" | "slug" | "single" | "alone"
  >
): { id: string; key: string } | undefined {
  if (existing === undefined || parent === undefined) return undefined;
  const { instance, field, slug } = at;
  const byId =
    typeof instance.id === "string"
      ? existing.get(instanceKey(parent, field, slug, instance.id))
      : undefined;
  const asTheOne = at.single || (at.alone && namesNoInstance(instance));
  const id =
    byId ??
    (asTheOne
      ? existing.get(singleInstanceKey(parent, field, slug))
      : undefined);
  return id === undefined
    ? undefined
    : { id, key: instanceKey(parent, field, slug, id) };
}

/**
 * Whether an instance in its own table is a stored row or one the save writes as new, as the save
 * tells: matched by the id it carries or as its field's one instance (`matchedStored`), under the
 * row its parent was matched to. Under a parent the save creates, every instance is created too,
 * whatever id it carries. Records the identity the instances placed in it name as their parent;
 * the walk reaches an instance before what it holds.
 *
 * The one rule both the field rules' judgement (`standingOf`) and a publish's check
 * (`withNewRowDefaults`) follow, so neither tells a new row from a stored one differently.
 */
export function rowStanding(
  reached: Reached,
  existing: ReadonlyMap<string, string> | undefined,
  identity: WeakMap<object, string>
): {
  match: { id: string; key: string } | undefined;
  newRow: boolean;
  /** The identity of the stored row its parent was matched to; none under a new parent. */
  parent: string | undefined;
} {
  const parent = reached.outer === undefined ? "" : identity.get(reached.outer);
  const match = matchedStored(existing, parent, reached);
  if (match) identity.set(reached.instance, match.key);
  return {
    match,
    newRow: existing !== undefined && match === undefined,
    parent,
  };
}

/**
 * Where the one instance a field holding one stores, of whichever field group, is recorded: no
 * field group's slug is empty, so no instance's own identity is this.
 */
export function oneInstanceKey(parent: string, field: string): string {
  return instanceKey(parent, field, "", "");
}

/**
 * Record a stored instance in its own table under its identity, to the id it is stored under, and
 * as its field's one instance where that field holds one; with the identity the instances placed
 * in it name as their parent. One without an id, or under a parent with none, names no row.
 */
export function recordStoredKey(
  keys: Map<string, string>,
  identity: WeakMap<object, string>,
  reached: Reached
): void {
  const { instance, slug, field, alone, outer } = reached;
  const parent = outer === undefined ? "" : identity.get(outer);
  if (typeof instance.id !== "string" || parent === undefined) return;
  const key = instanceKey(parent, field, slug, instance.id);
  identity.set(instance, key);
  keys.set(key, instance.id);
  if (alone) {
    keys.set(singleInstanceKey(parent, field, slug), instance.id);
    keys.set(oneInstanceKey(parent, field), instance.id);
  }
}

/**
 * Which instances a change holds in a document field of `name` are new rows against what the
 * field holds live, `live`, by {@link rowStanding}: none live, one put in place of the live one,
 * or a row a list does not hold yet. Read by the field's shape: one instance for a group, a list
 * for a repeater; of one field group where the shape names no kinds.
 */
export function newRowsOf(
  name: string,
  live: unknown,
  shape: Pick<
    SharedStructureShape,
    "kind" | "byType" | "fieldGroup" | "inPlace"
  >
): (row: Record<string, unknown>) => boolean {
  const alone = shape.kind === "group";
  const reachedAt = (instance: Record<string, unknown>): Reached => {
    // Of one field group, any instance is its one. A field offering field groups names each
    // instance's, even where it offers one only, and matches it by id: its shape alone cannot
    // tell the two apart, the kind an instance names does.
    const type = holdsInstances(shape)
      ? readFieldGroupType(instance)
      : undefined;
    const single = alone && shape.byType === undefined && type === undefined;
    return {
      instance,
      field: name,
      // Read by the field alone where it holds one field group, live and held alike.
      slug: single ? "" : (type ?? ""),
      single,
      alone,
    };
  };
  const keys = new Map<string, string>();
  const identity = new WeakMap<object, string>();
  const liveRows = alone
    ? [instanceHeld(live)]
    : Array.isArray(live)
      ? live
      : [];
  for (const row of liveRows) {
    if (isRecord(row)) recordStoredKey(keys, identity, reachedAt(row));
  }
  return row =>
    rowStanding(reachedAt(row), keys, new WeakMap<object, string>()).newRow;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
