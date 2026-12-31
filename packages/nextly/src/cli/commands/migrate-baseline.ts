/**
 * `nextly migrate:baseline` — adopt a database that already exists.
 *
 * The graduation path from `db:sync` to migrations runs through here. A project
 * developed with `db:sync` has real tables and no snapshot, so its first
 * `migrate:create` diffs the config against nothing and emits `CREATE TABLE`
 * for the whole schema — a file that can never be applied, because the live
 * database matches neither the empty baseline it assumes nor the target it
 * describes. This records where the history begins, and the next
 * `migrate:create` emits a delta.
 *
 * **This command connects to the database, and `migrate:create` still does
 * not.** That invariant (`migrate-create.ts`) is what makes generation work
 * offline and in CI, and it survives: generation reads the config, adoption
 * reads the database. They are different questions, so they are different
 * commands rather than a flag on one.
 *
 * The reasoning for writing a real migration file rather than only a marker,
 * and for doing both halves in one command, is in
 * `domains/schema/migrate/baseline.ts`.
 *
 * **Runtime restriction (F11):** CLI-only; never import from runtime code.
 *
 * @module cli/commands/migrate-baseline
 */
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import type { Command } from "commander";

import {
  namingOfRegistry,
  type FieldGroupNaming,
} from "../../domains/field-groups/services/field-group-storage-names";
import { declaredFieldGroupStorage } from "../../domains/field-groups/services/field-group-stored-tables";
import { resolveRegistryNameFromCatalog } from "../../domains/field-groups/storage/resolve-storage-names";
import {
  deriveCompanionSpec,
  deriveCompanionTableSpec,
} from "../../domains/i18n/migration/derive-companion-spec";
import {
  buildCompanionCreateFromLive,
  buildCompanionCreateOnlySql,
  COMPANION_STATUS_COLUMN,
  COMPANION_STRUCTURAL_COLUMNS,
} from "../../domains/i18n/migration/generate-up";
import { RETAINED_SIZES_COLUMN } from "../../domains/media/retired-image-sizes-constants";
import { ledgerFilename } from "../../domains/schema/events/ledger-scope";
import { assertNoLegacyBookkeeping } from "../../domains/schema/events/legacy-detection";
import { getSchemaEventsDdl } from "../../domains/schema/events/schema-events-ddl";
import {
  SchemaEventsRepository,
  type SchemaEventRow,
} from "../../domains/schema/events/schema-events-repository";
import { checksumOf } from "../../domains/schema/migrate/applied-checksums";
import {
  historyInLedger,
  EMPTY_SNAPSHOT,
  historyRefusalLines,
  openAttempts,
  planBaseline,
  undoneAttemptRefusal,
  type HistoryMigration,
} from "../../domains/schema/migrate/baseline";
import {
  readOldBuilderLedger,
  withOldBuilderMarks,
} from "../../domains/schema/migrate/old-builder-ledger";
import {
  resolveDeclaredSchema,
  type ResolvedEntity,
} from "../../domains/schema/migrate/resolved-schema";
import {
  compileAppStreamTables,
  coreTableNames,
  NO_ELEMENTS,
  standingContribution,
  tracking,
  unexplainedElements,
  type AppStreamTables,
} from "../../domains/schema/migrate-create/app-stream";
import { withCyclicForeignKeysSplit } from "../../domains/schema/migrate-create/cyclic-foreign-keys";
import {
  formatMigrationFile,
  migrationBaseName,
  slugify,
} from "../../domains/schema/migrate-create/format-file";
import { pluginOwnersOf } from "../../domains/schema/migrate-create/plugin-owners";
import {
  loadLatestSnapshot,
  prepareSnapshot,
  snapshotPathOf,
  type PluginOwners,
} from "../../domains/schema/migrate-create/snapshot-io";
import {
  prepareAll,
  prepareWhole,
  publishHeld,
  withMigrationWriterHold,
} from "../../domains/schema/migrate-create/writer-hold";
import { diffSnapshots } from "../../domains/schema/pipeline/diff/diff";
import { introspectLiveSnapshot } from "../../domains/schema/pipeline/diff/introspect-live";
import type {
  ContributedElements,
  NextlySchemaSnapshot,
  TableSpec,
} from "../../domains/schema/pipeline/diff/types";
import { withMigrateLock } from "../../domains/schema/pipeline/locks";
import {
  isCompanionTable,
  isManagedTable,
  junctionTablesAmong,
  snapshotComparableTables,
} from "../../domains/schema/pipeline/managed-tables";
import { generateStatements } from "../../domains/schema/pipeline/sql-templates/index";
import { NextlyError } from "../../errors/index";
import {
  RETIRED_ACCESS_RULES_COLUMN,
  RETIRED_ACCESS_RULES_TABLES,
} from "../../init/retired-access-rules";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { createContext, type CommandContext } from "../context";
import {
  projectPath,
  reportDryRun,
  type DryRunChange,
  type DryRunPlan,
} from "../dry-run";
import { exitWithError } from "../errors";
import type { CLIDatabaseAdapter } from "../utils/adapter";
import { openMigrationCommand } from "../utils/command-prerequisites";
import {
  getSortedBaseNames,
  readMigrationFolder,
  type DeclaredNames,
} from "../utils/migration-discovery";

// The word only, never the registration: see `command-words`.
import { DEFAULT_BASELINE_NAME } from "./command-words";
import {
  assertAppHistoryHolds,
  historyRefusalOf,
  maybeForceUnlock,
  migrateExitCode,
} from "./migrate";
import { dryRunRefusalOf } from "./migrate-create";

interface BaselineOptions {
  name?: string;
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
  forceUnlock?: boolean;
  adoptUnknown?: boolean;
  /** Show the files and the ledger row a run would write; write nothing and take no lock. */
  dryRun?: boolean;
}

/**
 * The tables in the database, as the source of truth for what to adopt.
 *
 * Deliberately not guarded. Elsewhere an unreadable table list degrades to an
 * empty scope and the command still does something useful; here it IS the
 * command, and an empty list is indistinguishable from a database with nothing
 * in it. A permissions error swallowed into `[]` would report "nothing to
 * adopt" and leave the operator believing their schema was already recorded.
 */
async function listTableNames(adapter: CLIDatabaseAdapter): Promise<string[]> {
  return (
    adapter as unknown as { listTables: () => Promise<string[]> }
  ).listTables();
}

/**
 * The migrations already on disk, earliest first, each by the name the ledger
 * records it under (`<name>.sql`), as the folder's one reading groups them
 * (`readMigrationFolder`). A migration kept as dialect variants
 * (`<name>.postgresql.sql`, `<name>.mysql.sql`) is one migration, and the same
 * one its ledger rows name; old Schema Builder files are left out as every
 * reader leaves them out: one is no history.
 *
 * A missing directory reads as empty: a project that has never generated one,
 * which is the normal state for everything this command exists to adopt.
 */
async function listMigrationFiles(
  migrationsDir: string,
  dialect: SupportedDialect,
  declared: DeclaredNames | undefined
): Promise<string[]> {
  const { groups } = await readMigrationFolder(
    migrationsDir,
    dialect,
    declared
  );
  return getSortedBaseNames(groups).map(ledgerFilename);
}

