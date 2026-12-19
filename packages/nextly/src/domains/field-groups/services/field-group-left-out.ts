/**
 * The stored field-group instances a host write takes away: those a list or a
 * dynamic zone it sends leaves out, each with its field group, for the write
 * to judge as removing what they hold (`dropped-container-fields`).
 *
 * @module domains/field-groups/services/field-group-left-out
 */
import type { FieldConfig } from "../../../collections/fields/types";
import type { DynamicFieldGroupRecord } from "../../../schemas/dynamic-field-groups/types";
import { readFieldGroupType } from "../storage/field-group-type-key";

import type { ComponentRow } from "./field-group-utils";

/** A stored instance as one language holds it; no language for the write's own. */
export interface StoredLanguage {
  readonly values: Record<string, unknown>;
  readonly locale?: string;
}

/** One stored instance a host write removes, and its field group. */
export interface RemovedInstance {
  readonly slug: string;
  readonly fields: FieldConfig[];
  readonly row: ComponentRow;
  /** The table the instance is stored in, which its own field groups name as their parent. */
  readonly tableName: string;
}

/** The stored rows of `existing` that the instances a write sends leave out. */
function rowsLeftOut(
  existing: readonly ComponentRow[],
  instances: readonly unknown[]
): ComponentRow[] {
  const sent = new Set(
    instances.flatMap(instance =>
      typeof instance === "object" &&
      instance !== null &&
      typeof (instance as { id?: unknown }).id === "string"
        ? [(instance as { id: string }).id]
        : []
    )
  );
  return existing.filter(row => !sent.has(String(row.id)));
}

/** The instances of one field group's list that a write leaves out. */
export function listLeftOut(
  existing: readonly ComponentRow[],
  instances: readonly unknown[],
  list: { slug: string; fields: FieldConfig[]; tableName: string }
): RemovedInstance[] {
  return rowsLeftOut(existing, instances).map(row => ({
    slug: list.slug,
    fields: list.fields,
    row,
    tableName: list.tableName,
  }));
}

/**
 * The instances of a dynamic zone, across its field groups' tables, that a
 * write leaves out: as the zone's save decides, a sent instance keeps the
 * stored one only where its id names it and its type is stored in the same
 * table; one sent as another type replaces it.
 */
export function zoneLeftOut(
  existing: ReadonlyMap<string, { row: ComponentRow; tableName: string }>,
  metas: ReadonlyMap<string, DynamicFieldGroupRecord>,
  instances: readonly unknown[]
): RemovedInstance[] {
  const stored = [...existing.values()];
  const kept = instances.filter(instance => {
    if (typeof instance !== "object" || instance === null) return false;
    const id = (instance as { id?: unknown }).id;
    const type = readFieldGroupType(instance);
    const entry = typeof id === "string" ? existing.get(id) : undefined;
    const meta = type === undefined ? undefined : metas.get(type);
    return entry !== undefined && meta?.tableName === entry.tableName;
  });
  return rowsLeftOut(
    stored.map(entry => entry.row),
    kept
  ).flatMap(row => {
    const tableName = existing.get(row.id)?.tableName;
    const found = [...metas].find(([, meta]) => meta.tableName === tableName);
    return found === undefined
      ? []
      : [
          {
            slug: found[0],
            fields: found[1].fields,
            row,
            tableName: found[1].tableName,
          },
        ];
  });
}

/** The ids of `instances`, by the table each is stored in. */
export function idsByTable(
  instances: readonly RemovedInstance[]
): Map<string, string[]> {
  const byTable = new Map<string, string[]>();
  for (const { tableName, row } of instances) {
    const ids = byTable.get(tableName) ?? [];
    ids.push(String(row.id));
    byTable.set(tableName, ids);
  }
  return byTable;
}

/** The ids of `instances`, with their field group's fields, by field group. */
export function instancesBySlug(
  instances: readonly RemovedInstance[]
): Map<string, { fields: FieldConfig[]; ids: string[] }> {
  const bySlug = new Map<string, { fields: FieldConfig[]; ids: string[] }>();
  for (const { slug, fields, row } of instances) {
    const group = bySlug.get(slug) ?? { fields, ids: [] };
    group.ids.push(String(row.id));
    bySlug.set(slug, group);
  }
  return bySlug;
}
