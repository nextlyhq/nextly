/**
 * The companion `_locales` schema builder: the one mapping a localized entity's
 * fields onto its companion table and columns (`buildCompanionSchema`,
 * `localizedFieldRefs`, `markNonTextFields`).
 *
 * It lives apart from the companion I/O (`./companion-io`), which owns the
 * companion's rows once the schema exists — writes, reconciliation, seeding —
 * so a read path that needs only the schema loads none of that machinery, nor
 * what the machinery loads. The I/O re-exports this module, so its importers
 * are unchanged.
 *
 * @module domains/i18n/runtime/companion-schema-build
 */

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { getColumns, isTable } from "drizzle-orm";

import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import {
  classifyFieldKind,
  fieldsStoredOnRow,
  toSnakeCase as toCanonicalSnakeCase,
} from "../../schema/services/field-column-descriptor";
import type { LocalizedFieldRef } from "../companion-join";
import {
  placesComponent,
  shapeBeforeComponents,
  type StructuredField,
  translationColumnOf,
} from "../shared-structure";

import { buildCompanionRuntimeTable } from "./companion-registration";

/** Minimal field shape a companion schema is built from. */
export interface CompanionFieldLike {
  name: string;
  type: string;
  localized?: boolean;
  unique?: boolean;
  /** A container's fields, which decide whether it keeps translations inside. */
  fields?: readonly StructuredField[];
}

/**
 * The companion `_locales` runtime schema for a localized entity — the queryable Drizzle table
 * plus the metadata the read/write helpers need. Identical shape for every entity type.
 */
export interface CompanionSchema {
  /** Queryable Drizzle table object for `<mainTable>_locales`. */
  table: unknown;
  /** Physical companion table name (e.g. `single_settings_locales`). */
  companionTableName: string;
  /** Translatable fields (API name + snake_case companion column). */
  localizedFields: LocalizedFieldRef[];
  /** Whether the companion carries a per-locale `_status` column (entity has Draft/Published). */
  hasStatus: boolean;
  /**
   * Whether the companion carries the per-locale `_updated_at` column.
   *
   * Unconditionally `true`, because unlike `_status` this column is part of every companion's
   * declared shape rather than a consequence of the entity's configuration. It is still a FIELD
   * rather than a literal at each reader, for two reasons: readers then treat it exactly as they
   * treat `hasStatus`, so neither can be passed while the other is forgotten; and if it ever
   * becomes conditional, one definition changes instead of every call site.
   *
   * This is the DECLARED shape, not an introspection — the same contract `hasStatus` reports. A
   * database whose companion physically predates the column is brought into step by
   * `reconcileCompanionColumns`; until it is, a staleness query against that collection fails, and
   * the worklist already reports a collection whose read failed as one this answer did not cover.
   * That is the honest outcome: it never claims a clean backlog for a collection it could not ask.
   */
  hasUpdatedAt: boolean;
}

/**
 * snake_case a field name for its physical companion column (`metaTitle` → `meta_title`). Reuses
 * the canonical descriptor conversion so the companion column name matches exactly what the
 * DDL/runtime-schema path produces — otherwise a field with an uppercase acronym like `URLTitle`
 * would be created as `u_r_l_title` by the DDL but looked up as `urltitle` here, and reads/writes
 * would miss the companion column entirely.
 */
export function toColumn(name: string): string {
  return toCanonicalSnakeCase(name);
}

/**
 * The translatable fields of `fields`, each with its companion column, and
 * marked where it is unique, so a read never fills it from another language
 * (`LocalizedFieldRef.unique`). The one mapping every companion schema is
 * built with.
 *
 * Read from the fields a row holds (`fieldsStoredOnRow`), not the top-level
 * list alone: a field inside a group with no name is stored on the row as the
 * document's own, so it needs its own translation column too. Without one it
 * was kept once on the main row, and a save in a second language overwrote
 * the first language's value.
 */
