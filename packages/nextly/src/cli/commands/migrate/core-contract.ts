/**
 * What the core pass of a migrate needs and answers (`MigrateCoreDeps`, `MigrateCoreResult`).
 */

import type { BusyTableRun } from "../../../domains/schema/busy-table/run-unit";
import type { ExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import type {
  planCoreDeletions,
  reconcileCore,
} from "../../../domains/schema/migrate/core-reconcile";
import type { DataLossConsent } from "../../../domains/schema/migrate/data-loss-consent";
import type { MigrationOrphanScope } from "../../../domains/schema/migrate/permission-orphans";
import type { PluginEntitySources } from "../../../domains/schema/migrate/plugin/plugin-collection-sources";
import type { PluginMigrationSet } from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import type { reconcileMigrationMetadata } from "../../../domains/schema/migrate/reconcile-metadata";
import type { RowBehindSource } from "../../../domains/schema/migrate/registry-writer";
import type { StopPointHook } from "../../../domains/schema/migrate/stop-points";
import type { EntitySettingsRecord } from "../../../domains/schema/migrate-create/entity-settings";
import type { withMigrateLock } from "../../../domains/schema/pipeline/locks";
import type { DeclaredSingle } from "../../../init/underscored-single-columns";
import type { CommandContext } from "../../context";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import type { DeclaredNames } from "../../utils/migration-discovery";

import type {
  assertAppliedFilesPresent,
  assertAppliedFilesUnchanged,
  markOldBuilderFiles,
  refuseUnrecognisedBuilderFiles,
} from "./app-history";
import type { refuseUnresolvedAppAttempts } from "./core-steps";
import type { runFileMigrations } from "./file-migrations";

/**
 * Non-exiting migrate core: runs Phase 1 (core reconcile) + Phase 2 (file
 * migrations) under the lock, and **throws** on failure (never `process.exit`).
 * Shared by the CLI `runMigrate` (which maps a throw → process.exit) and the
 * production run-on-boot hook (which catches → logs, never exits). The lock
 * `mode` is threaded so boot can run in "wait" mode. Seams are injectable for
 * tests.
 */
export interface MigrateCoreDeps {
  /**
   * The extension schema compiled from the caller's config, or `undefined`
   * when nothing declares one.
   *
   * REQUIRED, and passed rather than read from the process-wide active
   * schema: only a server boot publishes that, so the CLI saw none. The
   * plugin-table refusal then passed a plugin that ships no migrations, and
   * no element ownership was recorded — a run that reported success while
   * skipping exactly what those checks protect. Required so a new entry point
   * cannot forget it; compile with `compileExtensionSchema`.
   */
  extensionSchema: ExtensionSchema | undefined;
  /**
   * Plugin ids that ship migration modules.
   *
   * A plugin here is applied by the plugin phase; one declaring tables and
   * absent from this set has no path to production and is refused.
   */
  pluginsWithMigrations?: ReadonlySet<string>;
  /**
   * The migration modules to run, in resolver order. Phase 1.5 applies them
   * between the core reconcile and the app's files; the first failure stops
   * the run. Omitted by callers with no plugin migrations to run.
   */
  pluginMigrationSets?: readonly PluginMigrationSet[];
  /**
   * Every plugin the configuration declares, a plugin shipping no modules
   * included (`pluginMigrationArgs`), so the history check finds a module
   * the ledger records applied for a plugin whose list has since emptied.
   */
  declaredPlugins?: ReadonlySet<string>;
  /**
   * The migration modules of each plugin's optional part that the app does not
   * list it for, by plugin (`pluginMigrationArgs`): recorded applied where the
   * part was on before, and not missing.
   */
  leftOutModules?: ReadonlyMap<string, readonly string[]>;
  /**
   * Record "removed from code, data kept" for each plugin the database records and
   * `declaredPlugins` no longer lists (`recorded-plugins.ts`), once the run has applied. Set by the
   * `nextly migrate` command; a start's migrations leave the record to it.
   */
  recordRemovedPlugins?: boolean;
  /**
   * The applied plugin modules the ledger records, by ledger key. Injected
   * for tests; the default reads the ledger (`appliedPluginModules`).
   */
  appliedPluginModulesFn?: () => Promise<ReadonlyMap<string, string | null>>;
  /**
   * The database's enabled DDL event triggers, named beside the deletions a
   * run asks consent for (`eventTriggerNotice`). Injected for tests; the
   * default reads the catalog (`readDdlEventTriggers`).
   */
  readEventTriggersFn?: () => Promise<readonly string[]>;
  dialect: SupportedDialect;
  db: unknown;
  adapter: CLIDatabaseAdapter;
  migrationsDir: string;
  logger: CommandContext["logger"];
  /**
   * What a held schema lock does to this run: `wait` (the default) waits about a minute and then
   * stops naming the holder; `fail-fast` stops at once.
   */
  lockMode?: "fail-fast" | "wait";
  /**
   * How an app file's or a plugin module's statements wait for a busy table: the bounds, and
   * where each try's notice goes. The plugin phase reads it from the same deps, so the boot and
   * `nextly migrate` give both streams one bound. Absent, a unit runs in one try with no bound of
   * its own, as before.
   */
  busyTable?: Omit<BusyTableRun, "appliedBefore">;
  /** The schema lock's lease, in seconds (`db.migrateLockTtlSeconds`). */
  ttlSeconds?: number;
  /** How long `wait` waits for a held lock, in milliseconds. Default about a minute. */
  lockWaitMs?: number;
  /**
   * What holds the lock while this runs, as the refusal another run prints names it. Default
   * `nextly migrate`; the boot migrate step names itself.
   */
  lockCommand?: string;
  /**
   * Release the lock on an interrupt. Asked for by the command, whose interrupt ends the process.
   * Off by default, for the boot migrate step, production or development: it runs inside a server
   * whose shutdown may let the work run on, so it leaves the lock to lapse instead.
   */
  lockReleaseOnInterrupt?: boolean;
  isSettled?: () => Promise<boolean>;
  allowDestructive?: boolean;
  /** NEXTLY_DROP_RETIRED_AUTH_TABLES=1: drop the retired auth tables. */
  dropRetiredAuthTables?: boolean;
  /**
   * NEXTLY_DROP_NONEMPTY_RETIRED=1: also drop a retired table holding rows.
   *
   * Read at the CLI edge and threaded, like `allowDestructive`, rather than
   * read here — a core that consults the environment cannot be tested for the
   * other answer.
   */
  allowDropNonEmptyRetired?: boolean;
  ensureLedger?: () => Promise<void>;
  step?: number;
  reconcileCoreFn?: typeof reconcileCore;
  /**
   * What the core upgrade would delete, read before the run's consent is
   * judged (`judgeFileDeletions`); injected for tests (`planCoreDeletions`).
   */
  planCoreDeletionsFn?: typeof planCoreDeletions;
  runFileMigrationsFn?: typeof runFileMigrations;
  /**
   * The consent to the data the run's files delete (`judgeFileDeletions`).
   * Absent, it is read from the environment alone, as a boot reads it.
   */
  consent?: DataLossConsent;
  /** Whether a person is at a terminal to be asked; absent reads as no. */
  interactive?: boolean;
  /** Asks that person a yes-or-no question; only called when `interactive`. */
  askToDelete?: (question: string) => Promise<boolean>;
  /** The unresolved-attempt refusal; injected for tests (`refuseUnresolvedAppAttempts`). */
  refuseUnresolvedAttemptsFn?: typeof refuseUnresolvedAppAttempts;
  /** The applied-file checksum check; injected for tests (`assertAppliedFilesUnchanged`). */
  assertAppliedFilesUnchangedFn?: typeof assertAppliedFilesUnchanged;
  /** The old Builder files' marks; injected for tests (`markOldBuilderFiles`). */
  markOldBuilderFilesFn?: typeof markOldBuilderFiles;
  /** Injected for tests; the default is `assertAppliedFilesPresent`. */
  assertAppliedFilesPresentFn?: typeof assertAppliedFilesPresent;
  /** Junction tables the config names outright; see `runFileMigrations`. */
  knownJunctions?: ReadonlySet<string>;
  /** What the declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /**
   * The Singles the configuration declares. A pending file's drop of one's column an earlier
   * release made under the wrong name is listed, and refused, with why (`strandedDropReason`).
   * Absent, every drop is listed as it is.
   */
  declaredSingles?: readonly DeclaredSingle[];
  /**
   * The database's default language, which a file's answers are judged against
   * (`refuseAnswersInAnotherLanguage`). Absent, the one Settings stores, or the implicit one.
   */
  defaultLanguage?: () => Promise<string>;
  withLock?: typeof withMigrateLock;
  /** Seam for tests; defaults to the real metadata reconciliation. */
  reconcileMetadataFn?: typeof reconcileMigrationMetadata;
  /**
   * For tests: called at each named point the run reaches (`stop-points.ts`): before and after
   * each statement of a file, once a file is recorded applied, as a dropped entity's registry row
   * goes, once the registry write commits, and as what a dropped entity left goes. One that throws
   * fails the run there.
   */
  stopAt?: StopPointHook;
  /**
   * Called before the first plugin migration module or app migration file
   * applies, every refusal of it passed: where the upgrade starts changing the
   * database through its files. The upgrade's activity run keeps its marker
   * from here, so a run that dies part-way is recorded as stopped, and a run
   * refused earlier, or with nothing to apply, writes nothing for it. Called
   * again before each later one; only the first call does anything.
   */
  beforeFirstFile?: () => Promise<void>;
  /**
   * What the run does with the registry rows the migrations record:
   * `write` (the default, for `nextly migrate` and the production boot
   * step) brings each to the newest applied snapshot; `insert-missing`
   * only inserts absent ones, for the development boot, whose start keeps
   * the rows in step with the code as it is edited.
   */
  registryRows?: "write" | "insert-missing";
  /**
   * Each plugin-contributed entity's origin, `plugin:<name>`, for a
   * registry row the run creates (`pluginMigrationArgs`).
   */
  entitySources?: PluginEntitySources;
  /**
   * Makes every field group's table addressable before a deleted entity's
   * leftovers are removed. Handed by `deployStepDeps` to the command and to the
   * migrations at start alike, since both run while the adapter resolves
   * Nextly's own tables alone: a production start migrates before it registers
   * any other. A development start's adapter resolves them already.
   */
  prepareLeftoverTables?: () => Promise<void>;
  /**
   * Judge, with the run's other deletions, the translations tables deleted
   * entities left standing (`leftoverTranslationsTables`), and drop the ones
   * the consent covers once their entity's rows go. Set by the command; a
   * development start leaves them, so it never asks about them.
   */
  judgeLeftoverTranslations?: boolean;
  /**
   * Say before the run what its migrations are to delete, and once it has
   * ended what the database shows this run deleted, what is still there and
   * what could not be checked: nothing another run deleted meanwhile. Set by
   * the migrations at start, whose log is all an operator has to go by; the
   * command says as it goes and keeps its own words.
   */
  tellDeletionsAfter?: boolean;
  /**
   * Seam for tests; defaults to recording and retiring element owner rows
   * against the database.
   */
  syncElementOwnersFn?: (deps: MigrateCoreDeps) => Promise<void>;
  /**
   * Seam for tests; defaults to adding the per-document columns each content table lacks
   * (`addDocumentColumns`).
   */
  documentColumnsFn?: (deps: MigrateCoreDeps) => Promise<void>;
  /**
   * Runs inside the lock once the migration files have applied and before their metadata is
   * recorded (Phase 3). A throw stops the run there: the files that ran stay applied and in the
   * ledger, and the registry keeps the definitions it had, so the next run judges the same change
   * again. `nextly migrate` refuses here a translations column that cannot hold a field the config
   * newly translates.
   */
  beforeMetadata?: () => Promise<void>;
  /**
   * Phase 4: adds the missing permissions and declared roles and sets the preset roles' grants
   * (`seedPermissionsRolesAndPresets`). Runs inside the lock, after Phase 3 has written the
   * registry rows the entities' permissions are read from. A throw fails the run; the files and
   * rows stay, and the next run, which writes only what differs, completes it. `nextly migrate`
   * passes it; absent, the run leaves permissions, roles and grants to whoever else writes them.
   */
  seedPermissions?: () => Promise<void>;
  /**
   * Marks orphaned, under the lock, what an applied app migration's snapshot no longer declares
   * for the owners it speaks for, and clears the mark of what it declares again
   * (`permission-orphans.ts`, `PermissionSeedService.markOrphanedPermissions`). Called as each
   * migration whose snapshot declares permissions applies, never at a start. `nextly migrate`
   * passes it; absent (the boot paths), no applied migration changes an orphan mark.
   */
  markOrphanedPermissions?: (
    scope: MigrationOrphanScope,
    migration: string
  ) => Promise<void>;
  /**
   * The database's first run on this release (`first-run.ts`): with it, a run that finds no
   * registry record writes it once, with the registry baseline where its point has no registry
   * metadata, in the transaction that writes what it says was written. `configurationRows` is the
   * registry rows the running configuration declares (`configurationRegistryRows`), written only
   * where no app migration carries the metadata. `nextly migrate` passes it; absent (the boot
   * paths), no record is written, and only the refusal of a migration without the metadata
   * ordered after one with it applies.
   */
  firstRun?: { configurationRows: () => EntitySettingsRecord };
  /**
   * Refuse, before anything changes, a pending file with a Schema Builder
   * name and no snapshot that is not recognised as an earlier Builder's
   * (`refuseUnrecognisedBuilderFiles`), rather than run it as written.
   *
   * `nextly migrate` and the production boot pass it. Off by default because
   * the development boot runs this core too, over the files the Builder
   * writes into the project as it saves: there the Builder has already made
   * the change.
   */
  refuseUnrecognisedBuilderFiles?: boolean;
  /** The unrecognised-file refusal; injected for tests (`refuseUnrecognisedBuilderFiles`). */
  refuseUnrecognisedBuilderFilesFn?: typeof refuseUnrecognisedBuilderFiles;
  /**
   * Refuse, reading only, a configuration that holds a change no migration
   * records (`refuse-unwritten-changes.ts`): asked after the history checks,
   * so a folder that is itself wrong is named first, and before the lock and
   * anything else changes the database.
   *
   * `nextly migrate` and the production boot pass it. The development boot
   * does not: there the configuration is ahead of the migrations by design,
   * and its own push brings the database to it.
   */
  refuseUnwrittenChanges?: () => Promise<void>;
  /**
   * Asked under the lock, before anything changes the database: a Builder save left part-way
   * refuses the run (`refuseWhileSaveInProgress`). `nextly migrate` passes it with the saves its
   * own settle left pending, whose files the run applies; a production start passes it alone.
   * Not passed, nothing is asked.
   */
  recheckSaveRecords?: () => Promise<void>;
  /**
   * Refuse, reading only, a database that lacks a table or column the newest
   * applied app snapshot records (`database-behind-migrations.ts`), naming
   * each with the migration that last created it: before the lock, and again
   * under it before Phase 1.
   *
   * `nextly migrate` and the production boot pass it. The development boot
   * does not: its push makes the database match the configuration.
   */
  refuseDatabaseBehind?: boolean;
}

export interface MigrateCoreResult {
  applied: number;
  /**
   * Plugin migration modules this run recorded as applied — run, or adopted
   * because the database already stood at their result, as an adopted app
   * file counts in `applied`. Kept apart from `applied`, which counts the
   * app's migration files, so "nothing to migrate" is said only when neither
   * stream recorded anything; a `--step` spent on an adoption is a run that
   * did something.
   */
  pluginModulesApplied: number;
  coreChanged: boolean;
  /**
   * Whether the migration body actually RAN.
   *
   * `false` only in `"wait"` mode, where the lock stayed held past the wait
   * deadline. `applied` is 0 in that case and so is it on an up-to-date
   * database — the two are indistinguishable without this flag, which is how
   * production boot came to log `Boot migrations complete (0 applied)` for
   * migrations that never started.
   */
  ran: boolean;
  /**
   * Registry rows this run brought into agreement with the tables.
   *
   * Reported so a caller can say what happened rather than implying it from
   * `applied`, which counts migration FILES: a run can apply no files and still
   * record a row whose table landed on a previous one.
   */
  metadata: {
    collectionsRegistered: number;
    singlesRegistered: number;
    fieldGroupsRegistered: number;
    rowsNotWritten: string[];
    rowsRemoved: string[];
    /** Rows no migration of this run changed, set back to the newest applied one. */
    rowsSetBack?: RowBehindSource[];
    leftoversRemoved: string[];
    /** The dropped entities whose leftovers this run could not remove, owed to the next run. */
    leftoversLeft?: string[];
    marked: number;
    stillPending: number;
    awaitingMigration: number;
    unscopedMigrations: string[];
    unreadable: string[];
  };
}