/**
 * The ledger's attempt and outcome rows for the app's migrations, read once
 * for both of the baseline's own questions: is an attempt unresolved, and
 * which migrations are history (`openAttempts`, `historyInLedger`).
 *
 * A database managed by `db:sync` has never run `migrate`, so its ledger holds
 * no `file_apply` rows — and on the oldest such databases the table does not
 * exist at all, which reads as "no history" rather than failing.
 */
async function readAppLedger(
  repo: SchemaEventsRepository,
  adapter: CLIDatabaseAdapter,
  folder: {
    migrationsDir: string;
    dialect: SupportedDialect;
    declared: DeclaredNames | undefined;
  }
): Promise<SchemaEventRow[]> {
  if (!(await ledgerExists(adapter))) return [];
  // Past the existence check, a failure is a real one — permissions, a wrong
  // schema, a broken table. Swallowing it would read as "never migrated" and
  // write a second origin beside whatever history the ledger already holds.
  // A down section's attempts too, as every history check reads them.
  const all = [
    ...(await repo.listFileApplies()),
    ...(await repo.listFailedRollbacks()),
  ];
  // An old Schema Builder file's rows are no history (`readOldBuilderLedger`).
  const { ignoredRows } = await readOldBuilderLedger(folder, repo, all);
  return all.filter(r => r.filename === null || !ignoredRows.has(r.filename));
}

/**
 * The app migrations the ledger counts as history (`historyInLedger`),
 * once no attempt stands unresolved.
 *
 * Runs after the shared history checks (`assertAppHistoryHolds`), which
 * refuse an attempt that may have stopped part-way and one at a file the
 * folder lacks, saying the database may hold part of it. An unresolved
 * attempt that reaches here ran inside a transaction the database undid, and
 * a baseline still waits for it: it adopts the database as the start
 * of a history whose every attempt is settled.
 */
async function ledgerHistory(
  repo: SchemaEventsRepository,
  adapter: CLIDatabaseAdapter,
  folder: Parameters<typeof readAppLedger>[2]
): Promise<string[]> {
  const ledger = await readAppLedger(repo, adapter, folder);
  const open = openAttempts(ledger);
  if (open.length > 0) {
    throw undoneAttemptRefusal("nextly migrate:baseline", open);
  }
  return historyInLedger(ledger);
}

/** Whether the migration ledger table is there at all. */
async function ledgerExists(adapter: CLIDatabaseAdapter): Promise<boolean> {
  return (adapter as unknown as DrizzleAdapter).tableExists(
    "nextly_schema_events"
  );
}

/**
 * Mark the tables that have a companion standing beside them.
 *
 * An introspected snapshot is a PRE-MARKER snapshot: it records columns and
 * nothing about localization. `planCompanionMigrations` derives a transition
 * from those markers and deliberately treats their absence as unknown rather
 * than inferring from column shape — so after a baseline, DISABLING
 * localization would emit only the column re-add, leaving the translations in
 * `_locales` unrestored, unarchived and the companion undropped.
 *
 * The database answers this without needing the config: a companion table
 * standing beside a main table IS the statement that the main table is
 * localized. `localizedColumns` is left for the transition planner to resolve
 * from the companion itself, which is where it already reads them.
 */
function annotateLocalization(
  snapshot: NextlySchemaSnapshot,
  companionColumns: ReadonlyMap<string, CompanionColumnsKept>
): NextlySchemaSnapshot {
  if (companionColumns.size === 0) return snapshot;
  return {
    ...snapshot,
    tables: snapshot.tables.map(table => {
      const columns = companionColumns.get(table.name);
      if (!columns) return table;
      // Both markers, because the consumer needs both: `buildDisableSpec`
      // returns null when `localizedColumns` is absent, so a table marked
      // localized with no recorded columns still leaves a later disable
      // emitting nothing and the translations orphaned. A container's overlay
      // columns are recorded apart (`overlayColumns`), as `migrate:create`
      // records them, so no disable or field-leaving path moves one.
      return {
        ...table,
        localized: true,
        localizedColumns: columns.localized,
        ...(columns.overlays.length > 0
          ? { overlayColumns: columns.overlays }
          : {}),
      };
    }),
  };
}

/** A companion's columns as a baseline records them: translated values, and containers' overlays. */
interface CompanionColumnsKept {
  localized: string[];
  overlays: string[];
}
/**
 * `CREATE TABLE` for each companion standing in the database.
 *
 * The database decides WHICH companions exist; the config decides what each
 * one looks like. Both are needed: introspection knows a `_locales` table is
 * there but not that it cascades, and the config knows the shape but not
 * whether `db:sync` ever created it.
 *
 * A companion whose entity is no longer in the config is skipped rather than
 * guessed at. Its main table is about to be dropped by the next
 * `migrate:create` anyway, and emitting a table with a foreign key to
 * something that will not exist would produce a baseline that cannot be
 * applied at all.
 */
