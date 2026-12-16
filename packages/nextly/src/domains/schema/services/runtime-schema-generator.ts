/**
 * Runtime Schema Generator
 *
 * Generates Drizzle ORM table schemas at runtime from field definitions.
 * This is used for UI-created collections that don't have pre-compiled TypeScript schemas.
 *
 * Phase 5 (2026-05-01): per-field type mapping is delegated to
 * `field-column-descriptor.ts` so that this generator and the diff
 * engine's `build-from-fields.ts` stay in lockstep. Adding a new field
 * type means updating the descriptor module; this file just translates
 * the descriptor's `kind` to the right Drizzle column builder.
 *
 * @module services/schema/runtime-schema-generator
 */

import { getColumns, sql } from "drizzle-orm";
import type {
  check as sqliteCheck,
  foreignKey as sqliteForeignKey,
  SQLiteColumn,
  unique as sqliteUnique,
} from "drizzle-orm/sqlite-core";

import {
  loadedCore,
  loadedSqliteTimestamp,
} from "../../../database/dialect-tables";
import { NextlyError } from "../../../errors/nextly-error";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { resolveLocalizedFieldNames } from "../../i18n/classify-fields";
import type { LocalizedColumnSpec } from "../../i18n/migration/types";
import { getActiveExtensionSchema } from "../extension/active-schema";
import {
  toColumnDescriptor,
  withDeclaredModifiers,
} from "../extension/column-descriptor";
import type { ColumnOverride } from "../extension/draft";
import { enumChecks } from "../extension/enum-check";
import type { ExtensionColumn } from "../extension/types";
import type { ForeignKeySpec } from "../pipeline/diff/types";

import {
  asDraftRowColumnField,
  getSystemColumnDescriptors,
  type ColumnDescriptor,
  type ColumnKind,
  type ColumnOrigin,
  type SupportedDialect as DescriptorDialect,
  DEFAULT_DECIMAL_PRECISION,
  DEFAULT_DECIMAL_SCALE,
  ENUM_STORAGE_LENGTH,
  fieldsStoredOnRow,
  getColumnDescriptor,
  getSingleRowColumnDescriptor,
  migrateStepColumnDescriptors,
  renderDialectType,
  systemColumnsForFields,
} from "./field-column-descriptor";
import { authorSlugCollation } from "./slug-collation";

export type SupportedDialect = DescriptorDialect;

// Each dialect's builders, from its loaded core. Asked at each use rather than
// when this module loads, since the dialect is loaded with its adapter.
const pg = () => loadedCore("postgresql");
const mysql = () => loadedCore("mysql");
const lite = () => loadedCore("sqlite");

// Return type for generateRuntimeSchema - provides the Drizzle table object
// and a schemaRecord keyed by table name for pushSchema() consumption.
export interface RuntimeSchemaResult {
  table: unknown; // PgTable | MySqlTable | SqliteTable
  schemaRecord: Record<string, unknown>; // { [tableName]: table } for pushSchema()
}

/**
 * Toggles that affect which system columns are injected into the runtime
 * Drizzle table — must stay in lockstep with `buildDesiredTableFromFields`'s
 * options so the runtime schema matches the diff descriptor's view.
 */
export interface RuntimeSchemaOptions {
  /**
   * Which builder made this table, for the callers whose output becomes DDL.
   *
   * 🔴 Optional here, and required by `getColumnDescriptor`, because this function has two
   * consumers that observe its columns very differently:
   *
   * - `buildDrizzleSchema` in the push pipeline hands the result to drizzle-kit, which renders it
   *   as `CREATE` / `ALTER`. There the declared width IS the column, so that caller states it.
   * - every other caller registers the result with `SchemaRegistry.registerDynamicSchema`, whose
   *   own comment says it exists to "look up a table object by SQL table name (for queries)". A
   *   query binds a string either way — Drizzle does not enforce a varchar length on read or write,
   *   the database does — so the width is not observed on that path.
   *
   * The default is therefore the reading that changes nothing for a query, and the one path where
   * it does change something passes it. Requiring it everywhere would have put a judgement call at
   * roughly fifty sites that cannot observe the answer, which is how a value nobody can verify ends
   * up pasted in until it compiles.
   */
  builtBy?: ColumnOrigin;
  /** When true, inject a `status` column ('draft' | 'published', default 'draft'). */
  status?: boolean;
  /**
   * When true, this collection is localized: translatable fields live in the companion
   * `_locales` table and are omitted from the main runtime table (kept in lockstep with
   * `buildDesiredTableFromFields`'s `localized` option).
   */
  localized?: boolean;
  /**
   * True for a Single's table — suppresses the collection-only `created_by`
   * owner column. Set internally by generateRuntimeSchema from the table name.
   */
  isSingle?: boolean;
  /**
   * Columns a schema hook contributed to THIS table.
   *
   * Defaulted from the active extension schema rather than required, because
   * this generator is called from roughly twenty-five places and a
   * contributed column missing from any one of them is worse than missing
   * everywhere: the table would then be built without a column the desired
   * spec has, and the next push would propose it as an add on a column that is
   * already there.
   *
   * An explicit value still wins, so a test can build a table without
   * reaching process state.
   */
  extensionColumns?: readonly ExtensionColumn[];
  /**
   * The app's overrides of this table's field columns' storage. Defaulted
   * from the active extension schema, as the contributed columns are: the
   * runtime table is what drizzle-kit pushes and what a SQLite rebuild
   * recreates, so a column built here with the field's own storage would be
   * changed back by either.
   */
  columnOverrides?: readonly ColumnOverride[];
  /**
   * The foreign keys THIS table's desired spec carries, declared on a SQLite
   * table only.
   *
   * SQLite holds a key nowhere but `CREATE TABLE`, and drizzle-kit rebuilds a
   * table from this definition when a change needs it, reading the whole
   * database as it does. A key the spec carries and this definition lacks is
   * then dropped by any rebuild, or seen as one to drop, which the push
   * refuses. PostgreSQL and MySQL add their keys with statements of their own,
   * so the option is not read there.
   */
  foreignKeys?: readonly ForeignKeySpec[];
  /**
   * The column, by SQL name, of each single-column UNIQUE constraint THIS
   * table's live SQLite table holds, declared on a SQLite table only, as
   * `foreignKeys` is (see `sqliteUniquesOf`). Read from the live table rather
   * than the desired schema, which does not describe these constraints.
   */
  uniqueColumns?: readonly string[];
}

