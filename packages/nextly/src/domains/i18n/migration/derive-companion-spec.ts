import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import {
  fieldsStoredOnRow,
  type ColumnOrigin,
} from "../../schema/services/field-column-descriptor";
import { resolveCollectionTableName } from "../../schema/utils/resolve-table-name";
import { isFieldLocalized } from "../classify-fields";
import { storesPerLanguage } from "../per-language-storage";
import {
  hasTranslationColumn,
  keepsTranslationsInside,
  type StructuredField,
} from "../shared-structure";

import { fieldToLocalizedColumnSpec } from "./field-to-column-spec";
import type { I18nTransitionKind } from "./transition-state";
import type { CompanionMigrationSpec, LocalizedColumnSpec } from "./types";

interface FieldLike {
  name: string;
  type: string;
  localized?: boolean;
  /** The fields inside a repeater or group, which decide whether it keeps translations inside. */
  fields?: readonly StructuredField[];
}

interface DeriveArgs {
  slug: string;
  /**
   * Which kind of entity `slug` names, recorded with the archive rows its migrations write. Needed
   * only where the spec's statements archive; see `CompanionMigrationSpec.kind`.
   */
  kind?: I18nTransitionKind;
  dbName?: string;
  fields: FieldLike[];
  dialect: SupportedDialect;
  defaultLocale: string;
  collectionLocalized: boolean;
  /** Whether the collection has Draft/Published (i18n M6) → companion gets a per-locale `_status`. */
  status?: boolean;
  /**
   * Which builder made the main table. A companion column mirrors the main table's, so it is
   * described as whatever built that one; deciding it locally left a translatable field bounded on
   * the companion while the same declaration was unbounded on the main table.
   */
  builtBy: ColumnOrigin;
}

/** Parent-id DDL type must match the main table's `id` column. */
function parentIdType(dialect: SupportedDialect): string {
  return dialect === "mysql" ? "VARCHAR(36)" : "TEXT";
}

/**
 * Build an M1 `CompanionMigrationSpec` for a collection, or `null` when the collection is
 * not localized / has no localized fields. Bridges M2 classification (`isFieldLocalized`)
 * and the storage descriptor into the shape M1's migration generator consumes.
 */
export function deriveCompanionSpec(
  args: DeriveArgs
): CompanionMigrationSpec | null {
  if (!args.collectionLocalized) return null;

  const columns: LocalizedColumnSpec[] = [];
  // The fields a row holds, a group with no name's among them: they are stored on the row as the
  // entity's own, so each translated one needs its column here, as `hasTranslationsTable` reads.
  for (const f of fieldsStoredOnRow(args.fields)) {
    if (!isFieldLocalized(f, true)) continue;
    const col = fieldToLocalizedColumnSpec(f, args.dialect, args.builtBy);
    if (col) columns.push(col);
  }
  if (columns.length === 0) return null;
  return { ...companionSpecShell(args), columns };
}

/**
 * The companion TABLE an entity's translations need: the translated fields' columns
 * (`deriveCompanionSpec`), and beside them an overlay column for each repeater or group that keeps
 * translations inside (`keepsTranslationsInside`), whose structure stays on the main table. `null`
 * where the entity needs neither.
 *
 * Kept apart from `deriveCompanionSpec` on purpose: that spec's columns are the fields whose
 * values live on the companion INSTEAD of the main table, which is what seeding, restoring and
 * dropping columns copy and move. An overlay column is never one of them; its container's main
 * column stays where it is, so the paths that build the physical or runtime table read this one,
 * and nothing that moves values between the tables ever sees an overlay.
 */
export function deriveCompanionTableSpec(
  args: DeriveArgs
): CompanionMigrationSpec | null {
  const spec = deriveCompanionSpec(args);
  if (!args.collectionLocalized) return spec;
  const overlays = fieldsStoredOnRow(args.fields)
    .filter(field => keepsTranslationsInside(field, true))
    .flatMap(field => {
      const column = fieldToLocalizedColumnSpec(
        field,
        args.dialect,
        args.builtBy
      );
      return column ? [column] : [];
    });
  if (overlays.length === 0) return spec;
  const base = spec ?? companionSpecShell(args);
  return { ...base, columns: [...base.columns, ...overlays] };
}

/**
 * Whether an entity has a translations table at all: one whose translatable values live per
 * language (`storesPerLanguage`) and that has a field with a column on that table
 * (`hasTranslationColumn`): one kept per language, or a repeater or group keeping translations
 * inside, the two things `deriveCompanionTableSpec` builds that table from.
 * An entity with neither never has one while its fields stay as they are, so a reader can answer
 * "no translations table" from its definition without asking the database, where a table that is
 * not there is asked about again on every read.
 */
export function hasTranslationsTable(entity: {
  localized?: unknown;
  fields?: readonly unknown[] | null;
}): boolean {
  if (!storesPerLanguage(entity)) return false;
  // The fields stored on the row, those of a group with no name among them: such a group only
  // lays its fields out, and a translatable one inside it is kept per language like any other.
  // A field with a column on the translation table is the storage paths' own question
  // (`hasTranslationColumn`), asked here rather than answered a second time.
  return fieldsStoredOnRow(entity.fields ?? []).some(field =>
    hasTranslationColumn(field as StructuredField & { name: string }, true)
  );
}

/** The table a main table's translated values are kept in. */
export function companionTableOf(mainTable: string): string {
  return `${mainTable}_locales`;
}

/**
 * The companion an entity's translation uses, named as `deriveCompanionSpec` names it, with no
 * columns: for a change that must still address the companion once no field of the entity is
 * translated, such as dropping the per-language unique index of the last field to leave.
 */
export function companionSpecShell(args: DeriveArgs): CompanionMigrationSpec {
  // Use the caller-supplied physical table name verbatim (all callers pass the resolved
  // `tableName`, e.g. `dc_authors`, `single_site_settings`, `comp_seo`). Only fall back to
  // the `dc_` collection convention when no dbName is given. Do NOT route through
  // resolveCollectionTableName here — it force-prepends `dc_`, which would double-prefix a
  // single/component companion (e.g. `dc_single_site_settings_locales`).
  const mainTable =
    args.dbName ?? resolveCollectionTableName(args.slug, args.dbName);
  return {
    dialect: args.dialect,
    collection: args.slug,
    ...(args.kind !== undefined ? { kind: args.kind } : {}),
    mainTable,
    companionTable: companionTableOf(mainTable),
    defaultLocale: args.defaultLocale,
    parentIdType: parentIdType(args.dialect),
    columns: [],
    status: args.status === true,
  };
}