function buildCompanionStatements(args: {
  companionTables: string[];
  liveCompanions: NextlySchemaSnapshot;
  entities: ResolvedEntity[];
  dialect: SupportedDialect;
  defaultLocale: string;
  /** Rebuild a companion from the live table when config cannot describe it. */
  adoptUnknown: boolean;
}): {
  statements: string[];
  columnsByMain: Map<string, CompanionColumnsKept>;
  undescribed: CompanionMismatch[];
} {
  if (args.companionTables.length === 0) {
    return { statements: [], columnsByMain: new Map(), undescribed: [] };
  }
  const present = new Set(args.companionTables);
  const liveByTable = new Map(args.liveCompanions.tables.map(t => [t.name, t]));
  const statements: string[] = [];
  const columnsByMain = new Map<string, CompanionColumnsKept>();
  const undescribed: CompanionMismatch[] = [];

  for (const entity of args.entities) {
    const companionTable = `${entity.tableName}${STORAGE_FORMAT.companionSuffix}`;
    if (!present.has(companionTable)) continue;
    const liveTable = liveByTable.get(companionTable);
    // The database is the authority on WHICH columns the companion has, and
    // the config is the only source for what each one means. So the config
    // derives the specs and the live table decides which of them survive:
    // adopting is exactly the moment the two can disagree, because the drift
    // recovery walks an operator into editing the config first, and a baseline
    // that recorded the config's answer would describe a database that never
    // existed.
    const liveColumns = new Set((liveTable?.columns ?? []).map(c => c.name));
    const derive: Parameters<typeof deriveCompanionTableSpec>[0] = {
      builtBy: entity.builtBy,
      slug: entity.slug,
      dbName: entity.tableName,
      fields: entity.fields as Parameters<
        typeof deriveCompanionTableSpec
      >[0]["fields"],
      dialect: args.dialect,
      defaultLocale: args.defaultLocale,
      // Asserted rather than read from the entity: the table is standing in
      // the database, so this entity IS localized whatever the config's flag
      // currently says, and a false flag would derive no companion at all.
      collectionLocalized: true,
      // From the live table too: `_status` is a physical column, and deriving
      // it from the config's Draft/Published flag would emit a companion the
      // adopted one does not match in either direction.
      status: liveColumns.has(COMPANION_STATUS_COLUMN),
    };
    // The table the config describes, a container's overlay columns among its
    // columns, as `migrate:create` and the runtime build it
    // (`deriveCompanionTableSpec`); the translated values alone, which a later
    // disable restores, archives and drops (`deriveCompanionSpec`). An overlay
    // is described too, so a companion holding one is adopted like any other.
    const spec = deriveCompanionTableSpec(derive);
    if (!spec) continue;
    const translated = new Set(
      (deriveCompanionSpec(derive)?.columns ?? []).map(c => c.name)
    );

    const described = new Set(spec.columns.map(c => c.name));
    const missing = [...liveColumns].filter(
      name => !COMPANION_STRUCTURAL_COLUMNS.has(name) && !described.has(name)
    );
    if (missing.length > 0) {
      // A column standing in the database that the config no longer describes
      // has no logical kind, and the kind is what decides the DDL type. So the
      // spec-derived rendering cannot express it, and emitting the companion
      // without it would produce a baseline that rebuilds the table missing a
      // column holding translations.
      //
      // Refused by default, because adopting a schema nobody can describe
      // should be a decision rather than a silent one. When the operator makes
      // it, the table is rebuilt from what the database actually has, which
      // reproduces every column including this one.
      if (!args.adoptUnknown || !liveTable) {
        undescribed.push({ table: companionTable, columns: missing.sort() });
        continue;
      }
      statements.push(
        buildCompanionCreateFromLive({
          live: liveTable,
          mainTable: entity.tableName,
          dialect: args.dialect,
        })
      );
      // Every translated column the companion holds, undescribed ones
      // included: a later disable has to bring all of them home, and one it
      // does not know about is one it strands.
      const kept = [...liveColumns]
        .filter(n => !COMPANION_STRUCTURAL_COLUMNS.has(n))
        .sort();
      columnsByMain.set(entity.tableName, {
        localized: kept.filter(n => !described.has(n) || translated.has(n)),
        overlays: kept.filter(n => described.has(n) && !translated.has(n)),
      });
      continue;
    }

    // Config columns the live table does not have are dropped, not emitted:
    // the recorded starting point has to be the schema that is actually there.
    const reconciled = spec.columns.filter(c => liveColumns.has(c.name));
    if (reconciled.length === 0) continue;

    statements.push(
      buildCompanionCreateOnlySql(
        { ...spec, columns: reconciled },
        { emittedToFile: true }
      )
    );
    // The column names the companion actually declares, which is what a
    // later disable transition restores, archives and drops.
    columnsByMain.set(entity.tableName, {
      localized: reconciled
        .map(c => c.name)
        .filter(name => translated.has(name)),
      overlays: reconciled
        .map(c => c.name)
        .filter(name => !translated.has(name)),
    });
  }
  return { statements, columnsByMain, undescribed };
}

export interface BaselineCoreDeps {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  /**
   * The field-group names the database keeps its groups under, which the snapshot records: a
   * database whose storage moved to the current names starts a history on them. Legacy when
   * omitted.
   */
  fieldGroupNaming?: FieldGroupNaming;
  /** Absolute path to the `migrations/` directory. */
  migrationsDir: string;
  logger: CommandContext["logger"];
  /** Migration name; slug-cased here. */
  name?: string;
  /**
   * The config's entities, used only to rebuild localized companions.
   *
   * A companion's real DDL carries a composite key and a foreign key to its
   * main table with `ON DELETE CASCADE`, and the snapshot model has no concept
   * of a foreign key at all — so a companion reconstructed from introspection
   * silently loses the cascade. These let the production companion DDL be
   * emitted instead. Which companions to emit is still decided from the
   * database; only their shape comes from here.
   */
  localizedEntities?: ResolvedEntity[];
  /** From `config.localization.defaultLocale`; defaults to `"en"`. */
  defaultLocale?: string;
  /**
   * Junction tables the schema names outright.
   *
   * A many-to-many field may carry `options.junctionTable`, which the
   * production DDL uses verbatim, so no naming convention can infer it. A
   * junction recorded in the snapshot makes the next `migrate:create` see an
   * undeclared table and emit `DROP TABLE`, taking the relationship rows.
   */
  knownJunctions?: ReadonlySet<string>;
  /**
   * The app's extension schema, compiled exactly as `migrate:create` compiles
   * it (`compileAppStreamTables`).
   *
   * Without it a table the app declares through `db.schema.extend` carries no
   * managed prefix, so it is neither adopted into the snapshot nor written
   * into the migration's body — and the next `migrate:create`, which compiles
   * the stream on its own, re-emits the `CREATE TABLE` for a table that is
   * already standing. An element the app contributes to another owner's table
   * has the same failure one step removed: the contribution is recorded
   * nowhere, so it is diffed as new.
   */
  appStream?: AppStreamTables;
  /** What the declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /**
   * From `config.db.migrateLockTtlSeconds`.
   *
   * The stored expiry is what every later command reads to decide whether a
   * lock is stale, so a crashed run that wrote the 900s default would block a
   * project that configured a shorter takeover for far longer than it asked.
   */
  ttlSeconds?: number;
  /** How long a held schema lock is waited for, in milliseconds. Absent, about a minute. */
  lockWaitMs?: number;
  /**
   * Adopt a companion holding translated columns the config does not describe.
   *
   * Off by default: such a column cannot be rendered from its logical kind,
   * so adopting one means recording a schema nobody can describe, which should
   * be the operator's decision rather than a silent one. On, the companion is
   * rebuilt from the live table instead of from the config's spec.
   */
  adoptUnknown?: boolean;
  /** Override the clock so a test can predict the filename. */
  now?: Date;
  /**
   * Plan the adoption as a run does and write nothing: no file, no ledger table, no ledger row,
   * and no lock taken. The result names what a run would write.
   */
  dryRun?: boolean;
}

/** A companion holding translated columns the config no longer describes. */
export interface CompanionMismatch {
  table: string;
  columns: string[];
}

/**
 * An owner's table holding elements no declaration explains: what a
 * contribution left behind when the config withdrew it, whose orphan no
 * later migration can be derived for.
 */
export interface ContributionMismatch {
  table: string;
  elements: string[];
}

export type BaselineCoreResult =
  | { kind: "already-baselined"; snapshotName: string }
  | { kind: "history-not-empty"; history: HistoryMigration[] }
  | { kind: "empty-database" }
  | { kind: "companion-mismatch"; mismatches: CompanionMismatch[] }
  | { kind: "contribution-mismatch"; mismatches: ContributionMismatch[] }
  | {
      kind: "baselined";
      sqlPath: string;
      snapshotPath: string;
      /** How many tables the recorded starting point describes. */
      tableCount: number;
    }
  | {
      kind: "would-baseline";
      sqlPath: string;
      snapshotPath: string;
      /** The ledger row's filename, recorded as applied. */
      filename: string;
      /** Whether the run would create the ledger table, which is not there yet. */
      createsLedger: boolean;
      tableCount: number;
    };

