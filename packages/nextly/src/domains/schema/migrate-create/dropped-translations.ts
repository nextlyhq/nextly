/**
 * A translated entity's translations table (`<table>_locales`), dropped by the
 * migration that drops the entity's table, and made again, empty, by its DOWN.
 *
 * The snapshot records no translations table: it marks a translated table
 * (`localized`) and the columns its translations table holds. So the diff
 * that drops an entity's table never drops the translations table beside it,
 * and a deployed database's delete then fails at the main table's drop on
 * SQLite and MySQL, whose translations table still references it, or leaves
 * the translations table and every translation in it on PostgreSQL, where the
 * drop's CASCADE removes only the reference.
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { fieldGroupTableNames } from "../../field-groups/services/field-group-storage-names";
import {
  companionUniqueIndexStatements,
  uniqueColumnsWithKind,
} from "../../i18n/migration/companion-unique-indexes";
import {
  companionSpecShell,
  companionTableOf,
  deriveCompanionSpec,
} from "../../i18n/migration/derive-companion-spec";
import { buildCompanionCreateOnlySql } from "../../i18n/migration/generate-up";
import type { I18nTransitionKind } from "../../i18n/migration/transition-state";
import type { CompanionMigrationSpec } from "../../i18n/migration/types";
import { publishesPerLanguage } from "../../i18n/per-language-storage";
import { DEFAULT_TABLE_NAME_RESOLVERS } from "../migrate/resolved-schema";
import type {
  NextlySchemaSnapshot,
  Operation,
  TableSpec,
} from "../pipeline/diff/types";
import { builtByFor } from "../pipeline/registered-collections";
import { quoteIdent } from "../pipeline/sql-templates/identifier-quoting";
import { generateStatements } from "../pipeline/sql-templates/index";

import type {
  EntitySettingsRecord,
  RecordedEntitySettings,
} from "./entity-settings";

/** The statements a migration gains for the translations tables of the tables it drops. */
export interface DroppedTranslations {
  /** Each translations table's drop, with the table it translates, whose drop it goes before. */
  up: TranslationsDrop[];
  /** Each one made again with no rows, to follow its main table's re-creation in the DOWN. */
  down: string[];
}

/** One recorded entity's declaration, read for the fields its translations table holds. */
interface RecordedEntity {
  kind: I18nTransitionKind;
  slug: string;
  entry: RecordedEntitySettings;
}

/** The key the snapshot's entity record keeps each kind under. */
const RECORD_KEYS: Record<I18nTransitionKind, keyof EntitySettingsRecord> = {
  collection: "collections",
  single: "singles",
  fieldGroup: "fieldGroups",
};

/**
 * The translations-table statements for every table `operations` drops that
 * `previous` records as translated.
 *
 * UP: `DROP TABLE IF EXISTS <table>_locales`, with `CASCADE` on PostgreSQL as
 * the main table's drop has, ahead of every other statement so the main table
 * is dropped with nothing referencing it. `IF EXISTS`, since a snapshot
 * written before the record of the translations table's columns cannot say
 * whether one was made.
 *
 * DOWN: the translations table a new translated entity's migration makes,
 * from the entity's declaration as `previousEntities` recorded it, with the
 * per-language unique indexes `previous` records on it, and no rows: what the
 * UP deleted is not in the file to bring back. A previous snapshot that
 * recorded no declaration for the entity gives no statement, and the
 * translations table is made again by the runtime's own check of it at the
 * next start.
 */
export function droppedTranslations(args: {
  operations: readonly Operation[];
  previous: NextlySchemaSnapshot;
  previousEntities: EntitySettingsRecord | undefined;
  /** Tables the caller found others using, left where they are (`GenerateArgs.keepsTables`). */
  keepsTables?: ReadonlySet<string>;
  dialect: SupportedDialect;
  defaultLocale: string;
}): DroppedTranslations {
  const { dialect } = args;
  const tables = new Map(args.previous.tables.map(t => [t.name, t]));
  const dropped = args.operations.flatMap(op =>
    op.type === "drop_table" ? [op.tableName] : []
  );
  const kept = new Set(
    [...(args.keepsTables ?? [])].map(name => tableNameKey(name, dialect))
  );
  const up: TranslationsDrop[] = [];
  const down: string[] = [];
  for (const table of new Set(dropped)) {
    const main = tables.get(table);
    if (main?.localized !== true) continue;
    if (kept.has(tableNameKey(companionTableOf(table), dialect))) continue;
    const quoted = quoteIdent(companionTableOf(table), dialect);
    up.push({
      table,
      statement:
        dialect === "postgresql"
          ? `DROP TABLE IF EXISTS ${quoted} CASCADE`
          : `DROP TABLE IF EXISTS ${quoted}`,
    });
    const entity = recordedEntityOf(table, args.previousEntities);
    if (entity === undefined) continue;
    down.push(...emptyTranslationsTable(entity, main, args));
  }
  return { up, down };
}

/**
 * A table's name as the database tells it from another: as written on PostgreSQL, whose names a
 * generated statement quotes, lower-cased where the database compares names without case.
 */
export function tableNameKey(name: string, dialect: SupportedDialect): string {
  return dialect === "postgresql" ? name : name.toLowerCase();
}

/** One translations table's drop, and the table it translates. */
export interface TranslationsDrop {
  table: string;
  statement: string;
}