/**
 * Generate a Drizzle table schema at runtime from field definitions.
 *
 * @param tableName - The database table name (should include dc_ prefix)
 * @param fields - Array of field definitions from the collection
 * @param dialect - Database dialect (postgresql, mysql, sqlite)
 * @param options - Optional system-column toggles (status etc.)
 * @returns RuntimeSchemaResult with table object and schemaRecord for pushSchema()
 */
export function generateRuntimeSchema(
  tableName: string,
  fields: FieldDefinition[],
  dialect: SupportedDialect,
  options: RuntimeSchemaOptions = {}
): RuntimeSchemaResult {
  // Single tables use the `single_` prefix (collections are `dc_`); a Single
  // gets no owner column. Derive it here so every dialect path sees it.
  const resolvedOptions: RuntimeSchemaOptions = {
    ...options,
    isSingle: options.isSingle ?? tableName.startsWith("single_"),
    extensionColumns:
      options.extensionColumns ?? contributedColumnsFor(tableName, dialect),
    columnOverrides:
      options.columnOverrides ?? overriddenColumnsFor(tableName, dialect),
  };
  let table: unknown;
  switch (dialect) {
    case "postgresql":
      table = generatePostgresSchema(tableName, fields, resolvedOptions);
      break;
    case "mysql":
      table = generateMySQLSchema(tableName, fields, resolvedOptions);
      break;
    case "sqlite":
      table = generateSQLiteSchema(tableName, fields, resolvedOptions);
      break;
    default:
      throw new Error(`Unsupported dialect: ${String(dialect)}`);
  }
  return {
    table,
    schemaRecord: { [tableName]: table },
  };
}

/** Options for the companion `_locales` runtime table. */
export interface RuntimeCompanionOptions {
  /** When true, inject a per-locale `_status` column ('draft' | 'published'). */
  status?: boolean;
}

/**
 * Generate the queryable Drizzle table for a localized companion (`dc_<slug>_locales`).
 *
 * Columns: `_parent` (FK-shaped, type matching main.id), `_locale` varchar(20), an optional
 * per-locale `_status`, and one nullable column per localized field. Index-only / no FK in the
 * runtime object (mirrors the component child-table precedent — the composite PK + FK live only
 * in M1's raw migration DDL). The companion is registered for queries by M3b; the schema
 * pipeline never diffs it (migration-owned, Option B).
 */
export function generateCompanionRuntimeSchema(
  companionTableName: string,
  columns: LocalizedColumnSpec[],
  dialect: SupportedDialect,
  options: RuntimeCompanionOptions = {}
): RuntimeSchemaResult {
  const record = buildCompanionColumnRecord(columns, dialect, options);
  let table: unknown;
  switch (dialect) {
    case "postgresql":
      table = pg().pgTable(companionTableName, record);
      break;
    case "mysql":
      table = mysql().mysqlTable(companionTableName, record);
      break;
    case "sqlite":
      table = lite().sqliteTable(companionTableName, record);
      break;
    default:
      throw new Error(`Unsupported dialect: ${String(dialect)}`);
  }
  return { table, schemaRecord: { [companionTableName]: table } };
}

function buildCompanionColumnRecord(
  columns: LocalizedColumnSpec[],
  dialect: SupportedDialect,
  options: RuntimeCompanionOptions
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
): Record<string, any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  const out: Record<string, any> = {};

  // _parent — type matches the main table's `id` (pg/sqlite text, mysql varchar(36)).
  out._parent =
    dialect === "postgresql"
      ? pg().text("_parent").notNull()
      : dialect === "mysql"
        ? mysql().varchar("_parent", { length: 36 }).notNull()
        : lite().text("_parent").notNull();

  // _locale — varchar(20) (text on sqlite).
  out._locale =
    dialect === "postgresql"
      ? pg().varchar("_locale", { length: 20 }).notNull()
      : dialect === "mysql"
        ? mysql().varchar("_locale", { length: 20 }).notNull()
        : lite().text("_locale").notNull();

  if (options.status === true) {
    out._status =
      dialect === "postgresql"
        ? pg().varchar("_status", { length: 20 }).notNull().default("draft")
        : dialect === "mysql"
          ? mysql()
              .varchar("_status", { length: 20 })
              .notNull()
              .default("draft")
          : lite().text("_status").notNull().default("draft");
  }

  // 🔴 `_updated_at` is deliberately NOT declared here, and the reason is an upgrade
  // path rather than a preference.
  //
  // This runtime table is registered for EVERY localized entity, including collections created in
  // the Schema Builder and stored in the registry. `reconcileCompanionColumns` — the only thing
  // that adds the column to a companion that predates it — runs solely over entities declared in
  // `nextly.config`, so a registry-owned companion has no path that adds it. Declaring the column
  // here anyway would make `populateCompanionFields`'s bare `select()` name a column those tables
  // do not have, and EVERY localized read on them would fail after an upgrade.
  //
  // The stamps are read separately instead, by a helper that projects them explicitly and treats
  // a missing column as UNKNOWN — see `readCompanionStamps` in `../../i18n/companion-join`. The
  // worklist's SQL filter is unaffected either way: it names the column in raw SQL and is guarded
  // by `hasUpdatedAt`.

  // The version counter and last changer are not declared here either, for the same kind of
  // reason: this builder serves a field group's translation table too, which is no document and
  // never gets them, and a bare `select()` naming them would fail there. A collection's or
  // Single's translation row has them, and they are read and written by statements that name
  // them (`domains/versions/document-revision`).

  // Localized field columns — always nullable (localized-required is app-layer, M2).
  for (const col of columns) {
    const desc: ColumnDescriptor = {
      name: col.name,
      dialectType: "",
      length: col.length,
      nullable: true,
      kind: col.kind,
    };
    out[col.name] = buildUserDrizzleColumn(desc, dialect);
  }

  return out;
}