/** The adoption a run carries out: the migration's text and where it and its snapshot go. */
interface PlannedAdoption {
  kind: "adopt";
  baseName: string;
  sqlPath: string;
  sqlContent: string;
  metaDir: string;
  snapshot: NextlySchemaSnapshot;
  /** The app's contributed elements, by table, for the snapshot to record. */
  contributions: Record<string, ContributedElements>;
  /** Which plugin added each element of an entity's or a core table it holds (`SnapshotFile.owners`). */
  owners: PluginOwners;
}

/** The outcome of planning: an adoption to carry out, or why there is none. */
type AdoptionPlan =
  | PlannedAdoption
  | Exclude<BaselineCoreResult, { kind: "baselined" | "would-baseline" }>;

/** The outcome of a plan that adopts nothing, as the run reports it. */
function notAdopting(
  plan: Exclude<ReturnType<typeof planBaseline>, { kind: "baseline" }>
): AdoptionPlan {
  if (plan.kind === "already-baselined") {
    return { kind: "already-baselined", snapshotName: plan.snapshotName };
  }
  if (plan.kind === "history-not-empty") {
    return { kind: "history-not-empty", history: plan.history };
  }
  return { kind: "empty-database" };
}

/**
 * The statements that rebuild the derived tables the snapshot leaves out: the
 * junctions, from what the database holds, and the translation tables, from
 * their columns there and the config's DDL builder, with any columns the
 * config no longer describes.
 */
async function derivedTableStatements(
  deps: BaselineCoreDeps,
  junctionTables: ReadonlySet<string>,
  companionTables: string[]
): Promise<
  ReturnType<typeof buildCompanionStatements> & {
    junctionStatements: string[];
  }
> {
  const { db, dialect } = deps;
  const junctionLive =
    junctionTables.size > 0
      ? await introspectLiveSnapshot(db, dialect, [...junctionTables])
      : { tables: [] };
  // Rendered as a list, not per operation: on SQLite a split-out foreign
  // key becomes a rebuild of its table to what the database holds.
  const junctionSql = generateStatements(
    withCyclicForeignKeysSplit(
      diffSnapshots(EMPTY_SNAPSHOT, junctionLive),
      dialect,
      []
    ),
    dialect,
    junctionLive.tables
  );

  // The companion's own columns, read from the database for the same
  // reason the junction's are: what is standing there is the schema being
  // adopted. Only its structure — the composite key and the cascading
  // foreign key, neither of which a snapshot can hold — comes from the
  // config's DDL builder.
  const companionLive =
    companionTables.length > 0
      ? await introspectLiveSnapshot(db, dialect, companionTables)
      : EMPTY_SNAPSHOT;

  const companionSql = buildCompanionStatements({
    companionTables,
    liveCompanions: companionLive,
    entities: deps.localizedEntities ?? [],
    dialect,
    defaultLocale: deps.defaultLocale ?? "en",
    adoptUnknown: deps.adoptUnknown === true,
  });
  return { ...companionSql, junctionStatements: junctionSql };
}

/**
 * Fold the app's extension schema into the adopted snapshot, and name the
 * elements that were the app's to migrate.
 *
 * A table the app owns is adopted from the database like every other table —
 * its name reaches the adoption filter, and introspection records it. A table
 * it only contributes an element to is another owner's — a plugin's or a core
 * table — so it never enters the adoption SQL, whose lifecycle belongs to the
 * owner's own stream. But the snapshot still has to record it: the next
 * `migrate:create` diffs such a table over its owner's current declaration
 * plus the elements the app's last snapshot credited to it, and a baseline
 * that recorded neither makes that generation re-emit every element the app
 * contributed — against a database that already has them.
 *
 * What is recorded is what the DATABASE holds, element by element: the
 * compiled stream says what the app contributes now, and a config edited
 * since the last push names elements the database never received. Recording
 * one of those as present would tell every later generation the work was
 * done, so `standingContribution` keeps an element only when the live table
 * carries its name, and what has not arrived stays pending — the next
 * `migrate:create` is what brings it. A table the app contributes to that is
 * not standing at all is skipped for the same reason.
 */
function withAppStreamTables(
  snapshot: NextlySchemaSnapshot,
  appStream: AppStreamTables | undefined,
  live: ReadonlyMap<string, TableSpec>
): {
  snapshot: NextlySchemaSnapshot;
  contributions: Record<string, ContributedElements>;
  /** The copy each contributed table took in the snapshot, by name. */
  recordedSpecs: Map<string, TableSpec>;
} {
  if (appStream === undefined) {
    return { snapshot, contributions: {}, recordedSpecs: new Map() };
  }
  const present = new Set(snapshot.tables.map(table => table.name));
  const tables = [...snapshot.tables];
  const contributions: Record<string, ContributedElements> = {};
  const recordedSpecs = new Map<string, TableSpec>();
  for (const [name, entry] of appStream.contributed) {
    const liveTable = live.get(name);
    if (liveTable === undefined) continue;
    const held = standingContribution({ ...entry, live: liveTable });
    const hasStanding =
      held.elements.columns.length > 0 ||
      held.elements.indexes.length > 0 ||
      held.elements.foreignKeys.length > 0 ||
      held.elements.checks.length > 0;
    // Nothing stood in the database yet: keep the foreign table out of both
    // the snapshot and the contribution record. Recording the table without
    // crediting any contribution to it would leave `appStreamSnapshots` with no
    // reason to carry it on the desired side if the pending hook is later
    // removed, which would plan `DROP TABLE` for the owner's table.
    if (!hasStanding) continue;
    // Core tables are already adopted whole by the managed-prefix filter; a
    // plugin's table is not, and enters here for the first time. Either way
    // the copy that stands in the snapshot is one the reader can trust.
    if (!present.has(name)) {
      tables.push(held.spec);
      present.add(name);
    }
    recordedSpecs.set(name, held.spec);
    contributions[name] = held.elements;
  }
  return { snapshot: { ...snapshot, tables }, contributions, recordedSpecs };
}

/**
 * The DDL that brings the app's contributed elements to a fresh environment.
 *
 * The adopting database already has them, but this file is also what a fresh
 * environment rebuilds from — and nothing else can supply them there: the
 * foreign table arrives from its owner's own migrations, whose generator has
 * never seen the app's config, and the snapshot this run writes records the
 * elements as present, so the next `migrate:create` sees no work left. The
 * body therefore carries the ALTER and INDEX statements for exactly the
 * recorded contributions — the owner's bare declaration against the copy the
 * snapshot took, so the file and the record cannot disagree — and never a
 * CREATE of the foreign table itself.
 */