/**
 * `statements` with each of `drops` placed immediately before the drop of
 * the table it translates, so nothing references that table when it goes.
 * Not at the head of the file: the file leads with the guards that refuse a
 * change before any statement runs (`requireEmpty`), and a translations
 * table dropped ahead of one that then refuses would be gone, on a database
 * that commits each statement, though the change was refused. A table whose
 * drop is not among `statements` has its translations table dropped last.
 */
export function translationsDropsPlaced(
  statements: readonly string[],
  drops: readonly TranslationsDrop[],
  dialect: SupportedDialect
): string[] {
  const out = [...statements];
  for (const drop of drops) {
    const [mainDrop] = generateStatements(
      [{ type: "drop_table", tableName: drop.table }],
      dialect,
      []
    );
    const at = mainDrop === undefined ? -1 : out.indexOf(mainDrop);
    out.splice(at === -1 ? out.length : at, 0, drop.statement);
  }
  return out;
}

/** The entity whose table `table` is, among those the snapshot recorded. */
function recordedEntityOf(
  table: string,
  record: EntitySettingsRecord | undefined
): RecordedEntity | undefined {
  if (record === undefined) return undefined;
  for (const kind of Object.keys(RECORD_KEYS) as I18nTransitionKind[]) {
    for (const [slug, entry] of Object.entries(record[RECORD_KEYS[kind]])) {
      if (recordedEntityTables(kind, slug, entry).includes(table))
        return { kind, slug, entry };
    }
  }
  return undefined;
}

/**
 * The tables a recorded entity's declaration can name, by the rule `nextly migrate`
 * reads it by. A field group's is the table its record names where it names
 * one (`tableName`, or `dbName`): one made under a name its author chose keeps
 * it, which its slug alone does not give. Otherwise it is under its slug's name
 * in the naming its history is on, which the declaration does not say, so both
 * are named.
 */
export function recordedEntityTables(
  kind: I18nTransitionKind,
  slug: string,
  entry: RecordedEntitySettings
): string[] {
  const { tableName, dbName } = entry.settings;
  if (kind === "fieldGroup") {
    if (typeof tableName === "string") return [tableName];
    if (typeof dbName === "string") return [dbName];
    return fieldGroupTableNames(slug);
  }
  return [recordedEntityTable(kind, slug, entry)];
}

/**
 * The one table a recorded collection's or Single's declaration names, by the rule `nextly
 * migrate` reads it by: its `dbName` where it names one, else its slug's. A field group's may be
 * under either naming, so it is asked of {@link recordedEntityTables}.
 */
export function recordedEntityTable(
  kind: "collection" | "single",
  slug: string,
  entry: RecordedEntitySettings
): string {
  const { dbName } = entry.settings;
  const named = typeof dbName === "string" ? { slug, dbName } : { slug };
  return kind === "collection"
    ? DEFAULT_TABLE_NAME_RESOLVERS.collection(named)
    : DEFAULT_TABLE_NAME_RESOLVERS.single(named);
}

/** A recorded field, as the companion's classifier reads one. */
interface RecordedField {
  name: string;
  type: string;
  localized?: boolean;
  [key: string]: unknown;
}

function isRecordedField(value: unknown): value is RecordedField {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const field = value as Record<string, unknown>;
  return typeof field.name === "string" && typeof field.type === "string";
}

/**
 * The statements making `main`'s translations table again with no rows: its
 * `CREATE TABLE`, then its per-language unique indexes. Its columns are the
 * ones `main` records the translations table held, typed from the recorded
 * fields; none when no recorded field gives one.
 */
function emptyTranslationsTable(
  entity: RecordedEntity,
  main: TableSpec,
  args: { dialect: SupportedDialect; defaultLocale: string }
): string[] {
  const { dialect } = args;
  const settings = entity.entry.settings;
  const fields = (
    Array.isArray(settings.fields) ? settings.fields : []
  ).flatMap((field: unknown) => (isRecordedField(field) ? [field] : []));
  const derive = {
    builtBy: builtByFor(entity.kind, entity.entry.source === "builder"),
    slug: entity.slug,
    kind: entity.kind,
    dbName: main.name,
    fields,
    dialect,
    defaultLocale: args.defaultLocale,
    collectionLocalized: true,
    status: publishesPerLanguage({
      localized: settings.localized,
      status: settings.status,
    }),
  };
  const derived = deriveCompanionSpec(derive);
  // The recorded columns, where the snapshot kept them, are what the table held: none at all
  // where its last translated field became shared and it was kept (`localizedColumns: []`),
  // which is made again with no columns of its own.
  const recorded = main.localizedColumns;
  let spec: CompanionMigrationSpec;
  if (recorded === undefined) {
    if (derived === null) return [];
    spec = derived;
  } else {
    spec = {
      ...(derived ?? companionSpecShell(derive)),
      columns: (derived?.columns ?? []).filter(c => recorded.includes(c.name)),
    };
  }
  // A file's statements carry no terminator: the file puts its breakpoints between them.
  const create = buildCompanionCreateOnlySql(spec, {
    emittedToFile: true,
  }).replace(/;$/, "");
  const unique = uniqueColumnsWithKind(
    (main.uniqueLocalizedColumns ?? []).map(entry =>
      typeof entry === "string"
        ? { field: entry, column: entry }
        : { field: entry.column, column: entry.column, kind: entry.kind }
    ),
    spec.columns
  );
  const indexes = companionUniqueIndexStatements({
    dialect,
    companionTable: spec.companionTable,
    wanted: unique,
    translatedColumns: spec.columns.map(c => c.name),
    liveIndexNames: new Set(),
  }).map(statement => statement.replace(/;$/, ""));
  return [create, ...indexes];
}
