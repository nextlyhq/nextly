/**
 * The relations a trashed entry keeps as a JSON list in a column (a
 * `hasMany` relationship or upload, a relationship to several collections,
 * a many-to-many inside a field group), checked at its restore for targets
 * deleted since.
 *
 * No foreign key reaches inside such a value, so the delete of a target
 * leaves it as it is, and the restore puts it back as it was kept. Each
 * reference whose target is gone is counted in what the restore reports it
 * could not put back, so nothing lost goes unsaid. Taking those references
 * out of the value is a later change.
 *
 * @module domains/trash/restore-json-relations
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { TrashedEntry } from "../../schemas/trash";
import { toColumn } from "../i18n/runtime/companion-schema-build";
import {
  componentRelationshipStoresJson,
  fieldsStoredOnRow,
  relationshipStoresJson,
} from "../schema/services/field-column-descriptor";

import type { CapturedField } from "./capture-entry";
import { keptColumn } from "./kept-values";
import { idsPresent } from "./put-back-references";
import type { IdFold } from "./restore-relations";

/** For each table a restore writes, its JSON relation columns and their targets. */
export type JsonRelationColumns = Map<string, Map<string, string[]>>;

/** A field's option, where it has options. */
function optionOf(field: CapturedField, name: string): unknown {
  const options = field.options;
  return typeof options === "object" && options !== null
    ? (options as Record<string, unknown>)[name]
    : undefined;
}

/** The collections a JSON relation field can point at. */
function targetsOf(field: CapturedField): string[] {
  const relationTo = (field as { relationTo?: unknown }).relationTo;
  if (Array.isArray(relationTo)) {
    return relationTo.filter(
      (slug): slug is string => typeof slug === "string"
    );
  }
  const target =
    relationTo ??
    optionOf(field, "target") ??
    (field.type === "upload" ? "media" : undefined);
  return typeof target === "string" && target !== "" ? [target] : [];
}

/** `fields`' JSON relation columns, by field name, with their targets. */
function jsonColumns(
  fields: readonly CapturedField[],
  stores: (field: CapturedField) => boolean
): Map<string, string[]> {
  const columns = new Map<string, string[]>();
  for (const field of fieldsStoredOnRow(fields)) {
    if (typeof field.name !== "string" || !stores(field)) continue;
    const targets = targetsOf(field);
    if (targets.length > 0) columns.set(field.name, targets);
  }
  return columns;
}

/**
 * The JSON relation columns of the entry's own table and of every field
 * group's table, each with its table of rows per language, from the
 * definitions as they are now.
 */
export function jsonRelationColumnsOf(
  collection: { tableName: string; fields: readonly CapturedField[] },
  fieldGroups: readonly {
    tableName: string;
    fields: readonly CapturedField[];
  }[],
  companionSuffix: string
): JsonRelationColumns {
  const all: JsonRelationColumns = new Map();
  const add = (table: string, columns: Map<string, string[]>) => {
    if (columns.size === 0) return;
    all.set(table, columns);
    // The entity's own row keys a field by its name; its rows per language
    // by the companion column the name is stored in (`seeAlso` in
    // `see_also`).
    all.set(
      `${table}${companionSuffix}`,
      new Map(
        [...columns].map(([field, targets]) => [toColumn(field), targets])
      )
    );
  };
  add(
    collection.tableName,
    jsonColumns(collection.fields, field => relationshipStoresJson(field))
  );
  for (const group of fieldGroups) {
    add(
      group.tableName,
      jsonColumns(group.fields, field => componentRelationshipStoresJson(field))
    );
  }
  return all;
}

/** Every collection the JSON relation columns can point at. */
export function jsonTargetSlugsOf(columns: JsonRelationColumns): string[] {
  const slugs = new Set<string>();
  for (const fields of columns.values()) {
    for (const targets of fields.values()) {
      for (const slug of targets) slugs.add(slug);
    }
  }
  return [...slugs];
}

/** One reference a JSON value holds. */
interface HeldReference {
  slug: string;
  id: string;
}

/** An id as text; undefined for anything that is not one. */
function idOf(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return `${value}`;
  if (typeof value === "object" && value !== null && "id" in value) {
    return idOf((value as { id?: unknown }).id);
  }
  return undefined;
}

/**
 * The references a kept JSON value holds: a list of ids for one target
 * collection, or `{ relationTo, value }` references to one of several, one
 * or a list of them.
 */
function referencesHeld(
  value: unknown,
  targets: readonly string[]
): HeldReference[] {
  const parsed: unknown =
    typeof value === "string" && /^\s*[[{]/.test(value)
      ? (JSON.parse(value) as unknown)
      : value;
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.flatMap(item => {
    if (typeof item === "object" && item !== null && "relationTo" in item) {
      const { relationTo, value: target } = item as {
        relationTo?: unknown;
        value?: unknown;
      };
      const id = idOf(target);
      return typeof relationTo === "string" && id !== undefined
        ? [{ slug: relationTo, id }]
        : [];
    }
    const id = idOf(item);
    return id !== undefined && targets.length === 1
      ? [{ slug: targets[0], id }]
      : [];
  });
}

/**
 * How many references the kept rows hold in JSON relation columns to
 * targets gone now: asked of each target's table in bounded statements, a
 * table this process does not hold reading as holding nothing.
 */
export async function danglingJsonReferences(
  tx: TransactionContext,
  stored: Pick<TrashedEntry, "tables">,
  columns: JsonRelationColumns,
  targetTables: ReadonlyMap<string, string | undefined>,
  fold: IdFold
): Promise<number> {
  const held: HeldReference[] = [];
  for (const kept of stored.tables) {
    const fields = columns.get(kept.table);
    if (fields === undefined) continue;
    for (const row of kept.rows) {
      for (const [field, targets] of fields) {
        held.push(...referencesHeld(keptColumn(row, field), targets));
      }
    }
  }
  if (held.length === 0) return 0;
  const bySlug = new Map<string, Set<string>>();
  for (const { slug, id } of held) {
    const ids = bySlug.get(slug) ?? new Set<string>();
    ids.add(id);
    bySlug.set(slug, ids);
  }
  const present = new Map<string, Set<string>>();
  for (const [slug, ids] of bySlug) {
    const table = targetTables.get(slug);
    present.set(
      slug,
      // As the database compares ids: on MySQL a list may hold another
      // spelling of an id the database answers.
      new Set(
        table === undefined
          ? []
          : [...(await idsPresent(tx, table, [...ids]))].map(fold)
      )
    );
  }
  return held.filter(({ slug, id }) => !present.get(slug)?.has(fold(id)))
    .length;
}