function contributedElementStatements(
  appStream: AppStreamTables | undefined,
  folded: { recordedSpecs: ReadonlyMap<string, TableSpec> },
  dialect: SupportedDialect
): string[] {
  if (appStream === undefined) return [];
  const statements: string[] = [];
  for (const [name, spec] of folded.recordedSpecs) {
    const bare = appStream.baselines.get(name);
    if (bare === undefined) continue;
    // The bare side is made to track every dimension the recorded side
    // tracks: the diff skips a dimension either side leaves untracked, and a
    // CHECK a contributed `col.enum()` carries would otherwise never reach
    // the file — the same rule `foreignTableSides` holds its two sides to.
    statements.push(
      ...generateStatements(
        diffSnapshots({ tables: [tracking(bare, spec)] }, { tables: [spec] }),
        dialect,
        [spec]
      )
    );
  }
  return statements;
}

/**
 * Unexplained live elements standing on owner tables after config withdrew
 * the contribution that added them.
 */
function findContributionMismatches(
  appStream: AppStreamTables | undefined,
  ownerLive: ReadonlyMap<string, TableSpec>,
  dialect: SupportedDialect
): { table: string; elements: string[] }[] {
  if (appStream === undefined) return [];
  const retainedCoreColumns: ReadonlyMap<string, ReadonlySet<string>> = new Map(
    [
      ["media", new Set([RETAINED_SIZES_COLUMN.name])],
      ...RETIRED_ACCESS_RULES_TABLES.map(
        table => [table, new Set([RETIRED_ACCESS_RULES_COLUMN])] as const
      ),
    ]
  );
  const core = coreTableNames(dialect);
  return [...ownerLive.entries()].flatMap(([name, table]) => {
    const bare = appStream.baselines.get(name);
    if (bare === undefined) return [];
    const unexplained = unexplainedElements({
      bare,
      elements: appStream.contributed.get(name)?.elements ?? NO_ELEMENTS,
      live: table,
      core,
      retained: retainedCoreColumns,
    });
    return unexplained.length === 0
      ? []
      : [{ table: name, elements: unexplained }];
  });
}

/**
 * What adopting the database would write, decided from the database and the migrations folder:
 * the migration's text, where it and its snapshot go, or the reason there is nothing to adopt.
 * Reads only, so a run calls it under the migrate lock and a dry run calls it alone.
 */
async function planAdoption(deps: BaselineCoreDeps): Promise<AdoptionPlan> {
  const { adapter, db, dialect, migrationsDir } = deps;
  const metaDir = resolve(migrationsDir, "meta");
  const repo = new SchemaEventsRepository(db, dialect);
  // Before anything else is judged: an unresolved attempt refuses first.
  const appliedMigrations = await ledgerHistory(repo, adapter, {
    migrationsDir,
    dialect,
    declared: deps.declared,
  });
  const latest = await loadLatestSnapshot(metaDir);
  const existingMigrations = await listMigrationFiles(
    migrationsDir,
    dialect,
    deps.declared
  );

  const known = deps.knownJunctions ?? new Set<string>();
  // The app's own extension tables carry no managed prefix, so only the
  // compiled schema can name them: `db.schema.extend` rides the app's
  // migration stream, and graduating it is what this command is for.
  const appOwned = new Set(
    (deps.appStream?.owned ?? []).map(spec => spec.name)
  );
  const names = await listTableNames(adapter);
  // A custom `options.junctionTable` name need not carry a managed prefix, and
  // the production DDL uses it verbatim — so filtering on the prefix alone
  // drops an existing relationship table from adoption entirely, and a fresh
  // environment rebuilt from the baseline has nowhere to write links.
  const managed = names.filter(
    n => isManagedTable(n) || known.has(n) || appOwned.has(n)
  );
  // A companion is excluded from the SNAPSHOT for the same reason drift
  // excludes it: it is derived, never declared by config, and adopting it
  // as a first-class table would make the next diff want to drop it. It is
  // NOT excluded from the SQL — see below.
  const companionTables = managed.filter(isCompanionTable);
  // Derived tables are kept OUT of the snapshot and put INTO the SQL, for
  // the same reason in both cases: the config never declares them, so a
  // diff that saw one would want to drop it, while a fresh environment
  // still needs it built. The same exclusion runs in `migrate`'s drift
  // check, from the same helper, because a live snapshot that includes a
  // junction cannot match a recorded one that never could have held it.
  // The config's own tables, so a collection — or an app-owned extension
  // table — whose resolved name happens to look like a junction is not
  // mistaken for one.
  const declared = new Set([
    ...(deps.localizedEntities ?? []).map(e => e.tableName),
    ...appOwned,
  ]);
  const junctionTables = junctionTablesAmong(managed, declared, known);
  const snapshotTables = snapshotComparableTables(managed, declared, known);

  // The owners' tables standing in the database — every table the compiled
  // stream knows another owner declares, core and plugin alike. Two questions
  // need them: whether a standing element nobody explains is an orphan a
  // withdrawn hook left (`unexplainedElements`), and what the app's own
  // contributions look like as the database holds them
  // (`withAppStreamTables`). Standing names only: introspecting a table that
  // is not there is an error, not an answer.
  const ownerTables = [...(deps.appStream?.baselines.keys() ?? [])].filter(
    name => names.includes(name)
  );
  const ownerLive = new Map(
    ownerTables.length > 0
      ? (await introspectLiveSnapshot(db, dialect, ownerTables)).tables.map(
          table => [table.name, table] as const
        )
      : []
  );

  const live = await introspectLiveSnapshot(db, dialect, snapshotTables);

  let plan = planBaseline({
    live,
    latestSnapshotName: latest?.filename,
    migrationFiles: existingMigrations,
    appliedMigrations,
  });
  // Already-baselined or existing-history projects are settled before orphan
  // checks: a recorded snapshot already retains any withdrawn contribution so
  // `migrate:create` can derive its removal, while empty-database projects
  // still continue to inspect standing contributions on owner tables.
  if (plan.kind === "already-baselined" || plan.kind === "history-not-empty") {
    return notAdopting(plan);
  }
  // An element standing on an owner's table that neither the owner's
  // declaration nor any current contribution explains is one a withdrawn
  // hook left behind. Judged before the empty-database answer, because a
  // config that withdrew its every contribution is exactly one with nothing
  // currently standing.
  const orphans = findContributionMismatches(
    deps.appStream,
    ownerLive,
    dialect
  );
  if (orphans.length > 0) {
    return { kind: "contribution-mismatch", mismatches: orphans };
  }

  // A project whose extension schema is all CONTRIBUTIONS owns no managed
  // table of its own, so the plan reads an empty database — but a
  // CONTRIBUTION actually standing is reason enough to adopt: the fold below
  // records what the app has added to its owner's table, and the empty plan
  // simply rebuilds nothing of the app's own. The owners' tables alone are
  // not: the core ones stand in every database ever pushed, and a project
  // with no schema at all still has nothing to adopt.
  const contributedStanding = [
    ...(deps.appStream?.contributed.keys() ?? []),
  ].filter(name => names.includes(name));
  if (plan.kind === "empty-database" && contributedStanding.length > 0) {
    plan = { kind: "baseline", operations: [], snapshot: EMPTY_SNAPSHOT };
  }

  if (plan.kind !== "baseline") return notAdopting(plan);

  const name = slugify(deps.name ?? DEFAULT_BASELINE_NAME);
  const now = deps.now ?? new Date();
  // Named as every migration file is (`migrationBaseName`).
  const baseName = migrationBaseName(now, name);

  // The body is what would build this schema from nothing. It is never run
  // against THIS database — it is recorded as applied below — but it is
  // what lets a new environment, CI, or `migrate:fresh` build the same
  // schema from the history alone.
  //
  // Companions are part of that even though they are not part of the
  // snapshot. `migrate:create` emits one only when it can see the
  // transition in the previous snapshot: after a baseline the main table
  // is recorded already missing its translatable columns, which reads as
  // "already localized, the companion exists" and emits nothing. So if the
  // baseline does not carry them, no file ever will, and a fresh
  // environment gets main tables with nowhere to put translations.
  //
  // They are emitted through the production companion DDL rather than
  // from their introspected shape, because a companion is more than its
  // columns: it carries a composite key and a foreign key to its main
  // table with `ON DELETE CASCADE`, and the snapshot model has no concept
  // of a foreign key. Rebuilt from a snapshot, the cascade is gone and
  // deleting a document strands its translations.
  // A junction has no config-derived shape to rebuild it from — unlike a
  // companion, nothing declares its columns — so it is emitted from what
  // the database actually has.
  const companionSql = await derivedTableStatements(
    deps,
    junctionTables,
    companionTables
  );
  if (companionSql.undescribed.length > 0) {
    // Before anything is written. A baseline that silently omitted these
    // would rebuild the companion without them, so the failure would not
    // appear until a fresh environment came up missing translations.
    return {
      kind: "companion-mismatch",
      mismatches: companionSql.undescribed,
    };
  }

  // The app's extension tables and contributed elements, recorded so the
  // first `migrate:create` after adoption owes nothing for what the database
  // already has (`withAppStreamTables`). The owners' tables read above say
  // what the database holds, so an element the config declares but the last
  // push never brought stays pending rather than recorded as present.
  const folded = withAppStreamTables(plan.snapshot, deps.appStream, ownerLive);

  // Companions carry a foreign key to their main table, so every main
  // table has to exist before any of them runs.
  const sqlStatements = [
    // A foreign-key cycle standing in the database has one key split out
    // of the CREATE TABLEs, as every generated migration does.
    // Rendered as a list, as every generated migration is: SQLite takes
    // a split-out key as a rebuild of its table, to the adopted schema.
    ...generateStatements(
      withCyclicForeignKeysSplit(plan.operations, dialect, []),
      dialect,
      plan.snapshot.tables
    ),
    // What the app contributed to other owners' tables, so a fresh
    // environment receives it from this file (`contributedElementStatements`).
    ...contributedElementStatements(deps.appStream, folded, dialect),
    ...companionSql.junctionStatements,
    ...companionSql.statements,
  ];
  const sqlContent = formatMigrationFile({
    name,
    dialect,
    sqlStatements,
    // No down section: reversing a baseline means dropping the schema it
    // adopted, which is never what an operator undoing a migration wants.
    downSqlStatements: [],
    collections: [],
    singles: [],
    components: [],
    hasUserExt: false,
    now,
    // The entity arrays above are empty because this caller does not
    // compute them, not because the migration changes nothing.
    entitiesAreScoped: false,
  });

  // The tables this first snapshot records, each translated one with the columns its companion holds.
  const snapshot = annotateLocalization(
    folded.snapshot,
    companionSql.columnsByMain
  );
  return {
    kind: "adopt",
    baseName,
    sqlPath: resolve(migrationsDir, `${baseName}.sql`),
    sqlContent,
    metaDir,
    snapshot,
    contributions: folded.contributions,
    // Which plugin added each part of the tables this first snapshot holds, from the configuration
    // compiled as `migrate:create` compiles it, as every snapshot records it: a plugin taken out
    // before any later migration then keeps what it added, rather than having it dropped.
    owners: pluginOwnersOf(snapshot, {
      previousOwners: undefined,
      tables: deps.appStream,
    }),
  };
}