/**
 * The columns schema hooks contributed to `tableName`, from the active
 * extension schema.
 *
 * One lookup for every runtime-table builder, so an entity table and a
 * field-group table cannot disagree about whether a contribution exists.
 */
export function contributedColumnsFor(
  tableName: string,
  dialect: SupportedDialect
): readonly ExtensionColumn[] {
  return getActiveExtensionSchema(dialect)?.entityColumns.get(tableName) ?? [];
}

/**
 * The app's overrides of `tableName`'s field columns, from the active
 * extension schema: the one lookup every runtime-table builder makes, as
 * `contributedColumnsFor` is for contributed columns.
 */
export function overriddenColumnsFor(
  tableName: string,
  dialect: SupportedDialect
): readonly ColumnOverride[] {
  return (
    getActiveExtensionSchema(dialect)?.columnOverrides.get(tableName) ?? []
  );
}

/**
 * A field column's descriptor with the storage an override gives it: the
 * kind and size change, and its name and nullability stay the field's. The
 * rendered type is asked of `renderDialectType`, so the runtime column and
 * the desired spec (`withEntityContributions`) render one override alike.
 */
export function withColumnOverride(
  desc: ColumnDescriptor,
  overrides: readonly ColumnOverride[],
  dialect: SupportedDialect
): ColumnDescriptor {
  const override = overrides.find(o => o.column === desc.name);
  if (override === undefined) return desc;
  return {
    name: desc.name,
    nullable: desc.nullable,
    kind: override.kind,
    dialectType: renderDialectType(override.kind, dialect, override),
    ...(override.length !== undefined ? { length: override.length } : {}),
    ...(override.precision !== undefined
      ? { precision: override.precision }
      : {}),
    ...(override.scale !== undefined ? { scale: override.scale } : {}),
  };
}

/**
 * Add contributed columns to a runtime table's column record, in place.
 *
 * Keyed by their SQL name exactly as `toDrizzleTable` keys an extension
 * table's own — so one column has one key wherever it is read from, and
 * `ctx.db` sees the same handle on both.
 *
 * They must be in every runtime table and not only in the desired spec: the
 * runtime tables are what drizzle-kit is handed, so a table built without them
 * is created without them and the next push proposes DROPPING a column the
 * desired spec still asks for. Present but unhidden, they reach every entry
 * response — which is why `hidden` exists and why the response boundary strips
 * them.
 *
 * A name the record already holds is left alone: a contribution never
 * displaces a system or field column.
 */
export function addContributedDrizzleColumns(
  // Drizzle's column builders are dialect-specific unions; the record is
  // handed straight to pgTable / mysqlTable / sqliteTable.
  columns: Record<string, unknown>,
  contributed: readonly ExtensionColumn[],
  dialect: SupportedDialect
): void {
  for (const column of contributed) {
    if (column.name in columns) continue;
    // With the declared default, through the one helper an extension table's
    // own columns use. The desired spec keeps the default (`toColumnSpec`),
    // so a builder without it described a different column: on the
    // drizzle-kit route a NOT NULL contribution was added with no default —
    // refused on a table that already has rows — or had its default removed,
    // and an entry write omitting the hidden column then failed NOT NULL.
    columns[column.name] = withDeclaredModifiers(
      buildUserDrizzleColumn(toColumnDescriptor(column, dialect), dialect),
      column,
      dialect
    );
  }
}

/**
 * The enum checks of the columns contributed to a SQLite runtime table.
 *
 * SQLite accepts a check nowhere but `CREATE TABLE`, and a change to one is
 * applied by rebuilding the table from its runtime definition — so a check
 * the desired spec carries and this definition lacks is never created, and a
 * rebuild for any other reason would remove it. From `enumChecks`, the one
 * source of the names and SQL the diff compares; PostgreSQL and MySQL add
 * them with statements of their own instead, as they do for extension tables.
 */
export function contributedSqliteChecks(
  tableName: string,
  contributed: readonly ExtensionColumn[]
): ReturnType<typeof sqliteCheck>[] {
  return enumChecks(tableName, contributed, "sqlite").map(spec =>
    lite().check(spec.name, sql.raw(spec.sql))
  );
}

function generatePostgresSchema(
  tableName: string,
  fields: FieldDefinition[],
  options: RuntimeSchemaOptions
): unknown {
  const columns = buildDrizzleColumnRecord(fields, "postgresql", options);
  return pg().pgTable(tableName, columns);
}