export function localizedFieldRefs(
  given: readonly CompanionFieldLike[]
): LocalizedFieldRef[] {
  const fields = fieldsStoredOnRow(given);
  const unique = new Set(
    fields.filter(field => field.unique === true).map(field => field.name)
  );
  // Read off the descriptor every column is built from, as the companion's own column spec reads
  // it: a field whose storage is JSON, which some databases hand back as text.
  const json = new Set(
    fields
      .filter(
        field =>
          classifyFieldKind(field as FieldDefinition, "codeFirst") === "json"
      )
      .map(field => field.name)
  );
  // A field translated whole, and a repeater or group keeping translations inside, whose ref
  // carries what it translates there, so a read assembles it and a write splits it.
  return fields.flatMap(field => {
    // The column the field has there: the one answer every judgement of a translated value reads
    // too (`translationColumnOf`).
    const column = translationColumnOf(field);
    if (column === null) return [];
    // Null for a field translated whole: a container marked so keeps no shape. A container
    // placing a component keeps its definition too, for its shape to be read again with the
    // component's fields (`withComponentShapes`).
    const shape = column.keepsInside ? shapeBeforeComponents(field) : null;
    return [
      {
        name: field.name,
        column: toColumn(field.name),
        ...(unique.has(field.name) ? { unique: true } : {}),
        ...(json.has(field.name) ? { json: true } : {}),
        ...(shape ? { sharedStructure: shape } : {}),
        ...(column.keepsInside && placesComponent(field)
          ? { placingComponents: field }
          : {}),
      },
    ];
  });
}

/**
 * `fields` with each one whose companion column does not store text on this
 * dialect marked `nonText`, read off the companion table built for them: a
 * number, a boolean, a date or JSON is never blank text, and comparing such a
 * column with an empty string fails the query on PostgreSQL and is coerced on
 * MySQL, where it can read `0` or `false` as blank.
 */
export function markNonTextFields(
  fields: readonly LocalizedFieldRef[],
  table: unknown
): LocalizedFieldRef[] {
  const nonText = new Set(
    isTable(table)
      ? Object.values(getColumns(table))
          // Drizzle spells a text column's data type `string` alone; a
          // decimal is `string numeric`, and every other type names its own.
          .filter(column => column.dataType !== "string")
          .map(column => column.name)
      : []
  );
  return fields.map(field =>
    nonText.has(field.column) ? { ...field, nonText: true } : field
  );
}

/**
 * Companion schemas already built, by everything that decides one. A Single's and a component's
 * reads ask for their companion on every read, once per dynamic-zone row for a component, and
 * building one makes a Drizzle table. The schema is a function of its inputs alone, so keying it
 * on them needs no invalidation: a changed field list is another key, on any connection and in any
 * transaction. Bounded, oldest first out, since every schema change in a process adds a key.
 */
const builtCompanionSchemas = new Map<string, CompanionSchema | null>();
const BUILT_COMPANION_SCHEMA_LIMIT = 500;

/**
 * Build the companion schema for a localized entity from its physical inputs. Entity-agnostic:
 * the caller supplies the resolved table name (`dc_*` / `single_*` / `comp_*`) and fields, so this
 * works for collections, singles, and components alike. Returns `null` when the entity has no
 * translatable fields (nothing lives in a companion). Built once per set of inputs; each caller
 * gets its own copy of the field list, sharing the Drizzle table, which nothing changes.
 */
export function buildCompanionSchema(args: {
  slug: string;
  tableName: string;
  fields: CompanionFieldLike[];
  dialect: SupportedDialect;
  status?: boolean;
}): CompanionSchema | null {
  const key = JSON.stringify([
    args.slug,
    args.tableName,
    args.dialect,
    args.status === true,
    args.fields,
  ]);
  let built = builtCompanionSchemas.get(key);
  if (built === undefined && !builtCompanionSchemas.has(key)) {
    built = companionSchemaOf(args);
    if (builtCompanionSchemas.size >= BUILT_COMPANION_SCHEMA_LIMIT) {
      const oldest = builtCompanionSchemas.keys().next().value;
      if (oldest !== undefined) builtCompanionSchemas.delete(oldest);
    }
    builtCompanionSchemas.set(key, built);
  }
  return built
    ? {
        ...built,
        localizedFields: built.localizedFields.map(field => ({ ...field })),
      }
    : null;
}

/** The companion schema for `args`, built now. */
function companionSchemaOf(args: {
  slug: string;
  tableName: string;
  fields: CompanionFieldLike[];
  dialect: SupportedDialect;
  status?: boolean;
}): CompanionSchema | null {
  const localizedFields = localizedFieldRefs(args.fields);
  if (localizedFields.length === 0) return null;

  const companion = buildCompanionRuntimeTable({
    slug: args.slug,
    tableName: args.tableName,
    fields: args.fields,
    dialect: args.dialect,
    localized: true,
    status: args.status === true,
  });
  if (!companion) return null;

  return {
    table: companion.table,
    companionTableName: companion.companionTableName,
    localizedFields: markNonTextFields(localizedFields, companion.table),
    hasStatus: args.status === true,
    hasUpdatedAt: true,
  };
}