/**
 * Adopt the live database, without exiting the process.
 *
 * Shared by the CLI wrapper below and by tests driving the real
 * `db:sync` → baseline → `migrate:create` → `migrate` sequence.
 */
export async function baselineCore(
  deps: BaselineCoreDeps
): Promise<BaselineCoreResult> {
  // A dry run writes nothing, so it holds nothing.
  if (deps.dryRun === true) return adopt(deps);
  // A run holds the project's migration files throughout, as every writer of
  // them does, so the newest snapshot it reads is still the newest when the
  // baseline is written, whichever database another writer is on.
  return withMigrationWriterHold(
    { migrationsDir: deps.migrationsDir, command: "migrate:baseline" },
    () => adopt(deps)
  );
}

/** `baselineCore`, with the migration files held where the run writes. */
async function adopt(deps: BaselineCoreDeps): Promise<BaselineCoreResult> {
  const { adapter, db, dialect, migrationsDir, logger } = deps;
  const repo = new SchemaEventsRepository(db, dialect);

  // A dry run plans as a run does and writes nothing, so it takes no lock: it changes nothing a
  // concurrent run could see half of.
  // The app history checks every command that records migrations makes
  // before its first write (`assertAppHistoryHolds`); a dry run refuses as a
  // run would, recording no checksum.
  if (deps.dryRun === true) {
    // The folder read under the ledger's old Builder marks, as every reader
    // that has the database reads it.
    const marked = await withOldBuilderMarks(deps);
    await assertAppHistoryHolds({
      ...marked,
      command: "nextly migrate:baseline",
      recordChecksums: false,
    });
    const planned = await planAdoption(marked);
    if (planned.kind !== "adopt") return planned;
    return {
      kind: "would-baseline",
      sqlPath: planned.sqlPath,
      // Where `writeSnapshot` would put it, by the writer's own rule.
      snapshotPath: snapshotPathOf(planned.metaDir, planned.baseName),
      filename: `${planned.baseName}.sql`,
      createsLedger: !(await ledgerExists(adapter)),
      tableCount: planned.snapshot.tables.length,
    };
  }

  // The same lock every other migrate command takes: adopting writes a file
  // AND a journal row, and a concurrent `migrate` deciding what to apply must
  // not see one without the other.
  const result = await withMigrateLock<BaselineCoreResult>(
    adapter as unknown as DrizzleAdapter,
    dialect,
    async () => {
      // Under the lock, before the plan and the first write, from the ledger
      // no other run changes now. Read-only: any applied history stops the
      // adoption anyway, so a refused baseline writes nothing.
      // The marks read here too, as the ledger holds them under the lock.
      const marked = await withOldBuilderMarks(deps);
      await assertAppHistoryHolds({
        ...marked,
        command: "nextly migrate:baseline",
        recordChecksums: false,
      });
      const planned = await planAdoption(marked);
      if (planned.kind !== "adopt") return planned;
      const { baseName, sqlContent, sqlPath } = planned;

      // Where `writeSnapshot` puts it, by the writer's own rule.
      const snapshotPath = snapshotPathOf(planned.metaDir, baseName);
      // As the folder's holder (`publishHeld`): both files written in full
      // aside, the hold checked, then the snapshot put in place and the file
      // after it, as `migrate:create` writes them. A run overtaken before
      // that writes neither, and records nothing.
      await publishHeld(migrationsDir, async () => {
        await mkdir(migrationsDir, { recursive: true });
        // Each written aside in turn (`prepareAll`): where the second
        // cannot be, the first is not left waiting in `meta/`.
        return prepareAll([
          () =>
            prepareSnapshot(
              planned.metaDir,
              baseName,
              planned.snapshot,
              sqlContent,
              // What the app contributed to other owners' tables, as every snapshot
              // writer records it, so the next diff can tell the app's elements from
              // the owner's own after this file becomes the latest snapshot.
              planned.contributions,
              undefined,
              undefined,
              // A baseline is a project's first migration: written from none.
              { parent: null, merges: [] },
              // The names the database keeps field groups under, which every later file follows.
              deps.fieldGroupNaming ?? "legacy",
              // Which plugin added each part of an entity's or a core table, as every snapshot records it.
              planned.owners
            ),
          () => prepareWhole(sqlPath, sqlContent),
        ]);
      });

      // The ledger is bootstrapped out of band by `migrate`, which has never
      // run on a database managed by `db:sync` — so this command is the first
      // thing that ever writes to it and has to create it. Without this the
      // insert below throws AFTER the migration and snapshot are on disk,
      // leaving files that look committed and will be replayed against the
      // database they were taken from.
      //
      // Guarded on the table rather than replayed, matching `migrate`: MySQL
      // has no `CREATE INDEX IF NOT EXISTS`, so re-running the DDL against a
      // ledger that already exists fails on a duplicate key name — in exactly
      // the same window, after both files are written.
      const dz = adapter as unknown as DrizzleAdapter;
      if (!(await dz.tableExists("nextly_schema_events"))) {
        for (const stmt of getSchemaEventsDdl(dialect)) {
          await dz.executeQuery(stmt);
        }
      }

      // Recorded as applied without executing: the tables it describes are
      // already standing. Doing this in the same command is the point — the
      // file alone would be re-run against a database that already has them.
      //
      // One write, already applied: nothing runs between an attempt and its
      // outcome here, so recording the two apart would only open a window in
      // which a stop leaves an attempt with no outcome, which every later
      // command refuses on until an operator resolves it. The file's name is
      // new, taken from this run's clock under the migrate lock, so no other
      // applied row for it can exist.
      //
      // Started and ended at one instant, this run's clock (the one that
      // named the file), since nothing runs between the two: an end stamped
      // before the repository chose the start could read earlier than it.
      // A name no row carries yet has no earlier event to start after, so the
      // instant is the start the repository's own rule would choose.
      const recordedAt = deps.now ?? new Date();
      await repo.insertEvent({
        eventType: "file_apply",
        status: "applied",
        source: "cli-migrate",
        filename: `${baseName}.sql`,
        // The checksum of the text written, as a run records it, so a later
        // edit to the baseline stops `nextly migrate` and reads as modified
        // in `migrate:status`.
        sha256: checksumOf(sqlContent),
        statementsExecuted: 0,
        startedAt: recordedAt,
        endedAt: recordedAt,
      });

      logger.debug(`Baseline recorded as applied: ${baseName}.sql`);

      return {
        kind: "baselined",
        sqlPath,
        snapshotPath,
        tableCount: planned.snapshot.tables.length,
      };
    },
    // A held lock is waited for, about a minute, and then the run stops naming its holder.
    {
      command: "nextly migrate:baseline",
      mode: "wait",
      waitMs: deps.lockWaitMs,
      ttlSeconds: deps.ttlSeconds,
    }
  );

  // `withMigrateLock` reports `ran: false` only for an `isSettled` wait, which this does not pass. Adoption is
  // never a case where someone else did the work: nobody else is going to
  // baseline this database, so returning here would mean reporting success for
  // a history that was never started.
  if (!result.ran) {
    throw new NextlyError({
      code: "NEXTLY_BASELINE_LOCK_NOT_HELD",
      publicMessage:
        "The migrate lock was released without adopting the database. " +
        "Nothing was written; retry once no other schema operation is running.",
    });
  }
  return result.value;
}