function generateMySQLSchema(
  tableName: string,
  fields: FieldDefinition[],
  options: RuntimeSchemaOptions
): unknown {
  const columns = buildDrizzleColumnRecord(fields, "mysql", options);
  return mysql().mysqlTable(tableName, columns);
}

function generateSQLiteSchema(
  tableName: string,
  fields: FieldDefinition[],
  options: RuntimeSchemaOptions
): unknown {
  const columns = buildDrizzleColumnRecord(fields, "sqlite", options);
  const checks = contributedSqliteChecks(
    tableName,
    options.extensionColumns ?? []
  );
  const foreignKeys = options.foreignKeys ?? [];
  const uniqueColumns = options.uniqueColumns ?? [];
  // The local side is read from the BUILT columns Drizzle hands this
  // callback: a builder has no name until its table is built.
  return lite().sqliteTable(tableName, columns, built => [
    ...checks,
    ...foreignKeys.map(fk => sqliteForeignKeyOf(fk, built)),
    ...sqliteUniquesOf(uniqueColumns, built),
  ]);
}

/**
 * The built columns of a runtime table by the SQL name each was built with,
 * lower-cased as SQLite compares names.
 *
 * The built record is keyed by each field's NAME (`leadAuthor`) while a
 * constraint names the column (`lead_author`), so a constraint's column is
 * found here and never by indexing the record.
 */
function builtColumnsBySqlName(
  built: Record<string, unknown>
): Map<string, SQLiteColumn> {
  return new Map(
    Object.values(built).map(column => [
      (column as SQLiteColumn).name.toLowerCase(),
      column as SQLiteColumn,
    ])
  );
}

/**
 * The single-column UNIQUE constraints of a SQLite runtime table: the ones its
 * live table holds.
 *
 * A Schema Builder table gets one inline from its own DDL, on a one-to-one
 * relationship's column, and nothing in the desired schema describes it:
 * introspection skips the `sqlite_autoindex_*` index that backs it. Left out
 * of this definition, drizzle-kit rebuilds the table only to drop it, and a
 * rebuild for any other reason loses it, after which the column takes
 * duplicates. Declared unnamed, as drizzle-kit reads an inline UNIQUE back,
 * so it plans nothing for one that is there. A constraint on a column this
 * definition no longer has goes with the column.
 */
function sqliteUniquesOf(
  columns: readonly string[],
  built: Record<string, unknown>
): ReturnType<ReturnType<typeof sqliteUnique>["on"]>[] {
  const bySqlName = builtColumnsBySqlName(built);
  return columns.flatMap(name => {
    const column = bySqlName.get(name.toLowerCase());
    return column === undefined ? [] : [lite().unique().on(column)];
  });
}

/**
 * One foreign key of a SQLite runtime table, as drizzle-kit renders it.
 *
 * The referenced table is described by name and key columns only: that is all
 * a rendered `REFERENCES` clause carries, and the table it names need not be
 * part of the schema handed over.
 */
function sqliteForeignKeyOf(
  fk: ForeignKeySpec,
  built: Record<string, unknown>
): ReturnType<typeof sqliteForeignKey> {
  const referenced = lite().sqliteTable(
    fk.referencesTable,
    Object.fromEntries(
      fk.referencesColumns.map(name => [name, lite().text(name)])
    )
  ) as unknown as Record<string, unknown>;
  // A key whose column is not on the table is refused rather than handed over
  // as undefined, which drizzle-kit would render as a key over nothing.
  const bySqlName = builtColumnsBySqlName(built);
  const columns = fk.columns.map(name => bySqlName.get(name.toLowerCase()));
  if (columns.includes(undefined)) {
    throw NextlyError.internal({
      logContext: {
        reason: "sqlite-runtime-foreign-key-column-missing",
        key: fk.name,
        columns: fk.columns,
      },
    });
  }
  return lite()
    .foreignKey({
      name: fk.name,
      columns,
      foreignColumns: fk.referencesColumns.map(name => referenced[name]),
    } as never)
    .onDelete(fk.onDelete)
    .onUpdate(fk.onUpdate);
}

/**
 * Builds the dialect-keyed column record consumed by Drizzle's
 * pgTable / mysqlTable / sqliteTable. Both system columns and
 * user-field columns flow through `field-column-descriptor.ts`
 * so this generator and `build-from-fields.ts` stay in lockstep.
 */
