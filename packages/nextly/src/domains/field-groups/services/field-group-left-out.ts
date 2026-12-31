/**
 * The stored field-group instances a host write takes away: those a list or a
 * dynamic zone it sends leaves out, each with its field group, for the write
 * to judge as removing what they hold (`dropped-container-fields`); and those
 * it keeps, with what it sends for each, where it may take more a level down.
 *
 * @module domains/field-groups/services/field-group-left-out
 */
import type { FieldConfig } from "../../../collections/fields/types";
import type { DynamicFieldGroupRecord } from "../../../schemas/dynamic-field-groups/types";
import { namesNoInstance } from "../one-instance";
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

/**
 * A stored instance a host write keeps, with what it sends for it: a level of
 * its own, whose field groups the write may clear or reduce in turn.
 */
export interface KeptInstance {
  readonly storedId: string;
  /** The table the instance is stored in, which its own field groups name as their parent. */
  readonly tableName: string;
  readonly fields: FieldConfig[];
  readonly sent: Record<string, unknown>;
}

/** Whether `value` is an instance as a write sends one: an object. */
function isInstance(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** The instances of one field group's list that a write keeps: by their id. */
export function listKept(
  existing: readonly ComponentRow[],
  instances: readonly unknown[],
  list: { fields: FieldConfig[]; tableName: string }
): KeptInstance[] {
  const stored = new Set(existing.map(row => String(row.id)));
  return instances.flatMap(instance =>
    isInstance(instance) &&
    typeof instance.id === "string" &&
    stored.has(instance.id)
      ? [
          {
            storedId: instance.id,
            tableName: list.tableName,
            fields: list.fields,
            sent: instance,
          },
        ]
      : []
  );
}

/**
 * The id of the stored instance a sent one of a dynamic zone keeps, as the
 * zone's save decides it: the one its id names, where its type is stored in
 * the same table. A zone holding one instance keeps the stored one too for
 * an instance of its field group sent under no id (`nameStoredInstance`). One
 * sent as another type keeps nothing, and replaces it.
 */
function zoneKeptId(
  existing: ReadonlyMap<string, { row: ComponentRow; tableName: string }>,
  metas: ReadonlyMap<string, DynamicFieldGroupRecord>,
  instance: unknown,
  holdsOne: boolean
): string | undefined {
  if (!isInstance(instance)) return undefined;
  const tableName = zoneTableOf(metas, instance);
  if (tableName === undefined) return undefined;
  if (holdsOne && namesNoInstance(instance)) {
    return firstStoredIn(existing, tableName);
  }
  const id = instance.id;
  return typeof id === "string" && existing.get(id)?.tableName === tableName
    ? id
    : undefined;
}

/** The table a zone's instance is stored in, by the field group it names. */
function zoneTableOf(
  metas: ReadonlyMap<string, DynamicFieldGroupRecord>,
  instance: Record<string, unknown>
): string | undefined {
  const type = readFieldGroupType(instance);
  return type === undefined ? undefined : metas.get(type)?.tableName;
}

/**
 * The first stored instance of `tableName`, as `nameStoredInstance` names one sent under no id:
 * the row the save keeps, so every other is judged as the removal it is.
 */
function firstStoredIn(
  existing: ReadonlyMap<string, { row: ComponentRow; tableName: string }>,
  tableName: string
): string | undefined {
  for (const [id, entry] of existing) {
    if (entry.tableName === tableName) return id;
  }
  return undefined;
}

/**
 * The stored instances of a dynamic zone a write keeps (`zoneKeptId`), each
 * with what it sends for it and its field group's fields. `holdsOne` for a
 * zone holding one instance, not a list of them.
 */
export function zoneKept(
  existing: ReadonlyMap<string, { row: ComponentRow; tableName: string }>,
  metas: ReadonlyMap<string, DynamicFieldGroupRecord>,
  instances: readonly unknown[],
  holdsOne = false
): KeptInstance[] {
  return instances.flatMap(instance => {
    const storedId = zoneKeptId(existing, metas, instance, holdsOne);
    const type = readFieldGroupType(instance);
    const meta = type === undefined ? undefined : metas.get(type);
    if (storedId === undefined || meta === undefined || !isInstance(instance)) {
      return [];
    }
    return [
      {
        storedId,
        tableName: meta.tableName,
        fields: meta.fields,
        sent: instance,
      },
    ];
  });
}

/**
 * The instances of a dynamic zone, across its field groups' tables, that a
 * write leaves out: every stored one no sent instance keeps (`zoneKept`).
 * `holdsOne` for a zone holding one instance, not a list of them.
 */
export function zoneLeftOut(
  existing: ReadonlyMap<string, { row: ComponentRow; tableName: string }>,
  metas: ReadonlyMap<string, DynamicFieldGroupRecord>,
  instances: readonly unknown[],
  holdsOne = false
): RemovedInstance[] {
  const stored = [...existing.values()];
  const kept = zoneKept(existing, metas, instances, holdsOne).map(
    ({ storedId }) => ({ id: storedId })
  );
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

/** A zone's stored rows by field group (`metaCache`), from its rows by table. */
export function storedBySlug(
  metaCache: ReadonlyMap<string, DynamicFieldGroupRecord>,
  byTable: ReadonlyMap<string, readonly ComponentRow[]>
): Map<string, readonly ComponentRow[]> {
  return new Map(
    [...metaCache.values()].map(
      meta => [meta.slug, byTable.get(meta.tableName) ?? []] as const
    )
  );
}

/**
 * The stored instances a list or zone keeps, by field group: each field
 * group's stored rows (`stored`, by slug) the write does not leave out
 * (`leftOut`). A field group keeping one instance or none is not named: one
 * kept instance is read on its own as it is.
 */
export function keptIdsOf(
  stored: ReadonlyMap<string, readonly ComponentRow[]>,
  leftOut: readonly RemovedInstance[]
): Map<string, string[]> {
  const gone = new Set(leftOut.map(each => String(each.row.id)));
  const kept = new Map<string, string[]>();
  for (const [slug, rows] of stored) {
    const ids = rows.map(row => String(row.id)).filter(id => !gone.has(id));
    if (ids.length > 1) kept.set(slug, ids);
  }
  return kept;
}