export async function runMigrateBaseline(
  options: BaselineOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  logger.header("Migrate Baseline");

  const opened = await openMigrationCommand(options, logger);
  // A dry run whose database is not there has said so, and ends here.
  if (opened === undefined) return;
  const { dbValidation, configResult, cwd, migrationsDir, adapter } = opened;
  const dialect = dbValidation.dialect;

  try {
    const db = (adapter as unknown as DrizzleAdapter).getDrizzle();

    // The same Phase 0 gate `migrate` runs. A database still carrying the
    // pre-consolidation tables has to be upgraded first; adopting before that
    // writes a baseline and a ledger row into bookkeeping that `nextly upgrade`
    // is about to consolidate, and the next `migrate` then stops at this gate
    // with the baseline already mixed in.
    try {
      await assertNoLegacyBookkeeping(
        adapter as unknown as { tableExists: (n: string) => Promise<boolean> }
      );
    } catch (error) {
      // The real run stops here, so a dry run reports it as that run's refusal.
      const refusal =
        options.dryRun === true ? dryRunRefusalOf(error) : undefined;
      if (refusal === undefined) throw error;
      reportDryRun(logger, { changes: [], refusals: [refusal] });
      return;
    }

    // A dry run clears nothing; every report from here on says the run would
    // clear the lock first, as the real run does whatever it then finds.
    const unlocks: DryRunChange[] =
      options.forceUnlock === true
        ? [{ action: "remove", target: "any migrate lock held" }]
        : [];
    const reportPlan = (plan: DryRunPlan): void =>
      reportDryRun(logger, {
        ...plan,
        changes: [...unlocks, ...plan.changes],
      });
    if (options.dryRun !== true) {
      await maybeForceUnlock(
        { forceUnlock: options.forceUnlock === true },
        db,
        dialect
      );
    }

    const config = configResult.config;
    // The names this database keeps field groups under, read from its own registry: the history
    // this command starts records them, and the entities below are declared under them.
    const fieldGroupNaming = namingOfRegistry(
      await resolveRegistryNameFromCatalog(adapter as unknown as DrizzleAdapter)
    );
    // Config and the Builder manifest, merged the way generation merges them
    // and resolved once. Every command that compares a live database against a
    // snapshot reads the same answer, because assembling it per call site is
    // how it kept being assembled differently.
    const resolved = await resolveDeclaredSchema({
      projectRoot: cwd,
      config,
      deferredExtends: configResult.deferredExtends,
      fieldGroupNaming,
    });

    // The app stream's extension schema, compiled exactly as `migrate:create`
    // and `migrate:check` compile it. The starting point this command records
    // is the schema the next generation will diff against, so it has to be
    // built from the same one compiled schema rather than from the entities
    // alone — otherwise everything the app declared or contributed arrives
    // after the baseline as pending change.
    const appStream = await compileAppStreamTables({
      config,
      dialect,
      logger: { warn: m => logger.warn(m) },
      // A contribution to a field group attaches to the table the database holds it in, with the
      // type column that table has.
      ...(fieldGroupNaming === "legacy"
        ? {}
        : {
            fieldGroupTables: new Map(
              resolved.entities
                .filter(entity => entity.kind === "fieldGroup")
                .map(entity => [entity.slug, entity.tableName])
            ),
            fieldGroupTypeColumns: (
              await declaredFieldGroupStorage(
                adapter as unknown as DrizzleAdapter,
                resolved.entities.filter(entity => entity.kind === "fieldGroup")
              )
            )?.typeColumns,
          }),
    });

    // A dry run reports a history refusal as the real run's, and exits 0.
    const result = await baselineCore({
      adapter,
      db,
      dialect,
      fieldGroupNaming,
      migrationsDir,
      logger,
      name: options.name,
      // Every kind that can carry a companion, reduced the same way
      // `migrate:create` reduces them so the emitted DDL matches what a
      // generated companion migration would have produced.
      localizedEntities: resolved.entities,
      defaultLocale: config.localization?.defaultLocale,
      ttlSeconds: config.db.migrateLockTtlSeconds,
      knownJunctions: resolved.knownJunctions,
      appStream,
      declared: {
        junctions: resolved.junctionsByEntity,
        tables: resolved.declaredTables,
      },
      adoptUnknown: options.adoptUnknown,
      dryRun: options.dryRun === true,
    }).catch((error: unknown) => {
      const refusal =
        options.dryRun === true ? historyRefusalOf(error) : undefined;
      if (refusal === undefined) throw error;
      reportPlan({ changes: [], refusals: [refusal] });
      return undefined;
    });
    if (result === undefined) return;

    reportBaselineOutcome({
      result,
      logger,
      cwd,
      dryRun: options.dryRun === true,
      reportPlan,
    });
  } finally {
    await adapter.disconnect();
  }
}