function buildDrizzleColumnRecord(
  fields: FieldDefinition[],
  dialect: SupportedDialect,
  options: RuntimeSchemaOptions
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle requires dialect-specific column builder unions
): Record<string, any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  const out: Record<string, any> = {};

  // Localized fields live in the companion `_locales` table; omit them from the main table.
  // Read off the fields a row holds (`fieldsStoredOnRow`), as the row's columns below are: a
  // field inside a group with no name is on the row too, so a translated one is companion-owned
  // as well — naming it here would put a column on this table that the migration moved to the
  // companion, and every read of the table would fail on it.
  const localizedNames = options.localized
    ? new Set(resolveLocalizedFieldNames(fieldsStoredOnRow(fields), true))
    : new Set<string>();

  // System columns first (id, created_at, updated_at; conditionally title,
  // slug, and status). Source-of-truth descriptor list lives in
  // field-column-descriptor.ts and stays in lockstep with the diff input.
  for (const sys of systemColumnsForFields(fields, dialect, {
    builtBy: options.builtBy ?? "codeFirst",
    hasStatus: options.status === true,
    // Single tables get no owner column (a Single is one global row). Set by
    // generateRuntimeSchema from the `single_` table prefix so the runtime
    // schema stays in lockstep with the physical table (never selects
    // created_by for a Single).
    isSingle: options.isSingle === true,
  })) {
    out[sys.name] = buildSystemDrizzleColumn(sys, dialect);
  }

  // User-defined fields. Layout-only field types and unmapped types
  // come back as `null` from getColumnDescriptor and are skipped. Those inside
  // a group with no name are columns of this row, read through the walk every
  // builder of the row's columns shares (`fieldsStoredOnRow`); the group
  // itself has no name to give a column. A Single's reference columns accept
  // NULL (`getSingleRowColumnDescriptor`).
  const describeUserColumn =
    options.isSingle === true
      ? getSingleRowColumnDescriptor
      : getColumnDescriptor;
  // A collection with Draft/Published keeps its required fields' columns nullable, as the desired
  // table the diff compares with does (`asDraftRowColumnField`).
  const keepsDrafts = options.status === true && options.isSingle !== true;
  for (const field of fieldsStoredOnRow(fields)) {
    if (localizedNames.has(field.name)) continue; // companion-owned
    const desc = describeUserColumn(
      asDraftRowColumnField(field, keepsDrafts),
      dialect,
      options.builtBy ?? "codeFirst"
    );
    if (!desc) continue;
    // An author's own slug compares by the collation the desired table states for it, so
    // drizzle-kit, building from this table, never restates it otherwise.
    out[field.name] = buildUserDrizzleColumn(
      withColumnOverride(desc, options.columnOverrides ?? [], dialect),
      dialect,
      authorSlugCollation(desc, dialect)
    );
  }

  addContributedDrizzleColumns(out, options.extensionColumns ?? [], dialect);

  return out;
}

/**
 * Applies the modifiers every column family shares.
 *
 * Structurally typed rather than tied to one Drizzle builder, because the three families return
 * three unrelated builder types that all carry these two methods. A primary key is already NOT NULL
 * on every dialect, so it is not also marked.
 */
function finishColumn<T extends { notNull(): unknown; primaryKey(): unknown }>(
  column: T,
  spec: { nullable: boolean; primaryKey: boolean }
): unknown {
  if (spec.primaryKey) return column.primaryKey();
  return spec.nullable ? column : column.notNull();
}

/**
 * Translates a system-column descriptor into the Drizzle column builder for the given dialect.
 *
 * Dispatches on the declared column FAMILY, never on the column name. Name dispatch carried a
 * fall-through that made anything unrecognised a non-null text column, so a newly declared
 * timestamp was created in the database as a timestamp and read back through a text column —
 * precisely the drift between the physical table and the runtime schema that the declarations
 * exist to prevent.
 *
 * The timestamps stay nullable, but a row reaching the database without them does not: the
 * default supplies a value for any insert that omits the column, which is what an insert
 * bypassing the write path does. Nullable and defaulted are independent choices, and only
 * the default can be added to a table a user already has without rewriting its rows. A column
 * declared with no default keeps none — a first-publication marker must read NULL until it is
 * earned, and a default would date a publication that never happened.
 */
function buildSystemDrizzleColumn(
  sys: ReturnType<typeof getSystemColumnDescriptors>[number],
  dialect: SupportedDialect
): unknown {
  const literal =
    sys.defaultValue?.kind === "literal" ? sys.defaultValue.value : undefined;
  const clockDefault = sys.defaultValue?.kind === "now";
  const numeric =
    sys.defaultValue?.kind === "number" ? sys.defaultValue.value : undefined;

  if (dialect === "postgresql") {
    if (sys.kind === "integer") {
      const col = pg().integer(sys.name);
      return finishColumn(
        numeric === undefined ? col : col.default(numeric),
        sys
      );
    }
    if (sys.kind === "timestamp") {
      const col = pg().timestamp(sys.name);
      return finishColumn(clockDefault ? col.defaultNow() : col, sys);
    }
    if (sys.kind === "varchar") {
      const col = pg().varchar(sys.name, { length: sys.length ?? 255 });
      return finishColumn(
        literal === undefined ? col : col.default(literal),
        sys
      );
    }
    const col = pg().text(sys.name);
    return finishColumn(
      literal === undefined ? col : col.default(literal),
      sys
    );
  }

  if (dialect === "mysql") {
    if (sys.kind === "integer") {
      const col = mysql().int(sys.name);
      return finishColumn(
        numeric === undefined ? col : col.default(numeric),
        sys
      );
    }
    if (sys.kind === "timestamp") {
      const col = mysql().timestamp(sys.name);
      return finishColumn(clockDefault ? col.defaultNow() : col, sys);
    }
    if (sys.kind === "varchar") {
      // The collation the column must compare by (the slug's exact one) is declared, or
      // drizzle-kit, building from this table, restates the column under the table's default.
      const typed = mysql().varchar(sys.name, { length: sys.length ?? 255 });
      const col =
        sys.collation === undefined
          ? typed
          : (typed.collate(sys.collation) as typeof typed);
      return finishColumn(
        literal === undefined ? col : col.default(literal),
        sys
      );
    }
    const col = mysql().text(sys.name);
    return finishColumn(
      literal === undefined ? col : col.default(literal),
      sys
    );
  }

  if (sys.kind === "integer") {
    const col = lite().integer(sys.name);
    return finishColumn(
      numeric === undefined ? col : col.default(numeric),
      sys
    );
  }
  // SQLite stores a timestamp as an epoch integer and has no distinct varchar.
  if (sys.kind === "timestamp") {
    const col = lite().integer(sys.name, { mode: "timestamp" });
    return finishColumn(
      clockDefault ? col.default(sql`(strftime('%s', 'now'))`) : col,
      sys
    );
  }
  const col = lite().text(sys.name);
  return finishColumn(literal === undefined ? col : col.default(literal), sys);
}

/** One-column tables, by dialect and column, whose column encodes a value. */
const encoderTables = new Map<string, Record<string, unknown>>();

/**
 * A value as the driver receives it for system column `name` on `dialect`:
 * what the runtime table's own column turns it into on a write.
 *
 * For a statement that names a system column its table's runtime model does
 * not declare — a translation table's `_changed_at` — so the value is stored
 * exactly as the declared column on a main table stores it, rather than as
 * the driver would bind a bare `Date`, which on PostgreSQL and MySQL depends
 * on the server's time zone. Built from the same descriptor and builder as
 * the column itself, so the two cannot encode differently.
 */
export function systemColumnDriverValue(
  dialect: SupportedDialect,
  name: string,
  value: unknown
): unknown {
  return systemEncoderColumn(dialect, name).mapToDriverValue(value);
}

/**
 * A value of system column `name` on `dialect` as the runtime table's own column reads it back
 * from what the driver returned: the inverse of {@link systemColumnDriverValue}, from the same
 * column, for a statement that selects the column itself rather than through that table.
 */
export function systemColumnFromDriverValue(
  dialect: SupportedDialect,
  name: string,
  driverValue: unknown
): unknown {
  return systemEncoderColumn(dialect, name).mapFromDriverValue(driverValue);
}

/** The column system column `name` is on `dialect`, built from its descriptor, kept per process. */
function systemEncoderColumn(
  dialect: SupportedDialect,
  name: string
): {
  mapToDriverValue(value: unknown): unknown;
  mapFromDriverValue(value: unknown): unknown;
} {
  const key = `${dialect}\u0000${name}`;
  let table = encoderTables.get(key);
  if (table === undefined) {
    const descriptor = getSystemColumnDescriptors(dialect, {
      hasTitleField: true,
      hasSlugField: true,
      hasStatus: true,
      isSingle: false,
    }).find(column => column.name === name);
    if (descriptor === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "unknown-system-column", name },
      });
    }
    const record = { column: buildSystemDrizzleColumn(descriptor, dialect) };
    table = (
      dialect === "postgresql"
        ? pg().pgTable("__nextly_encode", record as never)
        : dialect === "mysql"
          ? mysql().mysqlTable("__nextly_encode", record as never)
          : lite().sqliteTable("__nextly_encode", record as never)
    ) as Record<string, unknown>;
    encoderTables.set(key, table);
  }
  const columns = getColumns(table as never) as Record<
    string,
    {
      mapToDriverValue(value: unknown): unknown;
      mapFromDriverValue(value: unknown): unknown;
    }
  >;
  return columns.column;
}

/**
 * `value` as a translation table's column of `kind` stores it (`generateCompanionRuntimeSchema`),
 * for a statement that binds a field's value itself rather than through that table: a `Date`
 * bound bare on PostgreSQL is the Node process's local wall clock, while the column, as the main
 * table's, holds the UTC one. Built from the same descriptor and builder as that column, so the
 * two cannot encode differently.
 */
export function fieldColumnDriverValue(
  dialect: SupportedDialect,
  kind: ColumnDescriptor["kind"],
  value: unknown
): unknown {
  const key = `${dialect}\u0000field:${kind}`;
  let table = encoderTables.get(key);
  if (table === undefined) {
    const record = {
      column: buildUserDrizzleColumn(
        { name: "column", dialectType: "", nullable: true, kind },
        dialect
      ),
    };
    table = (
      dialect === "postgresql"
        ? pg().pgTable("__nextly_encode", record as never)
        : dialect === "mysql"
          ? mysql().mysqlTable("__nextly_encode", record as never)
          : lite().sqliteTable("__nextly_encode", record as never)
    ) as Record<string, unknown>;
    encoderTables.set(key, table);
  }
  const columns = getColumns(table as never) as Record<
    string,
    { mapToDriverValue(value: unknown): unknown }
  >;
  return columns.column.mapToDriverValue(value);
}

const languageRevisionTables = new Map<string, Record<string, unknown>>();

/**
 * The Drizzle model a statement naming a translation table's per-document
 * columns goes through: its keys, and its counter, changer and change time,
 * each built from the same descriptor and builder as on a main table.
 *
 * A translation table's own runtime model does not declare those columns
 * (the same model serves field-group translation tables, which never carry
 * them), so a read or write naming them goes through this model instead,
 * which Drizzle quotes and binds as it does every other query.
 */
export function languageRevisionTable(
  dialect: SupportedDialect,
  tableName: string
): Record<string, unknown> {
  const key = `${dialect}\u0000${tableName}`;
  const cached = languageRevisionTables.get(key);
  if (cached !== undefined) return cached;
  const documentColumns = Object.fromEntries(
    migrateStepColumnDescriptors(dialect).map(descriptor => [
      descriptor.name,
      buildSystemDrizzleColumn(descriptor, dialect),
    ])
  );
  const table = (
    dialect === "postgresql"
      ? pg().pgTable(tableName, {
          _parent: pg().text("_parent"),
          _locale: pg().text("_locale"),
          ...documentColumns,
        } as never)
      : dialect === "mysql"
        ? mysql().mysqlTable(tableName, {
            _parent: mysql().varchar("_parent", { length: 255 }),
            _locale: mysql().varchar("_locale", { length: 255 }),
            ...documentColumns,
          } as never)
        : lite().sqliteTable(tableName, {
            _parent: lite().text("_parent"),
            _locale: lite().text("_locale"),
            ...documentColumns,
          } as never)
  ) as Record<string, unknown>;
  languageRevisionTables.set(key, table);
  return table;
}