/**
 * Reports the outcome of an adoption attempt to the logger or dry-run plan.
 */
function reportBaselineOutcome(args: {
  result: BaselineCoreResult;
  logger: CommandContext["logger"];
  cwd: string;
  dryRun: boolean;
  reportPlan: (plan: DryRunPlan) => void;
}): void {
  const { result, logger, cwd, dryRun, reportPlan } = args;

  if (result.kind === "would-baseline") {
    reportPlan({ changes: baselineChanges(result, cwd) });
    return;
  }

  if (result.kind === "empty-database") {
    logger.info("No managed tables found, so there is nothing to adopt.");
    logger.info(
      "Create your first migration instead:  pnpm nextly migrate:create --name init"
    );
    if (dryRun) reportPlan({ changes: [] });
    return;
  }

  if (result.kind !== "baselined") {
    const refused = refusalLines(result);
    if (dryRun) {
      reportPlan({
        changes: [],
        refusals: [
          refused
            .map(line => line.trim())
            .filter(line => line !== "")
            .join(" "),
        ],
      });
      return;
    }
    for (const line of refused) {
      if (line === "") logger.newline();
      else logger.info(line);
    }
    return;
  }

  logger.newline();
  logger.success(`Adopted ${result.tableCount} existing tables.`);
  logger.info(`  Migration: ${result.sqlPath}`);
  logger.info(`  Snapshot:  ${result.snapshotPath}`);
  logger.newline();
  logger.info("Recorded as applied — it will not run against this database.");
  logger.info(
    "Your first migration will now record changes made from this point on."
  );
  logger.info(
    "Commit both files: they are how another environment builds this schema."
  );
  logger.newline();
  logger.info("Next:  pnpm nextly migrate:create --name <your_change>");
}

/**
 * What an adoption would change after any lock it clears, in the order it changes it: the
 * migration and its snapshot, the ledger table where there is none, and the ledger row
 * recording the migration as applied.
 */
function baselineChanges(
  result: Extract<BaselineCoreResult, { kind: "would-baseline" }>,
  cwd: string
): DryRunChange[] {
  return [
    { action: "write", target: projectPath(cwd, result.sqlPath) },
    { action: "write", target: projectPath(cwd, result.snapshotPath) },
    ...(result.createsLedger
      ? [
          {
            action: "run" as const,
            target:
              "the statements that create the ledger table nextly_schema_events",
          },
        ]
      : []),
    {
      action: "record",
      target: `${result.filename} as applied in nextly_schema_events`,
    },
  ];
}

/**
 * The lines a run prints when it refuses to adopt the database, an empty line where it leaves
 * one. A dry run reports the same words.
 */
function refusalLines(
  result: Extract<
    BaselineCoreResult,
    {
      kind:
        | "already-baselined"
        | "history-not-empty"
        | "companion-mismatch"
        | "contribution-mismatch";
    }
  >
): string[] {
  if (result.kind === "history-not-empty") {
    return historyRefusalLines(result.history);
  }
  if (result.kind === "contribution-mismatch") {
    return [
      "Some tables hold elements no declaration explains — most likely a",
      "db.schema.extend contribution the config has since withdrawn.",
      "",
      ...result.mismatches.map(m => `  ${m.table}: ${m.elements.join(", ")}`),
      "",
      "Nothing records whose a contribution was once it is withdrawn, so a",
      "baseline can neither carry these to a fresh environment nor schedule",
      "their removal. Adopting anyway would leave them here and nowhere else.",
      "",
      "Either restore the contribution to your config before baselining, or",
      "drop the elements from the database if they are no longer needed.",
    ];
  }
  if (result.kind === "companion-mismatch") {
    return [
      "Some translation tables hold columns this project no longer describes.",
      "",
      ...result.mismatches.map(m => `  ${m.table}: ${m.columns.join(", ")}`),
      "",
      "A baseline records where the schema starts, so it has to describe every",
      "column that is there. These have no field to say what they hold, and",
      "adopting without them would rebuild the table missing translations.",
      "",
      "Either restore the fields that keep them to your config, or adopt the",
      "tables as they stand with --adopt-unknown, which keeps every column and",
      "what it holds. Drop a column only once its content is no longer needed:",
      "dropping it deletes that text in every language.",
    ];
  }
  return [
    `This project already has a migration history (${result.snapshotName}).`,
    "Baselining again would give it a second starting point. Nothing was written.",
  ];
}

/**
 * The action of `nextly migrate:baseline`, loaded when it runs.
 */
export async function migrateBaselineAction(
  opts: BaselineOptions,
  command: Command
): Promise<void> {
  const globalOpts = command.parent?.opts() ?? {};
  const context = createContext(globalOpts);
  try {
    await runMigrateBaseline(
      {
        ...opts,
        // `nextly --config <path> migrate:baseline` is the documented
        // global form, and it puts the path only on the parent. Taking the
        // subcommand's alone would silently load the default config and
        // write the baseline against a different `migrationsDir`.
        config: opts.config ?? globalOpts.config,
        verbose: globalOpts.verbose,
        quiet: globalOpts.quiet,
        cwd: globalOpts.cwd,
      },
      context
    );
  } catch (error) {
    // Exit 2 for an edited applied file, 3 for one the folder lacks.
    exitWithError(context.logger, error, migrateExitCode(error));
  }
}