/**
 * Apply nullability once, rather than in every arm.
 *
 * Each builder below had `nullable ? col : col.notNull()` repeated per kind,
 * which doubled the branch count of a function that is otherwise a lookup.
 * The arms now return the column and this decides.
 */
function withNullability(column: unknown, nullable: boolean): unknown {
  if (nullable) return column;
  const chainable = column as { notNull?: () => unknown };
  return typeof chainable.notNull === "function" ? chainable.notNull() : column;
}

/**
 * The `created_at` / `updated_at` pair every SQLite runtime table built from
 * fields declares: integer timestamps, not null, stamped by the application,
 * since SQLite has no timestamp default of its own that Drizzle reads back as
 * a Date.
 */
export function sqliteTimestampColumns(): {
  created_at: unknown;
  updated_at: unknown;
} {
  // The one builder for an application-stamped SQLite timestamp, shared with
  // the core tables' own `created_at` / `updated_at`.
  const stamp = loadedSqliteTimestamp();
  return {
    created_at: stamp("created_at"),
    updated_at: stamp("updated_at"),
  };
}

/**
 * Translates a user-field descriptor into the appropriate Drizzle
 * column builder. The descriptor's `kind` is the dispatch key —
 * the per-dialect Drizzle imports stay isolated to this function.
 */
export function buildUserDrizzleColumn(
  desc: ColumnDescriptor,
  dialect: SupportedDialect,
  /** The collation a MySQL text column must compare by, where the desired table states one. */
  collation?: string
): unknown {
  if (dialect === "postgresql") {
    return buildPgColumnFromKind(desc.kind, desc.name, desc.nullable, desc);
  }
  if (dialect === "mysql") {
    return buildMysqlColumnFromKind(
      desc.kind,
      desc.name,
      desc.nullable,
      desc.length,
      desc,
      collation
    );
  }
  return buildSqliteColumnFromKind(desc.kind, desc.name, desc.nullable);
}

// Decimal precision/scale carried on the descriptor; falls back to the
// DECIMAL(10,2) default the descriptor also uses so the two never diverge.
function decimalConfig(desc: ColumnDescriptor): {
  precision: number;
  scale: number;
  mode: "number";
} {
  // `mode: "number"` reads the column back as a JS number, matching the number
  // field's value contract (the same contract the `double` kind honors).
  return {
    precision: desc.precision ?? DEFAULT_DECIMAL_PRECISION,
    scale: desc.scale ?? DEFAULT_DECIMAL_SCALE,
    mode: "number",
  };
}

export function buildPgColumnFromKind(
  kind: ColumnKind,
  name: string,
  nullable: boolean,
  desc: ColumnDescriptor
): unknown {
  switch (kind) {
    case "text":
    case "longText":
    case "varchar":
      return withNullability(pg().text(name), nullable);
    case "shortText": {
      // The one string kind PostgreSQL bounds. The others render `text` there, so binding this as
      // text too would leave the ORM describing a column the DDL declared with a width.
      const col = pg().varchar(name, { length: desc.length ?? 255 });
      return withNullability(col, nullable);
    }
    case "boolean":
      return withNullability(pg().boolean(name), nullable);
    case "integer":
      return withNullability(pg().integer(name), nullable);
    case "double":
      return withNullability(pg().doublePrecision(name), nullable);
    case "decimal": {
      const col = pg().numeric(name, decimalConfig(desc));
      return withNullability(col, nullable);
    }
    case "timestamp":
      return withNullability(pg().timestamp(name), nullable);
    case "json":
      return withNullability(pg().jsonb(name), nullable);
    case "fkSingle":
      return withNullability(pg().text(name), nullable);
    // Extension-only kinds. Omitting them does NOT fail to compile — this
    // function returns `unknown`, so a missing case falls through to
    // `undefined` and the table receives a non-column. Every kind is listed
    // for that reason.
    case "bigint": {
      const col = pg().bigint(name, { mode: "number" });
      return withNullability(col, nullable);
    }
    case "smallint":
      return withNullability(pg().smallint(name), nullable);
    case "serial":
      // The database assigns it, so it is never nullable and never written:
      // `withNullability` is deliberately not applied, because a generated
      // key declared nullable would let an insert send an explicit NULL.
      return pg().serial(name);
    case "char": {
      const col = pg().char(name, { length: desc.length ?? 1 });
      return withNullability(col, nullable);
    }
    case "uuid":
      return withNullability(pg().uuid(name), nullable);
    case "real":
      return withNullability(pg().real(name), nullable);
    case "bytes":
      // `bytea`, the type the descriptor renders and the migration creates,
      // so a table pushed from this builder and one built by the migration
      // are the same physical column. Reads and writes are Buffers.
      return withNullability(pg().bytea(name), nullable);
    case "enum":
      // A native PostgreSQL enum needs its TYPE, which this builder has no
      // handle on. Text keeps reads and writes working; the constraint is
      // carried by the migration.
      return withNullability(pg().text(name), nullable);
    case "skip":
      return null;
  }
}

export function buildMysqlColumnFromKind(
  kind: ColumnKind,
  name: string,
  nullable: boolean,
  length: number | undefined,
  desc: ColumnDescriptor,
  /** The collation a text column must compare by (`buildUserDrizzleColumn`). */
  collation?: string
): unknown {
  switch (kind) {
    case "text":
    case "shortText":
    case "varchar": {
      const col = mysql().varchar(name, { length: length ?? 255 });
      return withNullability(
        collation === undefined ? col : col.collate(collation),
        nullable
      );
    }
    case "longText": {
      const col = mysql().text(name);
      return withNullability(
        collation === undefined ? col : col.collate(collation),
        nullable
      );
    }
    case "boolean":
      return withNullability(mysql().boolean(name), nullable);
    case "integer":
      return withNullability(mysql().int(name), nullable);
    case "double":
      return withNullability(mysql().double(name), nullable);
    case "decimal": {
      const col = mysql().decimal(name, decimalConfig(desc));
      return withNullability(col, nullable);
    }
    case "timestamp":
      return withNullability(mysql().timestamp(name), nullable);
    case "json":
      return withNullability(mysql().json(name), nullable);
    case "fkSingle":
      return withNullability(
        mysql().varchar(name, { length: length ?? 36 }),
        nullable
      );
    // See the PostgreSQL builder: a missing case falls through to `undefined`
    // rather than failing to compile, so every kind is listed.
    case "bigint": {
      const col = mysql().bigint(name, { mode: "number" });
      return withNullability(col, nullable);
    }
    case "smallint":
      return withNullability(mysql().smallint(name), nullable);
    case "serial":
      // `.autoincrement()` is what makes it AUTO_INCREMENT; MySQL requires
      // such a column to be a key, which the DDL declares.
      return mysql().int(name).autoincrement().notNull();
    case "char": {
      const col = mysql().char(name, { length: length ?? 1 });
      return withNullability(col, nullable);
    }
    case "uuid": {
      const col = mysql().char(name, { length: 36 });
      return withNullability(col, nullable);
    }
    case "real":
      return withNullability(mysql().float(name), nullable);
    case "bytes":
      // `longblob`, as the descriptor renders it: variable length and
      // unbounded, where a fixed `binary(n)` would pad every value to n bytes
      // and refuse a longer one. Buffer mode, so values round-trip as bytes.
      return withNullability(mysql().longblob(name), nullable);
    case "enum": {
      // The width the descriptor renders, from the one constant both read.
      const col = mysql().varchar(name, { length: ENUM_STORAGE_LENGTH });
      return withNullability(col, nullable);
    }
    case "skip":
      return null;
  }
}

export function buildSqliteColumnFromKind(
  kind: ColumnKind,
  name: string,
  nullable: boolean
): unknown {
  switch (kind) {
    case "text":
    case "longText":
    case "shortText":
    case "varchar":
      return withNullability(lite().text(name), nullable);
    case "boolean":
      return withNullability(
        lite().integer(name, { mode: "boolean" }),
        nullable
      );
    case "integer":
      return withNullability(lite().integer(name), nullable);
    case "double":
      return withNullability(lite().real(name), nullable);
    case "decimal": {
      // SQLite has no fixed-precision decimal; NUMERIC affinity is the closest,
      // read back as a JS number to match the field's value contract.
      const col = lite().numeric(name, { mode: "number" });
      return withNullability(col, nullable);
    }
    case "timestamp":
      return withNullability(
        lite().integer(name, { mode: "timestamp" }),
        nullable
      );
    case "json":
      // SQLite stores JSON as text.
      return withNullability(lite().text(name), nullable);
    case "fkSingle":
      return withNullability(lite().text(name), nullable);
    case "skip":
      return null;
    default:
      return buildSqliteExtensionColumn(kind, name, nullable);
  }
}

/**
 * The kinds only an extension table can declare.
 *
 * Split from the field kinds above because they are a different list with a
 * different author: a field kind comes from a collection's config, these come
 * from the schema DSL. Kept apart so neither switch grows past the point
 * where a missing case is easy to see — and a missing case here returns
 * `undefined`, which Drizzle accepts as a non-column.
 */
function buildSqliteExtensionColumn(
  kind: Exclude<ColumnKind, "skip">,
  name: string,
  nullable: boolean
): unknown {
  switch (kind) {
    // SQLite has one integer type and one text type, so most of these
    // collapse — the declaration stays portable because what it promises is
    // the value's shape, not the storage word.
    case "bigint":
    case "smallint":
      return withNullability(lite().integer(name), nullable);
    case "serial":
      // SQLite has no serial type: a plain INTEGER that is the table's
      // primary key IS the rowid alias and auto-assigns, which is the closest
      // faithful rendering and the one `renderDialectType` describes.
      return lite().integer(name).notNull();
    case "char":
    case "uuid":
    case "enum":
      return withNullability(lite().text(name), nullable);
    case "real":
      return withNullability(lite().real(name), nullable);
    case "bytes":
      // Buffer mode: without it Drizzle's SQLite blob is its JSON mode, which
      // stores `JSON.stringify(value)` and reads back a parsed object, so the
      // bytes written would not be the bytes read.
      return withNullability(lite().blob(name, { mode: "buffer" }), nullable);
    default:
      return undefined;
  }
}

// Phase 5 (2026-05-01): the legacy mapFieldToPostgresColumn /
// mapFieldToMySQLColumn / mapFieldToSQLiteColumn switches were removed.
// Their logic was duplicated against pipeline/diff/build-from-fields.ts
// and inevitably drifted (notably: hasMany / relationTo[] handling for
// relations). All per-field type mapping now flows through
// services/field-column-descriptor.ts, with the dialect-specific
// Drizzle column construction handled by the buildXxxColumnFromKind
// helpers above. Adding a new field type means updating one place.
