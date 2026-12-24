/**
 * Migrate Command
 *
 * Implements the `nextly migrate` command for running pending database migrations.
 *
 * **Runtime restriction (F11):** This module is CLI-only. Do NOT
 * import it from runtime code (init/, route-handler/, dispatcher/, api/,
 * actions/, direct-api/, routeHandler.ts, next.ts). The deployed
 * Next.js app must not perform schema migrations at boot. Enforced by
 * ESLint (`no-restricted-imports`); see
 * docs/guides/production-migrations.mdx for the deploy-time CLI patterns.
 *
 * @module cli/commands/migrate
 * @since 1.0.0
 *
 * @example
 * ```bash
 * # Run all pending migrations
 * nextly migrate
 *
 * # Preview migrations without executing (dry run)
 * nextly migrate --dry-run
 *
 * # Run only the next 2 migrations
 * nextly migrate --step 2
 *
 * # Custom config path
 * nextly migrate --config ./custom/nextly.config.ts
 * ```
 */

import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../../di/container";
import {
  appliedFilesOf,
  databaseUpgradeRun,
} from "../../domains/audit/system-run";
import {
  storageNamesFor,
  type FieldGroupNaming,
} from "../../domains/field-groups/services/field-group-storage-names";
import { registerComponentSchemas } from "../../domains/field-groups/services/register-field-group-schemas";
import { resolveRegistryNameFromCatalog } from "../../domains/field-groups/storage/resolve-storage-names";
import {
  answerLanguageRefusals,
  recordedAnswerLanguage,
  refuseAnswersInAnotherLanguage,
} from "../../domains/i18n/migration/answer-language";
import {
  isLocalizationIntentRefusal,
  parseLocalizationIntent,
  type LocalizationMigrationIntent,
} from "../../domains/i18n/migration/migration-intent";
import { refuseMigrationFilesLosingDefinition } from "../../domains/i18n/migration/move-keeps-definition";
import { sharedFileRecoveryAdvice } from "../../domains/i18n/migration/plan-field-leaves-migration";
import {
  filesWithinStep,
  stepContinuedNotice,
} from "../../domains/i18n/migration/step-windows";
import { siteDefaultLanguage } from "../../domains/i18n/migration/transition-recorder";
import { appDatabaseIdentity } from "../../domains/schema/builder-save/saved-database";
import {
  recheckBeforeFiles,
  settleAfterMigrate,
  settleBeforeMigrate,
} from "../../domains/schema/builder-save/settle-at-migrate";
import { busyTableBounds } from "../../domains/schema/busy-table/bounds";
import {
  runUnitInTries,
  type BusyTableRun,
} from "../../domains/schema/busy-table/run-unit";
import { boundedStopRecord } from "../../domains/schema/busy-table/stopped-record";
import { isPluginLedgerRow } from "../../domains/schema/events/ledger-scope";
import { detectLegacyBookkeeping } from "../../domains/schema/events/legacy-detection";
import {
  removedOnPurpose,
  standingsByFilename,
} from "../../domains/schema/events/migration-state";
import { ensureSchemaEventsTable } from "../../domains/schema/events/schema-events-ddl";
import {
  SchemaEventsRepository,
  type SchemaEventRow,
} from "../../domains/schema/events/schema-events-repository";
import { configuredPluginNames } from "../../domains/schema/extension/active-schema";
import type {
  ExtensionSchema,
  ServerConstructCapabilities,
} from "../../domains/schema/extension/build-extension-schema";
import { overriddenColumns } from "../../domains/schema/extension/entity-contributions";
import { compileExtensionSchema } from "../../domains/schema/extension/publish";
import {
  appliedChecksums,
  checksumOf,
} from "../../domains/schema/migrate/applied-checksums";
import { canPrompt } from "../../domains/schema/migrate/can-prompt";
import { seedAccessOnCommandConnection } from "../../domains/schema/migrate/command-access";
import {
  checkCompanionFiles,
  judgeCompanionFiles,
  warnOfSnapshotlessFile,
} from "../../domains/schema/migrate/companion-drift";
import {
  planCoreDeletions,
  planCoreReconcile,
  reconcileCore,
} from "../../domains/schema/migrate/core-reconcile";
import {
  consentToCover,
  countDeletions,
  describeDeletion,
  resolveDataLossConsent,
  type DataLossConsent,
  type Deletion,
} from "../../domains/schema/migrate/data-loss-consent";
import {
  appliedPluginSnapshots,
  appliedSnapshotsOf,
  databaseBehindError,
  missingFromDatabase,
  type AppliedSnapshot,
  type MissingFromDatabase,
} from "../../domains/schema/migrate/database-behind-migrations";
import {
  deployStepDeps,
  recordedBeforeTheRun,
  serviceLoggerOf,
} from "../../domains/schema/migrate/deploy-step-deps";
import { addDocumentColumns } from "../../domains/schema/migrate/document-columns";
import {
  assertNotPartiallyApplied,
  applyFailedError,
  reconcileFile,
  runRecordedAttempt,
  snapshotsEquivalent,
} from "../../domains/schema/migrate/drift-reconcile";
import {
  leftoverTranslationsTables,
  type LeftoverTranslations,
} from "../../domains/schema/migrate/dropped-entity-leftovers";
import { readCoveredEntities } from "../../domains/schema/migrate/entity-coverage";
import {
  retiredByRun,
  withEntityCoverage,
} from "../../domains/schema/migrate/entity-shared-rows";
import {
  isFieldGroupTransition,
  type PendingFieldGroupFile,
  refuseFieldGroupTransitionOnLegacy,
  refuseMovedStorageBehindLegacyHistory,
  refuseTypeColumnsHistoryDoesNotRecord,
  underDatabaseFieldGroupNames,
} from "../../domains/schema/migrate/field-group-history";
import {
  readDeletionFacts,
  runDeletions,
  runStatements,
  tablesLeftDropped,
} from "../../domains/schema/migrate/file-deletions";
import {
  configurationRowsMessage,
  declaredRowCount,
  firstRunOf,
  pointCarriesMetadata,
  refuseMigrationsWithoutMetadata,
  snapshotMetadataOf,
  type AppMigrationStanding,
  type FirstRun,
} from "../../domains/schema/migrate/first-run";
import { refuseForkedHistory } from "../../domains/schema/migrate/history-line";
import {
  outsideTransactionNotice,
  runMigrationStatements,
  type MigrationUnit,
} from "../../domains/schema/migrate/migration-transaction";
import {
  isNewDatabaseHistoryUnreadable,
  newDatabaseFieldGroupNaming,
} from "../../domains/schema/migrate/new-database-naming";
import {
  markedFileChange,
  readOldBuilderLedger,
  withOldBuilderMarks,
  type ChangedOldBuilderFile,
  type OldBuilderLedger,
} from "../../domains/schema/migrate/old-builder-ledger";
import {
  orphanScopeOf,
  type MigrationOrphanScope,
} from "../../domains/schema/migrate/permission-orphans";
import type { PluginEntitySources } from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import {
  assertPluginHistories,
  assertPluginListsSound,
} from "../../domains/schema/migrate/plugin/plugin-history";
import {
  pluginModuleStatements,
  type PluginMigration,
} from "../../domains/schema/migrate/plugin/plugin-migration";
import { pluginSchemaVersionFromLedger } from "../../domains/schema/migrate/plugin/plugin-schema-version";
import {
  appliedPluginShas,
  moduleTargetTables,
  pendingPluginModules,
  pluginMigrationArgs,
  previewPluginMigrations,
  runPluginMigrations,
  type PluginMigrationRunResult,
  type PluginMigrationSet,
  type PluginModulePreview,
} from "../../domains/schema/migrate/plugin/run-plugin-migrations";
import { readUnchanged } from "../../domains/schema/migrate/read-unchanged";
import {
  asServiceLogger,
  deletionEventsOfRetiredDocuments,
  finishOwedRetirements,
  leftoverPermissionsOf,
  keptDespiteItsDrop,
  reconcileMigrationMetadata,
  settleRetiredDocumentEvents,
  unheldWhileDropped,
} from "../../domains/schema/migrate/reconcile-metadata";
import { refuseUnwrittenChanges } from "../../domains/schema/migrate/refuse-unwritten-changes";
import {
  findRegistryDisagreements,
  migrationsToCompare,
  registryDisagreementLines,
} from "../../domains/schema/migrate/registry-consistency";
import {
  readRegistryRecord,
  storeRegistryRecord,
  takeOwnedPermissions,
  takeRegistryBaseline,
  type RegistryRecord,
} from "../../domains/schema/migrate/registry-record";
import { readRegistrySource } from "../../domains/schema/migrate/registry-source";
import { typeChangedRowsWriter } from "../../domains/schema/migrate/registry-writer";
import {
  refuseRenamesOntoTakenTargets,
  renamesOntoTakenTargets,
  type SchemaShape,
} from "../../domains/schema/migrate/rename-preflight";
import {
  previewRequiredColumns,
  refuseRequiredColumnsOverNulls,
} from "../../domains/schema/migrate/required-column-guard";
import { resolveDeclaredSchema } from "../../domains/schema/migrate/resolved-schema";
import type { RetirementContext } from "../../domains/schema/migrate/retired-documents";
import {
  droppedRegisteredEntities,
  fileRetirements,
  type Retirements,
  unsettledRetirement,
} from "../../domains/schema/migrate/retired-entities";
import {
  constructsAdded,
  refuseUnitTheServerCannotHold,
} from "../../domains/schema/migrate/server-constructs";
import {
  danglingOnAddedKeys,
  proveStatements,
} from "../../domains/schema/migrate/snapshot-proof";
import {
  assertRunnableStatements,
  marksNoTransaction,
  splitSqlStatements,
  statementRefusals,
} from "../../domains/schema/migrate/split-sql";
import { parseSqlSections } from "../../domains/schema/migrate/sql-sections";
import { danglingReferences } from "../../domains/schema/migrate/sqlite-foreign-keys";
import { readLiveSchema } from "../../domains/schema/migrate/statement-judgement";
import {
  endsTheRun,
  isStoppedAtPoint,
  reachStopPoint,
  withStopPoints,
  type StopPointHook,
} from "../../domains/schema/migrate/stop-points";
import {
  adoptUniqueIndexesAlreadyThere,
  type AdoptedUniqueIndex,
  refuseUniqueIndexesOverRepeats,
  withoutAdoptedIndexes,
} from "../../domains/schema/migrate/unique-column-guard";
import { refuseUnresolvedAttempts } from "../../domains/schema/migrate/unresolved-attempt";
import {
  coreTableNames,
  mergeContributions,
  narrowToContributions,
} from "../../domains/schema/migrate-create/app-stream";
import type {
  EntitySettingsRecord,
  SettingsEntityKind,
} from "../../domains/schema/migrate-create/entity-settings";
import {
  ENTITY_HEADER_GUIDANCE,
  parseEntityHeaders,
} from "../../domains/schema/migrate-create/format-file";
import {
  EMPTY_SNAPSHOT,
  isOlderFormatSnapshot,
  parseSnapshotFile,
  snapshotFieldGroupNaming,
  snapshotRecordsFieldGroups,
  type SnapshotFile,
} from "../../domains/schema/migrate-create/snapshot-io";
import {
  assertNoForeignDrops,
  readLiveColumns,
  readLiveElements,
  readLiveIndexTables,
  readLiveTables,
  tablesDroppedIn,
} from "../../domains/schema/ownership/drop-guard";
import { fileDeletionsNamingGoingIndexes } from "../../domains/schema/ownership/going-index-consent";
import {
  isGeneratedText,
  runFileHistories,
} from "../../domains/schema/ownership/going-indexes";
import type { ContributedElement } from "../../domains/schema/ownership/kept-elements";
import {
  carriedByPlugin,
  createOwnerRegistry,
  ownerRecordKey,
  type OwnerRecord,
} from "../../domains/schema/ownership/owner-registry";
import { withoutRecordedPluginElements } from "../../domains/schema/ownership/recorded-drift";
import type { KeptPluginElement } from "../../domains/schema/ownership/recorded-plugins";
import {
  readingOthersElements,
  refuseRunRemovingOthersElements,
  removedElementsSourcesOn,
} from "../../domains/schema/ownership/removed-elements";
import { SchemaOwnersRepository } from "../../domains/schema/ownership/schema-owners-repository";
import {
  introspectLiveSnapshot,
  liveColumnNames,
} from "../../domains/schema/pipeline/diff/introspect-live";
import type {
  ContributedElements,
  NextlySchemaSnapshot,
} from "../../domains/schema/pipeline/diff/types";
import { readDdlEventTriggers } from "../../domains/schema/pipeline/live-table-facts";
import {
  forceUnlock,
  withMigrateLock,
} from "../../domains/schema/pipeline/locks";
import { snapshotComparableTables } from "../../domains/schema/pipeline/managed-tables";
import {
  assertSchemaLockHeld,
  isSchemaLockLost,
  lostLockError,
  markedForSchemaLock,
} from "../../domains/schema/pipeline/schema-lock";
import {
  appliedAppMigrations,
  newestAppliedAppMigration,
  writeRegistryRows,
} from "../../domains/schema/schema-version";
import { elementNameKey } from "../../domains/schema/utils/resolve-catalog-name";
import {
  fileTypeChangeRefusals,
  fileTypeChangesOf,
  refuseFileTypeChanges,
} from "../../domains/schema/value-conversion/type-change/file-type-changes";
import { provisionUserFieldStorage } from "../../domains/users/services/provision-user-field-storage";
import { UserExtSchemaService } from "../../domains/users/services/user-ext-schema-service";
import { UserFieldDefinitionService } from "../../domains/users/services/user-field-definition-service";
import { NextlyError, describeError } from "../../errors";
import {
  type DeclaredSingle,
  strandedDropReason,
} from "../../init/underscored-single-columns";
import { configWatchAllowed } from "../../runtime/hmr-listener";
import { getCoreTableNames } from "../../schemas/core-schema";
import type { UserConfig } from "../../users/config/types";
import { busyTableNotices } from "../busy-table-options";
import type { CommandContext } from "../context";
import { reportDryRun } from "../dry-run";
import { CliError, exitWithError } from "../errors";
import { runPersonRef } from "../local-owner/setup-only";
import {
  openCommandAdapter,
  getDialectDisplayName,
  type CLIDatabaseAdapter,
  type SupportedDialect,
} from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import {
  askToDeleteInTerminal,
  deletionSource,
  eventTriggerNotice,
  judgeRunDeletions,
  textDigest,
  type Agreement,
  type DeletionSource,
  readDataLossConsent,
  type AcceptDataLossOption,
} from "../utils/data-loss-consent";
import { formatDuration, formatCount, type Logger } from "../utils/logger";
import {
  migrationFilesInRunOrder,
  builderMigrationRemedy,
  oldBuilderFileLine,
  partialBuilderFileLacks,
  readMigrationFolder,
  type DeclaredNames,
} from "../utils/migration-discovery";
import { installRegistryResolver } from "../utils/registry-resolver";

import {
  plainTextPasswordCleanup,
  plainTextPasswordNotice,
} from "./clear-plaintext-passwords";
import { runPluginsOnMigrate } from "./migrate-hooks";
import {
  appliedBeforeDataSteps,
  EARLIER_RECORDS_MOVED,
  storedDataOfRun,
} from "./stored-data-of-run";
import {
  CORE_UPGRADE_LABEL,
  coreUpgradeSource,
  judgeCoreDeletions,
} from "./upgrade-steps/core-upgrade-consent";
import { upgradeSiteOf } from "./upgrade-steps/localisation-site";
// Re-exported for the callers that import it from this command. Other
// commands import it from cli/utils, which does not pull this one in.
export { installRegistryResolver };

/**
 * Options specific to the migrate command
 */
export interface MigrateCommandOptions {
  /**
   * Show what would be migrated without executing; unset means a real run.
   */
  dryRun?: boolean;

  /**
   * Run only N migrations.
   */
  step?: number;

  /**
   * Clear a stale migrate lock before running (e.g. left by a crashed run).
   * @default false
   */
  forceUnlock?: boolean;

  /**
   * One try's bound for a busy table, in whole seconds, as typed (`--lock-timeout`); checked with
   * the total before anything changes (`busyTableBounds`).
   */
  lockTimeout?: string;

  /** Every try's bound together, in whole seconds, as typed (`--lock-timeout-total`). */
  lockTimeoutTotal?: string;

  /**
   * Copy existing content into the translation tables of localized entities that carry no record
   * of ever having transitioned.
   *
   * Opt-in, and it has to be. An entity with no record is either an install that enabled
   * localization before Nextly began recording transitions, or one that has been localized since
   * birth and owes nothing — and nothing on disk tells the two apart. That is the same conclusion
   * this whole mechanism rests on: which language existing values are in cannot be recovered by
   * looking at them, which is why it is recorded rather than inferred. Guessing here would
   * manufacture a default-locale translation for every entry, including ones deliberately authored
   * in another language only.
   *
   * Running it is the operator supplying the one missing fact: that their main tables hold content
   * in the configured default locale. Rows that already have a translation in that locale are left
   * alone, so it is safe to repeat and cannot overwrite a real translation.
   *
   * @default false
   */
  repairLocalization?: boolean;

  /**
   * The operator's statement that the database is backed up
   * (`--backup-confirmed`). Read only where an earlier release left work on
   * the database: its migration records, which the run moves into
   * `nextly_schema_events`, and data it stored, which the run brings up to
   * date once its migrations have applied. Each is done once this is given,
   * or once a person at a terminal says yes.
   * @default false
   */
  backupConfirmed?: boolean;

  /**
   * Consent to the data a migration file deletes: alone, every deletion of
   * the run; with tables and `table.column` pairs, only those
   * (`--accept-data-loss=posts,pages.summary`). Same as
   * `NEXTLY_ACCEPT_DATA_LOSS`.
   */
  acceptDataLoss?: AcceptDataLossOption;
}

/**
 * Combined options (global + command-specific)
 */
interface ResolvedMigrateOptions extends MigrateCommandOptions {
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
  /**
   * Throw a failure instead of ending the process with it, for a command that
   * runs `nextly migrate` inside work of its own: `migrate:fresh` holds the
   * schema lock around it and must release the lock before it exits. The
   * caller ends the command with the error, through `exitWithError`.
   */
  throwOnFailure?: boolean;
}

/**
 * Migration source type
 */
type MigrationSource = "core" | "app";

/**
 * Parsed migration file data
 */
interface ParsedMigration {
  /** Migration file name (without extension) */
  name: string;
  /** Full file path */
  filePath: string;
  /** UP SQL statements */
  upSql: string;
  /** DOWN SQL statements */
  downSql: string;
  /** SHA-256 checksum of file content */
  checksum: string;
  /** The file's whole text, as read */
  content: string;
  /** Original checksum from file header (if present) */
  originalChecksum?: string;
  /** Collection slugs (if present in file header) */
  collections: string[];
  /** Single slugs (if present in file header) */
  singles: string[];
  /** Component slugs (if present in file header) */
  components: string[];
  /**
   * What a companion migration declares it is FOR, when it declares anything.
   *
   * Undefined for ordinary migrations and for companion files written before the field existed;
   * both apply verbatim, which is what they have always done.
   */
  localization?: LocalizationMigrationIntent;
  /** The language its header records for its answers (`recordedAnswerLanguage`), where it does. */
  answersIn?: string;
  /** Timestamp extracted from filename */
  timestamp: string;
  /** Source of the migration (core bundled or app) */
  source: MigrationSource;
  /**
   * False when the file's first line is `-- nextly:no-transaction`: its UP
   * and DOWN run outside a transaction, statement by statement.
   */
  transaction: boolean;
}

/** The busy-table bounds a run's options and the environment give (`busyTableBounds`). */
function busyTableBoundsOf(
  options: Pick<MigrateCommandOptions, "lockTimeout" | "lockTimeoutTotal">
): ReturnType<typeof busyTableBounds> {
  return busyTableBounds({
    flags: {
      lockTimeout: options.lockTimeout,
      lockTimeoutTotal: options.lockTimeoutTotal,
    },
    env: process.env,
  });
}

/**
 * The plugins' `onMigrate` (`migrate-hooks`), handed what this run loaded and
 * opened: the config as written for their boot, and the database's record
 * of which plugins are installed. Answers the failure the run ends with.
 */
async function pluginsOnMigrateStep(args: {
  configResult: Awaited<ReturnType<typeof loadConfig>>;
  adapter: DrizzleAdapter;
  db: ReturnType<DrizzleAdapter["getDrizzle"]>;
  dialect: SupportedDialect;
  logger: CommandContext["logger"];
  applied: number;
}): Promise<NextlyError | null> {
  const { configResult, db, dialect } = args;
  return runPluginsOnMigrate({
    plugins: configResult.config.plugins ?? [],
    applied: args.applied,
    boot: {
      appConfig: configResult.appConfig,
      pluginConsent: configResult.pluginConsent,
      adapter: args.adapter,
      logger: args.logger,
      projectRoot: configResult.projectRoot,
    },
    lifecycle: async () => {
      const { SchemaOwnersRepository: OwnersRepo } = await import(
        "../../domains/schema/ownership/schema-owners-repository"
      );
      const { readPluginLifecycle } = await import(
        "../../domains/schema/ownership/plugin-lifecycle-state"
      );
      return readPluginLifecycle(
        new SchemaEventsRepository(db, dialect),
        await new OwnersRepo(db, dialect).read()
      );
    },
    logger: args.logger,
  });
}

/**
 * End the run through `fail` with a failure kept until every other step has
 * run: a plugin's `onMigrate` that failed, or the data steps' backup refusal.
 * The schema the run applied stays applied, and running it again takes the
 * hook, or the steps, again.
 */
function endIfFailed(
  failure: NextlyError | null,
  fail: (error: unknown) => never
): void {
  if (failure !== null) fail(failure);
}

/** `read`'s value, or the run ended through `fail` with what it threw. */
function orFail<T>(read: () => T, fail: (error: unknown) => never): T {
  try {
    return read();
  } catch (error) {
    return fail(error);
  }
}

/** `work`, run the first time it is asked for and never again; later calls wait for that one run. */
function oncePerRun(work: () => Promise<void>): () => Promise<void> {
  let ran: Promise<void> | undefined;
  return () => (ran ??= work());
}

/** What a run says of itself before it connects: its configuration, its dialect, and a dry run. */
function announceRun(
  logger: CommandContext["logger"],
  configPath: string | undefined,
  dialect: SupportedDialect,
  dryRun: boolean | undefined
): void {
  if (configPath) {
    logger.success(`Loaded config from ${configPath}`);
  } else {
    logger.warn("No config file found, using defaults");
  }

  logger.keyValue("Dialect", getDialectDisplayName(dialect));

  if (dryRun) {
    logger.keyValue("Mode", "Dry Run (no changes will be made)");
  }
}

/**
 * Moves the migration records an earlier release kept in `nextly_migrations`
 * and `nextly_migration_journal` into `nextly_schema_events`, where the
 * database still has either table: under the schema lock, and once a backup
 * is confirmed by `--backup-confirmed` or a yes at a terminal
 * (`consolidateLegacyBookkeeping`). A database with neither is left alone,
 * whatever the flag says.
 *
 * Answers whether the run ends here (`ended`): true for a dry run on such a
 * database, which lists the move alone, since which files are pending is not
 * known until the records are moved; and whether this run moved them
 * (`moved`), which a refusal made after names as applied.
 */
async function moveEarlierRecords(args: {
  adapter: DrizzleAdapter;
  dialect: SupportedDialect;
  bounds: ReturnType<typeof busyTableBounds>;
  options: Pick<MigrateCommandOptions, "backupConfirmed" | "dryRun">;
  /** The run's `--force-unlock`, which clears a stale lock once in the whole run. */
  clearStaleLock: () => Promise<void>;
  /** The run's one backup question, whose yes holds for the rest of the run. */
  askBackedUp: () => Promise<boolean>;
  lockTtlSeconds: number | undefined;
  logger: CommandContext["logger"];
}): Promise<{ ended: boolean; moved: boolean }> {
  const { adapter, dialect, options, logger } = args;
  const legacy = await detectLegacyBookkeeping(adapter);
  if (!legacy.hasLegacy) return { ended: false, moved: false };
  // Loaded only for a database that needs it.
  const { consolidateLegacyBookkeeping, previewLegacyConsolidation } =
    await import("./legacy-bookkeeping");
  const backupConfirmed = options.backupConfirmed === true;
  if (options.dryRun) {
    const plan = await previewLegacyConsolidation({
      adapter,
      dialect,
      backupConfirmed,
      interactive: canPrompt(),
    });
    // No plan: another run moved the records meanwhile, and this dry run
    // goes on to list the pending migrations as on any database.
    if (plan === undefined) return { ended: false, moved: false };
    reportDryRun(logger, plan);
    return { ended: true, moved: false };
  }
  const moved = await consolidateLegacyBookkeeping({
    adapter,
    dialect,
    bounds: args.bounds,
    backupConfirmed,
    interactive: canPrompt(),
    askBackedUp: args.askBackedUp,
    // A stale lock is cleared before this lock, and not again in this run.
    beforeLock: args.clearStaleLock,
    lockTtlSeconds: args.lockTtlSeconds,
    log: message => logger.info(message),
    warn: message => logger.warn(message),
  });
  // Moved by this run only where its own consolidation made the move: another run may have moved
  // the records meanwhile, and then this one changed nothing.
  return { ended: false, moved };
}

/**
 * Execute the migrate command
 *
 * @param options - Combined global and command options
 * @param context - Command context with logger
 */
export async function runMigrate(
  options: ResolvedMigrateOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  const startTime = Date.now();

  logger.header("Migrate");

  // Every failure below ends here: the command's exit, or with
  // `throwOnFailure` a throw its caller ends the command with.
  // Annotated so the checker reads a call to it as ending the path.
  const fail: (error: unknown, status?: 1 | 2 | 3) => never = (
    error,
    status = 1
  ) => {
    if (options.throwOnFailure === true) throw error;
    return exitWithError(logger, error, status);
  };

  // The busy-table bounds are checked first, so a value outside its range is refused before
  // anything is read or changed.
  const bounds = orFail(() => busyTableBoundsOf(options), fail);

  logger.debug("Validating database environment...");
  let dbValidation: ReturnType<typeof databaseEnvOrThrow>;
  try {
    dbValidation = databaseEnvOrThrow();
  } catch (error) {
    fail(error);
  }

  const dialect = dbValidation.dialect;
  logger.debug(`Database dialect: ${dialect}`);

  logger.info("Loading configuration...");

  let configResult: Awaited<ReturnType<typeof loadConfig>>;
  try {
    configResult = await loadConfig({
      // Reads the app's entities: with no configuration file it refuses rather than act on none.
      missing: "refuse",
      configPath: options.config,
      cwd: options.cwd,
      debug: options.verbose,
    });
  } catch (error) {
    fail(error);
  }

  announceRun(logger, configResult.configPath, dialect, options.dryRun);

  logger.newline();
  logger.info(`Connecting to ${getDialectDisplayName(dialect)}...`);

  let adapter: CLIDatabaseAdapter;
  try {
    const opened = await openCommandAdapter(
      {
        dialect: dbValidation.dialect,
        databaseUrl: dbValidation.databaseUrl,
        logger: options.verbose ? logger : undefined,
        dryRun: options.dryRun,
      },
      logger
    );
    // A dry run whose database is not there has said so, and ends here.
    if (opened === undefined) return;
    adapter = opened;
    logger.success("Database connected");
  } catch (error) {
    fail(error);
  }

  installRegistryResolver(adapter as unknown as DrizzleAdapter);

  try {
    const db = (adapter as unknown as DrizzleAdapter).getDrizzle();
    const cwd = options.cwd ?? process.cwd();
    const appMigrationsDir = resolve(cwd, configResult.config.db.migrationsDir);

    // Config and the Builder manifest, merged as generation merges them. The
    // drift check needs the derived-table set, and assembling it here from the
    // config alone missed Builder entities and plugin extends.
    // Read again where the run's settle of a left Builder save changes the project (below).
    const resolveDeclared = () =>
      resolveDeclaredSchema({
        projectRoot: cwd,
        config: configResult.config,
        deferredExtends: configResult.deferredExtends,
      });
    let resolvedSchema = await resolveDeclared();

    // Phase 0: a database that still keeps its migration records the way an
    // earlier release did has them moved into `nextly_schema_events` first.
    // Before every check below, since each reads the run's history from the
    // events table. A dry run lists the move and ends here.
    // `--force-unlock` clears a stale lock once in a run: before the move's
    // lock where there are records to move, otherwise before the run's own.
    // Cleared a second time, it would take the lock from a run that took it
    // after the move let it go, and both would change the schema at once.
    const clearStaleLock = oncePerRun(() =>
      maybeForceUnlock(options, db, dialect)
    );
    // What the run does with data an earlier release stored, and its one
    // backup question, shared with the move below so nobody is asked twice.
    const storedData = storedDataOfRun({
      adapter: adapter as unknown as DrizzleAdapter,
      command: "nextly migrate",
      logger,
      backupConfirmed: options.backupConfirmed === true,
      lockTtlSeconds: configResult.config.db.migrateLockTtlSeconds,
      // The site the data steps bring an earlier release's content in step with.
      site: upgradeSiteOf(configResult.config),
    });

    const earlierRecords = await moveEarlierRecords({
      adapter: adapter as unknown as DrizzleAdapter,
      dialect,
      bounds,
      options,
      clearStaleLock,
      askBackedUp: storedData.askBackedUp,
      lockTtlSeconds: configResult.config.db.migrateLockTtlSeconds,
      logger,
    });
    if (earlierRecords.ended) return;

    // What the declared schema names, with the ledger's old Builder marks:
    // the one value every reader of the folder below reads it through.
    // `migrateCore` reads the marks again under the lock.
    const markedDeclared = async () =>
      (
        await withOldBuilderMarks({
          adapter,
          db,
          dialect,
          declared: {
            junctions: resolvedSchema.junctionsByEntity,
            tables: resolvedSchema.declaredTables,
          },
        })
      ).declared;
    let declared = await markedDeclared();

    const serverConstructs = (
      adapter as unknown as DrizzleAdapter
    ).getCapabilities();
    // Each field group's stored table and type column, so a contribution to a group is compiled,
    // and its ownership recorded, against the table the group is in: `fg_<slug>` on a site whose
    // field-group storage was migrated.
    const { declaredFieldGroupStorage } = await import(
      "../../domains/field-groups/services/field-group-stored-tables"
    );
    // A database this run sets up for the first time has no registry yet, and is set up on the
    // names its history keeps (`newDatabaseFieldGroupNaming`), so its groups compile on them.
    const fieldGroups = await declaredFieldGroupStorage(
      adapter as unknown as DrizzleAdapter,
      configResult.config.fieldGroups,
      // A newest snapshot that is no snapshot says no names here: the run's own reading of the
      // folder names the file and refuses it, before Phase 1 asks again.
      () =>
        newDatabaseFieldGroupNaming({
          adapter,
          migrationsDir: appMigrationsDir,
        }).catch((error: unknown) => {
          if (isNewDatabaseHistoryUnreadable(error)) return undefined;
          throw error;
        })
    );
    const extensionSchema = await compileExtensionSchema({
      ...(fieldGroups === undefined
        ? {}
        : {
            fieldGroupTables: fieldGroups.tables,
            fieldGroupTypeColumns: fieldGroups.typeColumns,
          }),
      dialect,
      plugins: configResult.config.plugins ?? [],
      config: configResult.config,
      // The connected server's limits: a declared check it will not enforce
      // or an expression index it cannot build is refused at the compile,
      // before any migration applies it.
      server: serverConstructs,
      logger: { warn: m => logger.warn(m) },
    });

    // The configuration holding a change no migration records ends the run, a dry run's too,
    // naming each one, before the lock or anything else changes the database: the run would
    // otherwise report a database as up to date that the configuration is ahead of.
    const refuseUnwritten = () =>
      refuseUnwrittenChanges({
        config: configResult.config,
        ...(configResult.deferredExtends === undefined
          ? {}
          : { deferredExtends: configResult.deferredExtends }),
        projectRoot: cwd,
        migrationsDir: appMigrationsDir,
        dialect,
        adapter: adapter as unknown as DrizzleAdapter,
        logger: {
          warn: m => logger.warn(m),
          error: m => logger.error(m),
          debug: m => logger.debug(m),
        },
      });

    // The run's own plan (`migrationsAhead`): whether a `--step` leaves migrations pending, and the
    // tables its migrations drop, whose rows the data steps never reach. Read before a dry run too,
    // so its preview leaves out what the run leaves out. A plan that cannot be read is taken as
    // leaving some pending, as `--step` always was, and as dropping nothing.
    const ahead = await migrationsAhead({
      adapter,
      db,
      dialect,
      migrationsDir: appMigrationsDir,
      logger,
      declared,
      pluginMigrationSets: (
        await pluginMigrationArgs(configResult.config.plugins ?? [])
      ).pluginMigrationSets,
      step: options.step,
    }).catch(() => undefined);

    if (options.dryRun) {
      try {
        await refuseUnwritten();
      } catch (error) {
        fail(error);
      }
      await previewMigrate({
        adapter,
        db,
        dialect,
        migrationsDir: appMigrationsDir,
        declared,
        plugins: configResult.config.plugins ?? [],
        step: options.step,
        logger,
        defaultLanguage: () =>
          siteDefaultLanguage(
            adapter as unknown as DrizzleAdapter,
            configResult.config
          ),
        serverConstructs,
        extensionSchema,
      });
      await storedData.preview(options.step !== undefined, ahead?.dropped);
      logger.success("Dry run complete (no changes made).");
      return;
    }

    // Data an earlier release stored is brought up to date once the
    // migrations have applied, and only with a backup confirmed: work whose
    // backup nobody confirmed is refused here, before anything changes.
    // A run whose `--step` takes every pending migration reaches the data steps as a run without
    // it does, so it is asked the same before its schema changes; only one that leaves some
    // pending leaves the steps to the run that finishes them (`ahead`, the run's own plan).
    const stepLeavesPending =
      options.step !== undefined && (ahead?.leavesPending ?? true);
    await storedData
      .confirmBeforeSchemaChanges(
        stepLeavesPending ? options.step : undefined,
        ahead?.dropped,
        earlierRecords.moved ? EARLIER_RECORDS_MOVED : undefined
      )
      .catch(fail);

    // The consent a deleting file needs, read from the flag and the environment before anything
    // below changes the project or the database: a value the command refuses ends the run here.
    const lineConsent = orFail(() => commandLineConsent(options, logger), fail);

    // Clear a stale lock first when --force-unlock is passed (e.g. left by a
    // crashed prior run), before the settle below takes the lock. Already
    // cleared where the run moved an earlier release's records, above.
    await clearStaleLock();

    // A Builder save left part-way is settled first, as a development start settles it: its
    // files recorded applied, or withdrawn with its definition put back, and one made outside
    // development judged by its files. What cannot be settled refuses the run before its first
    // file. A save left pending has its remaining files applied by this run.
    const saveSettle = {
      adapter: adapter as unknown as DrizzleAdapter,
      projectRoot: cwd,
      migrationsDir: appMigrationsDir,
      // The database this run reaches, so a marker of a save against another one stays. Named by
      // the app's URL, as the app named it when it recorded the save, though this run connects
      // over the direct URL where one is set.
      database: appDatabaseIdentity(configResult.config.db.postgres?.schema),
      // The run's busy-table bounds, from its flags, for the settle's lock too.
      busyBounds: bounds,
      ...(configResult.config.db.migrateLockTtlSeconds === undefined
        ? {}
        : { lockTtlSeconds: configResult.config.db.migrateLockTtlSeconds }),
      logger: {
        info: (m: string) => logger.info(m),
        warn: (m: string) => logger.warn(m),
      },
    };
    const leftSaves = await settleBeforeMigrate(saveSettle).catch(fail);
    // A settle that withdrew a save's files or put its definition back has changed what the
    // project declares: the run reads it again, as it now stands, before planning anything.
    if (leftSaves.changed) {
      resolvedSchema = await resolveDeclared();
      declared = await markedDeclared();
    }

    // The retired-table cleanup has flags of its own: removing those tables
    // and losing rows still in them are each a separate decision from
    // accepting a core schema change. Read here so all three live at one edge.
    const dropRetiredAuthTables = process.env.NEXTLY_DROP_RETIRED_AUTH_TABLES === "1"; // prettier-ignore
    const allowDropNonEmptyRetired = process.env.NEXTLY_DROP_NONEMPTY_RETIRED === "1"; // prettier-ignore

    const dz = adapter as unknown as DrizzleAdapter & {
      tableExists: (n: string) => Promise<boolean>;
    };

    // Every entity as the registry records it before any file applies, so the companion pass
    // after the migrations can tell a field this run newly translates from one translated before.
    const recordedBefore = await recordedBeforeTheRun(
      adapter as unknown as DrizzleAdapter,
      configResult.config,
      logger
    );

    // Delegate to the non-exiting core (Phase 1 + Phase 2 under the lock). The
    // ledger (`nextly_schema_events`) is bootstrapped out-of-band by
    // `ensureLedger` — AFTER applyCore (so pushSchema doesn't see it as an
    // extraneous table) and BEFORE the event is recorded; idempotent. A thrown
    // error here maps to a non-zero CLI exit (the core itself never exits).
    // What this run applied, handed to the plugins' `onMigrate` once it is
    // done, and the failure a hook of theirs ends the command with.
    let appliedThisRun = 0;
    let hooksFailed: NextlyError | null = null;
    // The upgrade's one activity row, written as it ends: with the files it
    // applied, or the code it failed with. It starts before the first file, so
    // a run refused before it changed anything, or with nothing to do, leaves
    // none.
    const upgrade = databaseUpgradeRun(adapter, serviceLoggerOf(logger));
    let coreChangedThisRun = false;
    try {
      const { applied, pluginModulesApplied, metadata, coreChanged } =
        await migrateCore({
          beforeFirstFile: () => upgrade.beforeFirstFile(),
          // Asked again under the run's lock, before its first file.
          recheckSaveRecords: recheckBeforeFiles(saveSettle, leftSaves),
          extensionSchema,
          dialect,
          db,
          adapter,
          migrationsDir: appMigrationsDir,
          logger,
          ...(await pluginMigrationArgs(configResult.config.plugins ?? [])),
          // Where a live sync keeps the registry rows in step with the code as
          // it is edited (`next dev`), only absent rows are inserted, so a hand
          // run does not put unmigrated edits back to the snapshot. Everywhere
          // else the rows are brought to the newest applied snapshot.
          registryRows: configWatchAllowed() ? "insert-missing" : "write",
          // A deleted entity's field-group values are read through the ORM, which this command's
          // resolver of Nextly's own tables cannot address: every field group's table is added to
          // it first, as `prune` adds them (`registerComponentSchemas`).
          judgeLeftoverTranslations: true,
          prepareLeftoverTables: async () => {
            const drizzleAdapter = adapter as unknown as DrizzleAdapter;
            await registerComponentSchemas({
              adapter: drizzleAdapter,
              registry: installRegistryResolver(drizzleAdapter),
              dialect,
              logger,
            });
          },
          // An app file or a plugin module waits for a busy table in tries; each try's notice goes
          // to standard error, so a run with --json keeps one document on standard output, and is
          // kept back under --quiet.
          busyTable: {
            bounds,
            notify: busyTableNotices(logger),
          },
          // A run that finds the schema lock held waits about a minute for it, then stops naming
          // what holds it.
          lockMode: "wait",
          // The command's interrupt ends the process, so the lock is released first rather than
          // left for the next run to wait out.
          lockReleaseOnInterrupt: true,
          ttlSeconds: configResult.config.db.migrateLockTtlSeconds,
          // A custom `options.junctionTable` name cannot be inferred from any
          // convention, and such a table is in no snapshot — so the drift check
          // has to be told about it or it reports a difference no migration can
          // resolve.
          // A file with a Builder name the signature does not recognise is
          // refused, never run as written.
          refuseUnrecognisedBuilderFiles: true,
          refuseUnwrittenChanges: refuseUnwritten,
          // A plugin the database records and the config no longer lists is recorded "removed
          // from code, data kept" by this command, and by no start's migrations.
          recordRemovedPlugins: true,
          // A database that lacks what its applied migrations made is never reported up to date.
          refuseDatabaseBehind: true,
          knownJunctions: resolvedSchema.knownJunctions,
          declared,
          // The configuration's Singles, plugins' folded in: a file's drop of one's column an
          // earlier release made under the wrong name is listed with why.
          declaredSingles: configResult.config.singles,
          // What the core upgrade deletes is judged with the files' deletions,
          // by the run's one consent (`--accept-data-loss`, with
          // NEXTLY_ALLOW_CORE_DESTRUCTIVE honoured as deprecated for Nextly's own
          // tables), never by a boolean of its own.
          ...lineConsent,
          dropRetiredAuthTables,
          allowDropNonEmptyRetired,
          ensureLedger: () => ensureSchemaEventsTable(dz),
          step: options.step,
          // The first run's record, the orphan marks an applied migration sets, and the refusal of
          // a translations column that cannot hold a newly translated field: the same for the
          // migrations at start (`deployStepDeps`).
          ...deployStepDeps({
            adapter: adapter as unknown as DrizzleAdapter,
            db,
            dialect,
            migrationsDir: appMigrationsDir,
            logger,
            declared,
            config: configResult.config,
            recordedBefore,
          }),
          // A production start does not add permissions or set grants, so the deploy step does:
          // through the services a start seeds with, on this command's connection and config.
          seedPermissions: () =>
            seedAccessOnCommandConnection(
              adapter as unknown as DrizzleAdapter,
              configResult,
              logger
            ),
        });

      logger.newline();

      /*
       * 🔴 "Up to date" is a claim about the REGISTRY as well as the files.
       * Phase 3 can leave rows outstanding while no migration file applied --
       * a row whose table is absent produces no per-row warning, by design --
       * so reporting only `applied` let a run announce a current database while
       * registry work it had just measured was still owed.
       */
      reportMetadataOutcome(metadata, logger);

      // A save left pending, settled again once this run has applied its remaining files. The run
      // has applied them by now, so a settle that fails is said, never the run's answer: its record
      // stays, and the next run settles it.
      await settleAfterMigrate(saveSettle, leftSaves).catch((error: unknown) =>
        logger.warn(
          `The migrations applied, but settling the Builder save they finished failed (${error instanceof Error ? error.message : String(error)}). Its record stays, and the next \`nextly migrate\` settles it.`
        )
      );

      // Both streams count: a run that executed only plugin modules did
      // migrate, and saying "nothing to migrate" after it is untrue.
      const ran = appliedFilesOf({ applied, pluginModulesApplied });
      appliedThisRun = ran;
      coreChangedThisRun = coreChanged;
      logger.success(
        ran === 0
          ? metadata.stillPending > 0 ||
            metadata.unreadable.length > 0 ||
            metadata.rowsNotWritten.length > 0 ||
            (metadata.leftoversLeft?.length ?? 0) > 0
            ? "No migration files to apply."
            : "Nothing to migrate. Database is up to date."
          : `${formatCount(ran, "migration")} applied.`
      );
    } catch (err) {
      await upgrade.finish({ error: err });
      fail(err, migrateExitCode(err));
    }

    // Localization companions, once the schema is in step.
    //
    // The push pipeline does not manage companion tables, so a localized entity can be fully
    // migrated and still have nowhere to store translations — and in production nothing else may
    // create one, because boot deliberately refuses to run DDL there. This is the supervised path
    // the refusal message names, and the only one an install that transitioned before transitions
    // were recorded can be repaired from.
    //
    // After the migrations, not before: a companion carries a foreign key to its main table, and
    // the columns it seeds from are whatever the migrations have just left in place.
    //
    // Skipped entirely while any migration is still pending, which `--step` is precisely for. The
    // config describes the FINAL schema, so provisioning against it now would create a companion
    // that a later pending migration is going to create for itself — and that migration's
    // unconditional `CREATE TABLE` then fails on a table that already exists. Deriving the work
    // from the applied subset instead is not worth it: the operator stepping through migrations
    // will reach the end, and the run that gets there does the provisioning.
    try {
      const stillPending = await migrationsStillPending({
        adapter,
        db,
        dialect,
        migrationsDir: appMigrationsDir,
        logger,
        declared,
        pluginMigrationSets: (
          await pluginMigrationArgs(configResult.config.plugins ?? [])
        ).pluginMigrationSets,
      });
      if (stillPending > 0) {
        logger.info(
          `Skipping translation-table provisioning, user fields and the workflow pass: ${formatCount(stillPending, "migration")} still pending. ` +
            `Run \`nextly migrate\` without --step to finish.`
        );
      } else {
        const { ensureLocalizedCompanions } = await import("./dev-build");
        await ensureLocalizedCompanions(
          configResult.config,
          adapter,
          context,
          "afterApply",
          {
            supervised: true,
            // Never by default: an entity with no transition record may be a legacy install or one
            // localized since birth, and nothing distinguishes them. See `repairLocalization`.
            repairUntracked: options.repairLocalization === true,
            recordedBefore,
          }
        );
        // After the migrations too, and for the same reason: the user fields'
        // table follows the config's final schema.
        const userFields = await provisionUserFieldTables(
          configResult.configPath ? configResult.config.users : null,
          adapter as unknown as DrizzleAdapter,
          logger
        );
        if (userFields > 0) {
          logger.info(
            `User fields: storage ready for ${formatCount(userFields, "field")}.`
          );
        }
        // Review state follows the configuration's workflows once the schema is in step: the work
        // a development start does at boot, which a production start leaves to this deploy step
        // since it reads nothing of the schema.
        const { followWorkflowsAfterMigrate } = await import(
          "./follow-workflows"
        );
        await followWorkflowsAfterMigrate(
          // Null where no configuration file was found, as the user fields beside it: a
          // default configuration declares no workflow, and following it would detach them all.
          configResult.configPath ? configResult.config : null,
          configResult.configPath ?? null,
          adapter as unknown as DrizzleAdapter,
          serviceLoggerOf(logger)
        );
        // Data an earlier release stored, brought up to date under the
        // schema lock: with every migration applied, since each step reads
        // the tables as this release keeps them, and after the permissions
        // the run seeded, which a role's conversion gives.
        // What applied before the steps, which a refusal they make then names as kept: the move of
        // an earlier release's records, this run's migrations, and the deploy work after them,
        // which can change the database where no migration file applied.
        // In the upgrade's run, so what the steps and the hooks below write is
        // counted into its one row.
        await upgrade.within(() =>
          storedData.takeAfterSchemaChanges(
            appliedBeforeDataSteps({
              recordsMoved: earlierRecords.moved,
              migrationsApplied: appliedThisRun,
            })
          )
        );
        // The plugins' own deploy work, last, once every step above has
        // left the schema in step (`migrate-hooks`). Not where migrations
        // are still pending, as none of the steps above are.
        hooksFailed = await upgrade.within(() =>
          pluginsOnMigrateStep({
            configResult,
            adapter: adapter as unknown as DrizzleAdapter,
            db,
            dialect,
            logger,
            applied: appliedThisRun,
          })
        );
      }
    } catch (err) {
      // After the migration run returned: the steps that follow it can change
      // data, and the upgrade's row says they failed.
      await upgrade.finish({
        files: appliedThisRun,
        coreChanged: coreChangedThisRun,
        error: err,
        afterRun: true,
      });
      fail(err);
    }

    // Read-only, once the run has done its own work: name every registry row
    // whose table or recorded field's column does not exist, and every
    // declared entity with no row. A production start compares none of this,
    // so this is where a deploy hears of it. A comparison that cannot run
    // never fails a migrate that succeeded.
    try {
      for (const line of registryDisagreementLines(
        await findRegistryDisagreements({
          adapter: adapter as unknown as DrizzleAdapter,
          dialect,
          declared: resolvedSchema.entities,
          logger,
          // The rows this run wrote, against the record it wrote them from:
          // a row still behind it is one the run could not write.
          migrations: migrationsToCompare(
            adapter as unknown as DrizzleAdapter,
            dialect,
            appMigrationsDir
          ),
        })
      )) {
        logger.warn(line);
      }
    } catch (err) {
      logger.warn(
        `Could not compare the registry with the tables: ${describeError(err)}`
      );
    }

    // Read-only: accounts an earlier release left holding a password as given
    // are counted, and the command that clears them is named. Migrate changes
    // no credential, and a count it cannot read never fails a migrate that
    // succeeded. Here in the CLI run only, never in the core a boot shares.
    try {
      const notice = plainTextPasswordNotice(
        (
          await plainTextPasswordCleanup(
            adapter,
            configResult.config.auth?.passwordHasher
          ).find()
        ).length
      );
      if (notice) logger.warn(notice);
    } catch (err) {
      logger.warn(
        `Could not check for passwords stored as given: ${describeError(err)}`
      );
    }

    // Read-only too: passwords an earlier release kept as given inside a
    // container, where this run did not reach the step that hashes them.
    await storedData.warnOfPasswordsLeft();

    // The data steps' backup refusal, made after the migrations applied:
    // the run ends with it now that its other work is done, and the upgrade's
    // row says so; a plugin's failed `onMigrate` likewise.
    const refusal = storedData.refusal();
    const lateFailure = refusal ?? hooksFailed;
    await upgrade.finish({
      files: appliedThisRun,
      coreChanged: coreChangedThisRun,
      ...(lateFailure === null ? {} : { error: lateFailure, afterRun: true }),
    });
    endIfFailed(refusal, fail);

    // Last, once the read-only notices above have run.
    endIfFailed(hooksFailed, fail);

    // A deploy's migrate that reaches a database with no stamp stamps it with
    // the environment the deploy names, as the site's first start would: on a host
    // the build migrates a new database before the site starts. Never fails
    // the run; a stamp left unwritten is the first start's to write.
    const { stampAtMigrate } = await import(
      "../../domains/environments/at-migrate"
    );
    await stampAtMigrate({
      adapter: adapter as unknown as DrizzleAdapter,
      logger: serviceLoggerOf(logger),
      env: process.env,
      cwd,
      storage: configResult.config.storage,
      ...(configResult.config.db.postgres?.schema === undefined
        ? {}
        : { postgresSchema: configResult.config.db.postgres.schema }),
    });

    const duration = Date.now() - startTime;
    logger.divider();
    logger.success(`migrate completed in ${formatDuration(duration)}`);
  } finally {
    await adapter.disconnect();
  }
}

/**
 * Provision `user_ext`, the table the project's user fields are stored in, for
 * the code-defined fields and the ones defined in the admin. `nextly migrate`
 * sets up every production database, and a production boot never changes the
 * schema, so this is the step that gives such a database the table its user
 * fields are read from. Returns how many fields it holds columns for.
 *
 * `users` is null when no config file was loaded. Nothing is done then: the
 * defaults declare no fields, and syncing that empty list would delete every
 * code-defined field's definition, as a migrate run from the wrong folder
 * would otherwise do.
 */
export async function provisionUserFieldTables(
  users: UserConfig | undefined | null,
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<number> {
  if (users === null) return 0;
  const fieldDefService = new UserFieldDefinitionService(adapter, logger);
  return provisionUserFieldStorage({
    codeFields: users?.fields ?? [],
    fieldDefService,
    userExtSchemaService: new UserExtSchemaService(
      adapter.dialect,
      fieldDefService,
      logger
    ),
    db: adapter.getDrizzle(),
  });
}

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
   * leftovers are removed: given by the command, whose adapter resolves
   * Nextly's own tables alone; a booted app's adapter resolves them already.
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

/**
 * What `migrate --dry-run` lists: the plugin modules a real run would reach,
 * then the app's pending files, under the one `--step` budget the run spends
 * (`appStepAfter`), in the order the run takes them.
 *
 * The plugin modules come from `pluginMigrationArgs` and
 * `previewPluginMigrations`, which walks them as the plugin phase does, so a
 * pending plugin module is never left out of a preview that a real run then
 * executes. Read-only: an absent ledger reads as nothing applied, rather than
 * being created.
 */
export async function previewMigrate(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  /** What the run's declared schema names, read as a real run reads them. */
  declared?: DeclaredNames;
  plugins: Parameters<typeof pluginMigrationArgs>[0];
  step?: number;
  logger: CommandContext["logger"];
  /** As `MigrateCoreDeps.defaultLanguage`. */
  defaultLanguage?: () => Promise<string>;
  /** As `MigrateCoreDeps.readEventTriggersFn`. */
  readEventTriggers?: () => Promise<readonly string[]>;
  /** Connected server capabilities, judged identically to execution. */
  serverConstructs?: ServerConstructCapabilities;
  /**
   * The compiled schema, whose plugin prefixes a real run checks first, and
   * whose contributions to the core tables its core upgrade sets aside.
   */
  extensionSchema?:
    | (Pick<ExtensionSchema, "pluginPrefixes"> &
        Partial<Pick<ExtensionSchema, "entityColumns" | "entityIndexes">>)
    | undefined;
  /** The core upgrade's plan; injected for tests (`planCoreReconcile`). */
  planCoreReconcileFn?: typeof planCoreReconcile;
}): Promise<void> {
  const { adapter, db, dialect, logger } = args;
  // Refused as a real run refuses, before anything is listed: a plugin whose
  // prefix moved since its tables were created (`assertPluginPrefixesHold`).
  await assertPluginPrefixesHold(args);
  const hasLedger = await (
    adapter as unknown as { tableExists: (n: string) => Promise<boolean> }
  ).tableExists("nextly_schema_events");
  const rows = hasLedger
    ? await new SchemaEventsRepository(db, dialect).listFileApplies()
    : [];
  const { pluginMigrationSets, declaredPlugins } = await pluginMigrationArgs(
    args.plugins
  );
  const modules = await previewPluginMigrations(pluginMigrationSets, {
    dialect,
    rows,
    declaredPlugins,
    limit: args.step,
    serverConstructs: args.serverConstructs,
    existingTables: async () => new Set(await safeListTables(adapter)),
  });
  const pendingModules = modules.filter(module => !module.recorded);

  const appStep = appStepAfter(args.step, pendingModules.length);
  // The files a real run with this step applies, a move out of translation run whole included.
  const listed =
    appStep === 0
      ? []
      : (
          await listMigrationFiles(
            adapter,
            db,
            dialect,
            args.migrationsDir,
            logger,
            args.declared
          )
        ).map(({ file, applied }) => ({ file, done: applied }));
  const pendingFiles =
    appStep === 0 ? [] : filesWithinStep(listed, appStep, "up").run;

  if (args.serverConstructs !== undefined) {
    await refusePendingFilesTheServerCannotHold({
      files: listed,
      pending: new Set(pendingFiles),
      metaDir: resolve(args.migrationsDir, "meta"),
      dialect,
      server: args.serverConstructs,
    });
  }

  logger.newline();
  logger.keyValue(
    "Pending",
    formatCount(pendingModules.length + pendingFiles.length, "migration")
  );
  // What the core upgrade, which runs before them, would delete.
  await previewCoreDeletions(args, logger);
  // The modules a real run applies, then its files, judged as that run's
  // consent judges them: one run, modules first (`judgeFileDeletions`).
  const moduleRuns = pluginModuleUnits(
    pluginMigrationSets,
    appliedPluginShas(rows),
    args.step,
    dialect
  );
  const judged = await pendingRunDeletions(
    [...moduleRuns, ...pendingFiles.map(file => fileUnit(file, dialect))],
    db,
    dialect,
    { adapter, migrationsDir: args.migrationsDir },
    // The run this previews reconciles Nextly's own tables first.
    true
  );
  const moduleDeletions = new Map(
    judged
      .slice(0, moduleRuns.length)
      .map(({ unit, deletions }) => [unit.label, deletions])
  );
  previewModules(modules, moduleDeletions, logger);
  await previewFiles(
    judged.slice(moduleRuns.length).map(({ deletions }) => deletions),
    pendingFiles,
    args,
    logger,
    pendingModules.length > 0
  );
  // The field type changes of the first change a real run applies, judged as the run judges them:
  // only the first, since nothing before a later one is run here. Behind pending plugin modules,
  // which run first and may change the tables these files judge, none is: each change's file is
  // named as not checked, rather than listed as though nothing would be refused.
  if (pendingFiles.length > 0) {
    await previewFileTypeChanges(
      listed.map(({ file }) => file),
      pendingFiles,
      {
        db,
        dialect,
        metaDir: resolve(args.migrationsDir, "meta"),
        behindModules: pendingModules.length > 0,
      },
      logger
    );
  }
  // The translations tables deleted entities left, which a real run judges with its files'
  // deletions and drops under the consent: listed as it lists them, with the consent it needs.
  const leftovers = await leftoverTranslationsOf(
    { adapter, db, dialect, migrationsDir: args.migrationsDir },
    new Set(pendingFiles.map(file => fileUnit(file, dialect).label))
  );
  if (leftovers.length > 0) {
    logger.info(`  • ${LEFTOVER_TRANSLATIONS_LABEL}`);
    previewDeletions(
      await leftoverDeletions(leftovers, { db, dialect }),
      logger
    );
  }
  // The renames a real run would refuse before any statement, from the same check over the same
  // units: the modules, then the files.
  for (const { file, message } of await renamesOntoTakenTargets(
    [...moduleRuns, ...pendingFiles.map(file => fileUnit(file, dialect))],
    db,
    dialect
  )) {
    logger.info(`  ✖ a real run would refuse ${file}: ${message}`);
  }
  // The files a real run refuses for the language their answers are decided in.
  const { refusals: languageRefusals } = await answerLanguageRefusals(
    pendingFiles,
    {
      units: [
        ...moduleRuns,
        ...pendingFiles.map(file => fileUnit(file, dialect)),
      ],
      adapter: adapter as unknown as DrizzleAdapter,
      db,
      dialect,
    },
    () => defaultLanguageOf({ adapter, defaultLanguage: args.defaultLanguage })
  );
  for (const { file, message } of languageRefusals) {
    logger.info(`  ✖ a real run would refuse ${file}: ${message}`);
  }
  // The translations tables a real run checks before its first file, judged the same way.
  const { refusal: companionRefusal } = await judgeCompanionFiles({
    db,
    dialect,
    applied: listed.filter(each => each.done).map(each => each.file),
    pending: listed.filter(each => !each.done).map(each => each.file),
    runs: new Set(pendingFiles.map(file => file.name)),
    snapshotOf: name =>
      loadTargetSnapshot(resolve(args.migrationsDir, "meta"), name),
  });
  if (companionRefusal !== undefined) {
    logger.info(
      `  ✖ a real run would refuse ${companionRefusal.migration}.sql: the translations table ${companionRefusal.table} lacks what the migrations record of it`
    );
    for (const item of companionRefusal.items) {
      logger.info(`      ${item.kind} ${item.detail}`);
    }
  }
  await previewOldBuilderFiles({ ...args, logger });
  if (hasLedger) await previewChangedFiles(rows, args, logger);
  await previewAppHistory(args, logger);
  if (pendingModules.length + pendingFiles.length > 0) {
    await previewEventTriggers(args, logger);
  }
  await previewRetiredImageSizes(db, dialect, logger);
}

/**
 * What the run's core upgrade would do that a dry run must name, from the
 * reconcile's own plan (`planCoreReconcile`): the refusal a real run makes
 * before its first statement when drizzle-kit cannot plan the push, and what
 * it would delete, under the heading a real run lists it under, with the
 * consent it needs. Nothing when it does neither.
 */
async function previewCoreDeletions(
  args: Parameters<typeof previewMigrate>[0],
  logger: CommandContext["logger"]
): Promise<void> {
  const { db, dialect, extensionSchema } = args;
  const contributions =
    extensionSchema?.entityColumns !== undefined &&
    extensionSchema.entityIndexes !== undefined
      ? {
          entityColumns: extensionSchema.entityColumns,
          entityIndexes: extensionSchema.entityIndexes,
        }
      : undefined;
  const plan = await (args.planCoreReconcileFn ?? planCoreReconcile)({
    db,
    dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog({
      dialect,
      getDrizzle: <T>() => db as T,
    }),
    ...(contributions !== undefined ? { contributions } : {}),
    // What a plugin taken out of the config added to core tables, which a real run keeps.
    keptElements: await keptPluginElementsOf(
      db,
      dialect,
      configuredPluginNames(args.plugins)
    ),
  });
  if (plan.unsupported !== undefined) {
    logger.info(`  • ${CORE_UPGRADE_LABEL}`);
    logger.info(
      `    ✖ a real run would refuse before applying anything: ${plan.unsupported}`
    );
    return;
  }
  if (plan.deletions.length === 0) return;
  logger.info(`  • ${CORE_UPGRADE_LABEL}`);
  previewDeletions(plan.deletions, logger);
}

/** Each plugin module a real run reaches, with what it would refuse and what it deletes. */
function previewModules(
  modules: readonly PluginModulePreview[],
  deletions: ReadonlyMap<string, readonly Deletion[]>,
  logger: CommandContext["logger"]
): void {
  for (const module of modules) {
    logger.info(
      `  • ${module.filename}${module.recorded ? " (applied)" : ""}${module.transaction ? "" : " (runs outside a transaction)"}`
    );
    for (const refusal of module.refusals) {
      logger.info(`    ✖ a real run would refuse it: ${refusal}`);
    }
    previewDeletions(deletions.get(module.filename) ?? [], logger);
  }
}

/**
 * Each pending app file within the step, with what it deletes (`deletions`,
 * in the same order), and the required columns a real run would refuse it
 * over. `modulesFirst`: plugin modules run before
 * the files, so even the first file is not the first migration applied.
 */
async function previewFiles(
  deletions: readonly (readonly Deletion[])[],
  pendingFiles: readonly ParsedMigration[],
  args: { db: unknown; dialect: SupportedDialect; migrationsDir: string },
  logger: CommandContext["logger"],
  modulesFirst: boolean
): Promise<void> {
  for (const [at, m] of pendingFiles.entries()) {
    previewPendingFile(m, deletions[at] ?? [], args.dialect, logger);
    // The required columns a real run would refuse it over, from the same count: only for the
    // first migration the run applies, since nothing before a later one is run here.
    await previewRequiredColumns(
      args.db,
      args.dialect,
      m,
      logger,
      at > 0 || modulesFirst
    );
  }
}

/**
 * The old Schema Builder files the run ignores, named, and the refusal a real
 * run makes of a pending Builder-named file it does not recognise, before it
 * applies anything, whatever `--step` allows (`refuseUnrecognisedBuilderFiles`).
 */
async function previewOldBuilderFiles(
  args: Parameters<typeof refuseUnrecognisedBuilderFiles>[0]
): Promise<void> {
  await nameOldBuilderFiles(args);
  try {
    await refuseUnrecognisedBuilderFiles(args);
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    args.logger.info(
      `  ✖ a real run would refuse before applying anything: ${error.publicMessage}`
    );
  }
}

/**
 * An applied file edited since it ran stops a real run before it applies
 * anything (`assertAppliedFilesUnchanged`), so the preview names it.
 */
/**
 * The app history checks a real run makes before it applies anything, in its
 * order (`assertAppHistoryHolds`), read-only: an applied migration the folder
 * lacks (exit 3), then an unresolved attempt; the first that refuses is named
 * as the real run's refusal. An applied file edited since it ran is named by
 * `previewChangedFiles`, in its own words.
 */
async function previewAppHistory(
  args: AppHistoryArgs,
  logger: CommandContext["logger"]
): Promise<void> {
  const history = { ...args, command: "nextly migrate" };
  try {
    await assertAppliedFilesPresent(history);
    await refuseUnresolvedAppAttempts(history);
  } catch (error) {
    const refusal = historyRefusalOf(error);
    if (refusal === undefined) throw error;
    logger.info(
      `  ✖ a real run would refuse before applying anything (exit code ${String(migrateExitCode(error))}): ${refusal}`
    );
  }
}

async function previewChangedFiles(
  rows: Parameters<typeof appliedChecksums>[1],
  args: {
    db: unknown;
    dialect: SupportedDialect;
    migrationsDir: string;
    declared?: DeclaredNames;
  },
  logger: CommandContext["logger"]
): Promise<void> {
  const files = await discoverMigrations(
    args.migrationsDir,
    logger,
    args.dialect,
    "app",
    args.declared
  );
  const { changed } = appliedChecksums(
    files.map(m => ({ filename: `${m.name}.sql`, checksum: m.checksum })),
    rows
  );
  for (const filename of changed) {
    logger.info(
      `  ✖ a real run would refuse before applying anything: \`${filename}\` has changed since it was applied (exit code 2). Restore it, or accept the edit with \`nextly migrate:resolve --applied ${filename}\`.`
    );
  }
  // A marked old Builder file that no longer carries the signature is refused
  // with the edited ones.
  const oldBuilder = await readOldBuilderLedger(
    args,
    new SchemaEventsRepository(args.db, args.dialect),
    rows
  );
  for (const c of oldBuilder.changed) {
    logger.info(
      `  ✖ a real run would refuse before applying anything: \`${c.file}\` ${markedFileChange(c)}${c.change === "content" ? " (exit code 2)" : ""} since it was recognised as a file an earlier Schema Builder wrote.`
    );
  }
}

/** The database's DDL event triggers, named as a real run names them beside its deletions (`eventTriggerNotice`). */
async function previewEventTriggers(
  args: {
    db: unknown;
    dialect: SupportedDialect;
    readEventTriggers?: () => Promise<readonly string[]>;
  },
  logger: CommandContext["logger"]
): Promise<void> {
  const notice = await eventTriggerNotice(
    eventTriggersOf({
      readEventTriggersFn: args.readEventTriggers,
      db: args.db,
      dialect: args.dialect,
    })
  );
  if (notice !== undefined) logger.info(`  ⚠ ${notice}`);
}

/**
 * What a real run does with the retired image-sizes column and table: keeps
 * both, always. `nextly migrate` runs before a new release takes traffic,
 * while the release before it still reads and writes them, so their drop is
 * a step of its own once the new release is serving. Said only while the
 * database has either, read with the helpers that drop decides with.
 */
export async function previewRetiredImageSizes(
  db: unknown,
  dialect: SupportedDialect,
  logger: Pick<CommandContext["logger"], "info">
): Promise<void> {
  const [{ readRetiredObjects }, { DROP_SIZES_COMMAND, REMOVE_SIZES_COMMAND }] =
    await Promise.all([
      import("../../domains/media/retired-image-sizes-store"),
      import("../../domains/media/retired-image-sizes-constants"),
    ]);
  const objects = await readRetiredObjects(db, dialect);
  // Each named only where the database has it: after a drop that stopped
  // between the two, the column can be there without the table.
  const retired = [
    ...(objects.column ? ["column media.sizes"] : []),
    ...(objects.tableRows !== null ? ["table image_sizes"] : []),
  ];
  if (retired.length > 0) {
    logger.info(
      `  • would keep the retired ${retired.join(" and ")}: \`nextly migrate\` never drops ${retired.length === 1 ? "it" : "them"}. Once this release is serving, run \`${REMOVE_SIZES_COMMAND}\`, then \`${DROP_SIZES_COMMAND}\`.`
    );
  }
  // A table of that name not shown to be the retired one is never called
  // so, and nothing drops it.
  if (objects.keptTable !== null) {
    logger.info(
      `  • would keep the table image_sizes, which is not shown to be the one image sizes left (${objects.keptTable}): nothing drops it.`
    );
  }
}

/**
 * One pending file as `migrate --dry-run` lists it: its name, whether it runs
 * outside a transaction, each refusal a real run would make, from the same
 * check, so the preview and the run cannot disagree, and the SQL it would run,
 * as `migrate:down --dry-run` prints the SQL a rollback would run. A file
 * that deletes data is listed with each deletion, read as a real run reads
 * it (`pendingRunDeletions`), and the consent that run needs.
 */
function previewPendingFile(
  m: ParsedMigration,
  deletions: readonly Deletion[],
  dialect: SupportedDialect,
  logger: CommandContext["logger"]
): void {
  logger.info(
    `  • ${m.name}.sql${m.transaction ? "" : " (runs outside a transaction)"}`
  );
  const statements = splitSqlStatements(m.upSql, dialect, m);
  for (const refusal of statementRefusals(statements, dialect, {
    transaction: m.transaction,
    unit: "file",
  })) {
    logger.info(`    ✖ a real run would refuse it: ${refusal.message}`);
  }
  previewDeletions(deletions, logger);
  // The file's own UP section. A run that finds the schema already at the file's target records it
  // without running these only when its snapshot proves all of them, and otherwise refuses it
  // (`MIGRATION_NOT_PROVEN`); one that finds it at neither end refuses it for drift. Neither is
  // previewed: both depend on where the live schema stands.
  logger.info(`    UP, as written in the file:\n${m.upSql.trim()}`);
}

/**
 * What a real run would refuse of the changes it applies, by their field type changes
 * (`fileTypeChangeRefusals`). Only a change nothing runs before is judged here, after the newest
 * snapshot before it, as the run judges it: a later one meets the database as the files before it
 * leave it, which a dry run does not run, so each later change that changes a field's type is
 * named as judged when the run reaches it, never listed as clean.
 */
async function previewFileTypeChanges(
  files: readonly ParsedMigration[],
  pending: readonly ParsedMigration[],
  args: {
    db: unknown;
    dialect: SupportedDialect;
    metaDir: string;
    /** Plugin modules run first: no change is judged, each is named as not checked. */
    behindModules: boolean;
  },
  logger: Pick<CommandContext["logger"], "info">
): Promise<void> {
  const runs = new Set(pending);
  let at = files.indexOf(pending[0]);
  if (at < 0) return;
  let before = await newestSnapshotBefore(files, at, args.metaDir);
  let first = !args.behindModules;
  while (at < files.length && runs.has(files[at])) {
    const change = await changeFilesFrom(files, at, args.metaDir, file =>
      runs.has(file)
    );
    if (change === null) {
      // A file that heads no change runs as written, so what follows is no longer this database.
      first = false;
      at += 1;
      continue;
    }
    const source = change.source(before, args.dialect);
    if (first) {
      for (const refusal of await fileTypeChangeRefusals(args.db, source)) {
        logger.info(`    ✖ a real run would refuse it: ${refusal.message}`);
      }
    } else if (fileTypeChangesOf(source).length > 0) {
      logger.info(
        args.behindModules
          ? `  ⚠ field type changes in ${source.filename} were not checked: plugin modules run first, so a real run judges them only after those`
          : `  ⚠ field type changes in ${source.filename} are judged when the run reaches it: a dry run does not run the files before it`
      );
    }
    before = change.target;
    first = false;
    at += change.files.length;
  }
}

/** A unit's deletions as the dry run lists them, with the consent a real run needs; nothing when none. */
function previewDeletions(
  deletions: readonly Deletion[],
  logger: Pick<CommandContext["logger"], "info">
): void {
  if (deletions.length === 0) return;
  logger.info(
    `    ⚠ deletes data: ${deletions.map(describeDeletion).join("; ")}. A real run needs ${consentToCover(deletions)}.`
  );
}

/** Clear a stale migrate lock when `--force-unlock` was passed (else no-op). */
export async function maybeForceUnlock(
  options: { forceUnlock?: boolean },
  db: unknown,
  dialect: SupportedDialect
): Promise<void> {
  if (!options.forceUnlock) return;
  await forceUnlock(db, dialect);
}

/** A run's busy-table bounds, naming `applied` as the files before each one; none without bounds. */
function withAppliedBefore(
  busyTable: Omit<BusyTableRun, "appliedBefore"> | undefined,
  applied: readonly string[]
): BusyTableRun | undefined {
  return busyTable === undefined
    ? undefined
    : { ...busyTable, appliedBefore: () => [...applied] };
}

/**
 * One SQL executor for every phase: split, run as the unit is marked to —
 * in one transaction unless it is marked to run outside one — and count.
 *
 * Shared by the app files and the plugin modules so the two paths cannot
 * drift about what "executed as one unit" means. A unit that runs outside a
 * transaction is named in the run's output before it starts. `after` records
 * the unit through the handle its statements ran on, inside the transaction
 * when there is one, so its ledger row commits or rolls back with them.
 */
function buildSqlExecutor(
  dz: DrizzleAdapter,
  dialect: SupportedDialect,
  logger: CommandContext["logger"],
  busyTable?: BusyTableRun
): (
  sqlText: string,
  unit: MigrationUnit,
  after: (db: unknown, statementsExecuted: number) => Promise<void>
) => Promise<number> {
  return async (sqlText, unit, after) => {
    if (!unit.transaction) logger.warn(outsideTransactionNotice(unit.source));
    const statements = splitSqlStatements(sqlText, dialect, unit);
    // With bounds, a unit waits for a busy table in tries (`runUnitInTries`); without, in one.
    return busyTable === undefined
      ? runMigrationStatements(dz, statements, unit, after)
      : runUnitInTries(dz, statements, unit, after, busyTable);
  };
}

/**
 * Per-element owner rows for the elements an owner added to a table another
 * owner declared: the app's indexes on a plugin's table, riding the app
 * migration stream, and a plugin's column or index on its dependency's
 * table, riding its own modules. Table-level rows are written by the streams
 * that carry the tables; these say who owns the ELEMENT, so a plugin's
 * reconcile can exclude it, and a full uninstall knows what it added where.
 *
 * Read from the compiled extension schema, the one record of who declared
 * each element. `contributors`, when given, keeps the rows of those plugins'
 * elements only, for a run that applied no other owner's.
 */
async function recordElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined) return;
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../domains/schema/ownership/schema-owners-repository"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  // What a plugin adds to an entity's or a core table is made by the app's migrations, so it is
  // recorded only by a run that applied them: a run scoped to plugins' modules, as `nextly plugins
  // install` runs, would claim an element the database does not hold yet.
  if (contributors === undefined) {
    await recordEntityElementOwners(schema, deps.db, deps.dialect, deps.logger);
  }
  const elementOwners = schema.elementOwners;
  if (elementOwners.size === 0) return;
  // A plugin's applied schema version is the highest on any of its rows, and
  // a plugin that only contributes elements has no rows but these. Written as
  // `null`, its version never existed — the boot gate judged it behind after
  // a migration that applied — and every run overwrote whatever version had
  // been recorded. Read from the ledger by the rule `migrate:down` uses, so
  // both agree on what a plugin has applied.
  const ledger = await new SchemaEventsRepository(
    deps.db,
    deps.dialect
  ).listFileApplies();
  const pluginVersion = (pluginId: string) => {
    const set = deps.pluginMigrationSets?.find(
      candidate => candidate.pluginName === pluginId
    );
    return {
      ownerVersion: set?.pluginVersion ?? null,
      schemaVersion: set
        ? pluginSchemaVersionFromLedger(ledger, pluginId, set.migrations)
        : null,
    };
  };
  for (const [tableName, all] of elementOwners) {
    const elements = all.filter(element =>
      ofContributors(
        element.owner.kind,
        element.owner.kind === "plugin" ? element.owner.id : "",
        contributors
      )
    );
    if (elements.length === 0) continue;
    await owners.upsert(
      elements.map(element => ({
        tableName,
        elementKind: element.elementKind,
        elementName: element.elementName,
        ownerKind: element.owner.kind,
        ownerId: element.owner.kind === "app" ? "app" : element.owner.id,
        // The stream that carries the element, which is the CONTRIBUTOR's.
        //
        // Hard-coding "app" mis-filed every plugin contribution. A later
        // module from that plugin changing or dropping its own index found the
        // live index attributed to another stream, so `runPluginPhase`
        // excluded it from the snapshot it compares — which then matched
        // neither the module's `before` nor its target, and the upgrade
        // stopped as drift over an element the plugin owns.
        migratedBy:
          element.owner.kind === "app" ? "app" : `plugin:${element.owner.id}`,
        ...(element.owner.kind === "app"
          ? { ownerVersion: null, schemaVersion: null }
          : pluginVersion(element.owner.id)),
        state: "active" as const,
      }))
    );
  }
}

/**
 * The rows of what the configuration adds to a collection's, Single's, field group's or core
 * table, written as the development push writes them (`ownerRowsToRecord`): the contributor's,
 * carried by the app's migrations, with no version, since no module of a plugin carries them. Only
 * an element no row names yet is written, so a row an earlier run or a push wrote keeps its owner
 * and its version. Without them, a database `nextly migrate` alone set up had no record that a
 * plugin built there, and once the plugin left the configuration nothing kept a change from taking
 * it. An element whose row names an owner that no longer adds it is refused before anything is
 * written (`assertNoContributedOwnerChange`), as the push refuses it: another owner taking over what
 * the first one added.
 */
export async function recordEntityElementOwners(
  schema: ExtensionSchema,
  db: unknown,
  dialect: SupportedDialect,
  logger: Pick<CommandContext["logger"], "warn">,
  /**
   * Where the rows the run judges by are read; the record itself where not given. A test reads
   * them as a run that read before another run's write did.
   */
  readFirst?: Pick<SchemaOwnersRepository, "read">
): Promise<void> {
  const owners = new SchemaOwnersRepository(db, dialect);
  const judged = await entityElementsJudged(
    schema,
    dialect,
    readFirst ?? owners
  );
  if (judged === undefined) return;
  const [{ ownerRowsToRecord }, { LIVE_DIMENSION }] = await Promise.all([
    import("../../domains/schema/ownership/kept-elements"),
    import("../../domains/schema/ownership/retired-elements"),
  ]);
  // Only what the database holds: a run that stopped short of the file making an element (a
  // `--step`, or a failure part way) claims nothing for it; the run that reaches it records it.
  const live = await introspectLiveSnapshot(db, dialect, [
    ...new Set(judged.onEntities.map(element => element.table)),
  ]);
  // Names compared as each database compares them (`elementNameKey`): exactly on PostgreSQL,
  // `A`-`Z` folded on SQLite, folded across the character set on MySQL. The tables named here are
  // the app's and core's, whose names Nextly makes in lower case, so the rule serves them too.
  const sameName = (a: string, b: string) =>
    elementNameKey(dialect, a) === elementNameKey(dialect, b);
  const holds = (element: ContributedElement): boolean => {
    const table = live.tables.find(each => sameName(each.name, element.table));
    const named = table?.[LIVE_DIMENSION[element.elementKind]] as
      | readonly { name: string }[]
      | undefined;
    return (
      named?.some(each => sameName(each.name, element.elementName)) ?? false
    );
  };
  // Written only where no row names the element: a row another run recorded since the read above,
  // as one whose lease ran out while this one waited would find, is never replaced, and is said.
  // A run that lost the schema lock between its read and the write records none of them, says
  // so, and still ends as a lost lock.
  const kept = await owners
    .recordAbsent(
      ownerRowsToRecord(
        judged.onEntities.filter(holds),
        new Set(schema.owners.keys()),
        judged.existing
      )
    )
    .catch((error: unknown) => {
      if (isSchemaLockLost(error)) {
        logger.warn(
          "nextly migrate lost the schema lock, so the owner rows of what plugins add to the app's tables were not recorded. Run `nextly migrate` again to record them."
        );
      }
      throw error;
    });
  const { ownerChangeMessage } = await import(
    "../../domains/schema/ownership/owner-registry"
  );
  for (const { row, recordedOwner } of kept) {
    logger.warn(
      `${ownerChangeMessage(row, recordedOwner)} Its row was left as it is.`
    );
  }
}

/**
 * What the configuration adds to entity and core tables, with the rows already recorded for those
 * tables, once judged to hand no element from one owner to another (`assertNoContributedOwnerChange`).
 * Undefined where it adds nothing there.
 */
async function entityElementsJudged(
  schema: ExtensionSchema,
  dialect: SupportedDialect,
  owners: { read(tables?: readonly string[]): Promise<OwnerRecord[]> }
): Promise<
  | {
      onEntities: ContributedElement[];
      existing: OwnerRecord[];
    }
  | undefined
> {
  const { assertNoContributedOwnerChange, contributedElements } = await import(
    "../../domains/schema/ownership/kept-elements"
  );
  // The extension tables' elements are recorded with their contributor's stream and version.
  const onEntities = contributedElements(
    { ...schema, elementOwners: new Map() },
    dialect
  );
  if (onEntities.length === 0) return undefined;
  const tables = [...new Set(onEntities.map(element => element.table))];
  const existing = await owners.read(tables);
  assertNoContributedOwnerChange(onEntities, existing);
  return { onEntities, existing };
}

/**
 * Refuse the run, before any statement, where an element on an entity's or a core table recorded
 * for one owner is now added by another (`entityElementsJudged`). The rows are recorded once the
 * files have applied, and a takeover found only then would stop the run with its files applied.
 */
async function refuseEntityOwnerHandoffs(deps: MigrateCoreDeps): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined) return;
  const { SchemaOwnersRepository: OwnersRepo, schemaOwnersTableExists } =
    await import("../../domains/schema/ownership/schema-owners-repository");
  const recorded = await readingOthersElements("The database", () =>
    schemaOwnersTableExists(
      deps.adapter as unknown as { listTables: () => Promise<string[]> }
    )
  );
  if (!recorded) return;
  await entityElementsJudged(
    schema,
    deps.dialect,
    new OwnersRepo(deps.db, deps.dialect)
  );
}

/**
 * The owner rows of what a run's committed files made to entity and core tables, written once a
 * later file has failed (`recordEntityElementOwners`, which records only what the database holds).
 * Without them, a plugin taken out of the configuration before the next run that goes through
 * would have no record of those parts, and a push would plan their drop. The rows of elements on
 * extension tables are left to a run that goes through: they are written from the configuration
 * alone, and a failed module may not have made its own. A failure to write is said, never put in
 * the place of the run's own failure; a run that lost its lock or was stopped at a point writes none.
 */
async function recordOwnersAfter(
  deps: MigrateCoreDeps,
  failure: unknown
): Promise<void> {
  const schema = deps.extensionSchema;
  if (schema === undefined || endsTheRun(failure)) return;
  try {
    await recordEntityElementOwners(schema, deps.db, deps.dialect, deps.logger);
  } catch (error) {
    if (endsTheRun(error)) throw error;
    deps.logger.warn(
      `The owners of what the applied migrations made were not recorded: ${
        error instanceof Error ? error.message : String(error)
      }. Run \`nextly migrate\` again to record them.`
    );
  }
}

/**
 * Whether an element row's owner is among `contributors`: plugins named by
 * name, or every owner when none are named. The one test both recording and
 * retiring scope by, so the rows a run writes are the rows it may retire.
 */
function ofContributors(
  ownerKind: string,
  ownerId: string,
  contributors: ReadonlySet<string> | undefined
): boolean {
  return (
    contributors === undefined ||
    (ownerKind === "plugin" && contributors.has(ownerId))
  );
}

/**
 * Record the current element owner rows, and retire the stale ones: those
 * of `contributors` only when given, for a run that applied no other
 * owner's elements.
 */
export async function syncElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  await recordElementOwners(deps, contributors);
  await retireElementOwners(deps, contributors);
}

/**
 * Table-level owner rows for the tables the APP declares.
 *
 * Plugin tables get theirs from the plugin phase and core tables from the core
 * reconcile; an app table declared through `db.schema.extend` or produced by
 * `afterDrizzle` got none. The drop guard reads a table with no owner row as
 * nobody's and allows the drop, so a plugin migration dropping one of them —
 * the app's own data — was waved through.
 *
 * Written BEFORE the plugin phase, whose drop guard is what these rows are
 * for: recorded after it, the first run after the table appeared still let a
 * plugin module drop it. A row for a declared table not yet created is still
 * true — the name is the app's, and a plugin dropping it is still foreign.
 */
export async function recordAppTableOwners(
  deps: MigrateCoreDeps
): Promise<void> {
  const appTables = [...(deps.extensionSchema?.owners.entries() ?? [])]
    .filter(([, owner]) => owner.kind === "app")
    .map(([name]) => name);
  if (appTables.length === 0) return;
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../domains/schema/ownership/schema-owners-repository"
  );
  // Through the registry's policy: a table another owner's row records is
  // not the app's to claim by declaring the same name, and refusing here
  // stops the run before any stream applies anything.
  await createOwnerRegistry(new OwnersRepo(deps.db, deps.dialect)).record(
    appTables.map(tableName => ({
      tableName,
      ownerKind: "app" as const,
      ownerId: "app",
      migratedBy: "app",
      ownerVersion: null,
      schemaVersion: null,
      state: "active" as const,
    }))
  );
}

/**
 * Delete element owner rows whose element is gone from the config AND the
 * database; see `retiredElementRows` for why both must hold. `contributors`,
 * when given, keeps the rows of those plugins' elements only.
 */
async function retireElementOwners(
  deps: MigrateCoreDeps,
  contributors?: ReadonlySet<string>
): Promise<void> {
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../domains/schema/ownership/schema-owners-repository"
  );
  const { retiredElementRows } = await import(
    "../../domains/schema/ownership/retired-elements"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  const elementRows = (await owners.read()).filter(
    row =>
      (row.elementKind ?? "table") !== "table" &&
      ofContributors(row.ownerKind, row.ownerId, contributors)
  );
  if (elementRows.length === 0) return;
  const tables = [...new Set(elementRows.map(row => row.tableName))];
  const live = await introspectLiveSnapshot(deps.db, deps.dialect, tables);
  const { contributedByTable, contributedElements } = await import(
    "../../domains/schema/ownership/kept-elements"
  );
  // Everything the configuration declares, on extension and entity tables alike, as the push
  // retires against it: a declared element whose column no file has made yet keeps its row.
  const retired = retiredElementRows({
    rows: elementRows,
    declared: contributedByTable(
      contributedElements(deps.extensionSchema, deps.dialect)
    ),
    live,
  });
  for (const row of retired) {
    await owners.deleteElement(
      row.tableName,
      row.elementKind,
      row.elementName ?? ""
    );
  }
}

/**
 * Refuse, before the run changes anything, a plugin history the ledger shows
 * was changed (`assertPluginHistories`): an applied module edited, removed or
 * renamed, or a pending one placed before it.
 *
 * Reads the ledger only when a plugin is declared, so a run with no plugins
 * reads nothing more than it did.
 */
async function assertPluginHistoriesHold(deps: MigrateCoreDeps): Promise<void> {
  const lists = deps.pluginMigrationSets ?? [];
  const declared = deps.declaredPlugins ?? new Set<string>();
  if (lists.length === 0 && declared.size === 0) return;
  assertPluginHistories({
    lists,
    appliedShas: await (
      deps.appliedPluginModulesFn ?? (() => appliedPluginModules(deps))
    )(),
    declaredPlugins: declared,
  });
}

/**
 * The applied plugin modules the ledger records, by ledger key — none when
 * the ledger has not been created yet, which the core reconcile does on a
 * fresh database: such a database has no applied module to check.
 */
async function appliedPluginModules(
  deps: Pick<MigrateCoreDeps, "adapter" | "db" | "dialect">
): Promise<ReadonlyMap<string, string | null>> {
  // Detected, as `migrateCore` detects the adapter's other operations: an
  // adapter without it is asked for the rows directly.
  const probe = deps.adapter as unknown as {
    tableExists?: (table: string) => Promise<boolean>;
  };
  if (
    typeof probe.tableExists === "function" &&
    !(await probe.tableExists("nextly_schema_events"))
  ) {
    return new Map();
  }
  return appliedPluginShas(
    await new SchemaEventsRepository(deps.db, deps.dialect).listFileApplies()
  );
}

/**
 * Refuse a plugin whose schema prefix differs from the one its recorded
 * tables were created under (`plugin-prefix-check.ts`), before anything in
 * the run is planned or applied: its modules would create its tables again
 * under the new names, beside the old ones and their rows.
 */
async function assertPluginPrefixesHold(deps: {
  extensionSchema?: Pick<ExtensionSchema, "pluginPrefixes"> | undefined;
  db: unknown;
  dialect: SupportedDialect;
  adapter: unknown;
}): Promise<void> {
  // Dynamic, as the owner repository is everywhere in this file: it sits on
  // cycles that close through this command.
  const { assertPluginPrefixesKeptIn } = await import(
    "../../domains/schema/ownership/plugin-prefix-check"
  );
  await assertPluginPrefixesKeptIn({
    prefixes: deps.extensionSchema?.pluginPrefixes,
    db: deps.db,
    dialect: deps.dialect,
    adapter: deps.adapter,
  });
}

/**
 * Phase 1.5 — plugin migration modules, between core and the app's files,
 * under the caller's lock. Plugins run first because an app migration may
 * index an entity table a plugin contributes. The first failure propagates
 * and stops Phase 2: later migrations assume a database state that was never
 * reached.
 *
 * Returns, besides the counts, the modules whose statements ran (`ran`), in order: the app's
 * files that run after them name them as applied before, where a busy table stops one.
 */
export async function runPluginPhase(
  deps: MigrateCoreDeps
): Promise<PluginMigrationRunResult & { readonly ran: readonly string[] }> {
  if (!deps.pluginMigrationSets || deps.pluginMigrationSets.length === 0) {
    return { applied: 0, adopted: 0, skipped: 0, ran: [] };
  }
  // Asked here as well as by `migrateCore`: `nextly plugins install` runs
  // this phase alone.
  await assertPluginPrefixesHold(deps);
  deps.logger.info("Phase 1.5: applying plugin migrations...");
  const dz = deps.adapter as unknown as DrizzleAdapter;
  const eventsRepo = new SchemaEventsRepository(deps.db, deps.dialect);
  // Applied plugin modules, read as `migrate --dry-run` reads them, so the
  // preview and the run cannot disagree about which modules are pending.
  const appliedShas = appliedPluginShas(await eventsRepo.listFileApplies());

  // Loaded here rather than imported at the top: both modules sit on cycles
  // that close through this command, and the file's existing convention for
  // that is a dynamic import at the point of use.
  const { SchemaOwnersRepository: OwnersRepo } = await import(
    "../../domains/schema/ownership/schema-owners-repository"
  );
  const owners = new OwnersRepo(deps.db, deps.dialect);
  // Table-level rows only: an element row shares its table's name, and in a
  // name-keyed map it would shadow the table row the drop guard compares.
  const ownerRows = new Map(
    (await owners.read())
      .filter(record => (record.elementKind ?? "table") === "table")
      .map(record => [record.tableName, record])
  );
  // Per-element ownership for the reconcile exclusion: a live element whose
  // row names a different stream is not this stream's business, and reading
  // it as drift would refuse an adoption over an index the plugin never
  // declared.
  const allRows = await owners.read();
  const elementStream = new Map<string, string>();
  for (const record of allRows) {
    if ((record.elementKind ?? "table") === "table") continue;
    // Keyed by KIND as well as name (`ownerRecordKey`): a column and an index
    // on one table can share a name, and a kind-blind key would let one
    // decide the other's stream.
    elementStream.set(ownerRecordKey(record), record.migratedBy);
  }
  // The modules this run ran, named by a busy table's report as the changes before the one that
  // stopped. A module waits for a busy table in tries as an app file does (`runUnitInTries`), its
  // ledger and owner rows written in `after` with its statements.
  const appliedModules: string[] = [];
  // The record of a module a busy table stopped waits for the ledger table one try at most.
  const moduleTryMs = deps.busyTable?.bounds.tryMs;
  const executeModule = buildSqlExecutor(
    dz,
    deps.dialect,
    deps.logger,
    withAppliedBefore(deps.busyTable, appliedModules)
  );
  const pluginExecuteSql: typeof executeModule = async (
    sqlText,
    unit,
    after
  ) => {
    // The upgrade's first change: a module whose statements run, its checks
    // passed. An adoption runs none.
    if (sqlText.trim() !== "") await deps.beforeFirstFile?.();
    const ran = await executeModule(sqlText, unit, after);
    // An adoption runs no statements and records a run of modules under its first one's name,
    // so only a module whose statements ran is named.
    if (sqlText.trim() !== "") appliedModules.push(unit.source);
    return ran;
  };
  const pluginOutcome = await runPluginMigrations(deps.pluginMigrationSets, {
    dialect: deps.dialect,
    appliedShas,
    declaredPlugins: deps.declaredPlugins,
    // The server about to run the modules judges their snapshots: a check it
    // ignores or an expression index it cannot build is refused before any
    // module applies one.
    serverConstructs: dz.getCapabilities(),
    // A key may reach a table the database already holds: an installed
    // dependency's, an adopted one.
    existingTables: async () => new Set(await safeListTables(deps.adapter)),
    // `--step` counts plugin modules first, as they run first; see
    // `appStepAfter` for the app files' share.
    limit: deps.step,
    owners: ownerRows,
    elementOwners: allRows,
    liveColumns: statements =>
      readLiveColumns(deps.db, deps.dialect, [statements]),
    liveElements: statements =>
      readLiveElements(deps.db, deps.dialect, [statements]),
    liveTables: statements =>
      readLiveTables(deps.db, deps.dialect, [statements]),
    liveIndexTables: statements =>
      readLiveIndexTables(deps.db, deps.dialect, [statements]),
    // The same before-run count an app file gets: a plugin's module reaches the shared runner
    // through this phase, not through `runFileMigrations`.
    // And the same unique-index check: a module making a column unique over repeated values is
    // refused before its first statement, as an app file is.
    refuseRequiredColumns: async (statements, source) => {
      await refuseRequiredColumnsOverNulls(
        deps.db,
        deps.dialect,
        statements,
        source
      );
      await refuseUniqueIndexesOverRepeats(
        deps.db,
        deps.dialect,
        statements,
        source
      );
    },
    introspect: async (names, stream) => {
      // Exactly the tables this module's snapshots name, as they stand now.
      // Not the app stream's comparable set: that is every collection, Single
      // and component table, which the plugin's snapshots never mention, so on
      // any database the app had already migrated each of them read as drift.
      const wanted = new Set(names);
      const managed = (await safeListTables(deps.adapter)).filter(name =>
        wanted.has(name)
      );
      const live = await introspectLiveSnapshot(deps.db, deps.dialect, managed);
      // Drop live elements another stream owns, so this plugin's comparison
      // sees only what its own stream claims.
      //
      // COLUMNS as well as indexes. When another plugin or the app contributes
      // a column to this plugin's table, the plugin's own module has
      // before/target snapshots that do not mention it while introspection
      // still returns it — so the live table matched neither side and a valid
      // upgrade was refused as drift. The registry has recorded
      // `elementKind: "column"` all along; this simply asks it.
      //
      // Foreign keys and checks too: a plugin depending on this one may add
      // either to its table, recorded as `fk` and `check` elements, and the
      // owner's next module must not read them as drift.
      const ownedByAnother = (
        kind: "column" | "index" | "fk" | "check",
        tableName: string,
        elementName: string
      ): boolean => {
        const owner = elementStream.get(
          ownerRecordKey({ tableName, elementKind: kind, elementName })
        );
        return owner !== undefined && owner !== stream;
      };

      for (const table of live.tables) {
        table.columns = table.columns.filter(
          column => !ownedByAnother("column", table.name, column.name)
        );
        if (table.indexes !== undefined) {
          table.indexes = table.indexes.filter(
            index => !ownedByAnother("index", table.name, index.name)
          );
        }
        if (table.foreignKeys !== undefined) {
          table.foreignKeys = table.foreignKeys.filter(
            fk => !ownedByAnother("fk", table.name, fk.name)
          );
        }
        if (table.checks !== undefined) {
          table.checks = table.checks.filter(
            check => !ownedByAnother("check", table.name, check.name)
          );
        }
      }
      return live;
    },
    executeSql: pluginExecuteSql,
    ...(moduleTryMs === undefined
      ? {}
      : {
          recordStopped: boundedStopRecord(dz, moduleTryMs),
        }),
    repo: eventsRepo,
    recordOwner: async ({
      pluginName,
      pluginVersion,
      schemaVersion,
      tables,
      db,
    }) => {
      // Through the handle the module's statements ran on, when it ran in a
      // transaction, so these rows commit or roll back with them.
      const store =
        db === undefined ? owners : new OwnersRepo(db, deps.dialect);
      // A module that leaves this plugin owning NOTHING still moved its
      // schema version, so the rows it already has carry the new one rather
      // than keep the old. They are carried forward rather than deleted:
      // they are what records that the tables were this plugin's, which the
      // drop guard and a later uninstall both still need. A plugin with no
      // rows at all (one that only ships data migrations) records nothing
      // here, and needs nothing: the boot gate reads the applied version
      // from the ledger.
      if (tables.length === 0) {
        // The rows its own modules carry: what it added to an entity's table rides the app's.
        const existing = (await store.read()).filter(
          row => row.ownerId === pluginName && carriedByPlugin(row, pluginName)
        );
        if (existing.length > 0) {
          await store.upsert(
            existing.map(row => ({
              ...row,
              ownerVersion: pluginVersion,
              schemaVersion,
            }))
          );
        }
        return;
      }

      const recorded = tables.map(tableName => ({
        tableName,
        ownerKind: "plugin" as const,
        ownerId: pluginName,
        migratedBy: `plugin:${pluginName}`,
        ownerVersion: pluginVersion,
        schemaVersion,
        state: "active" as const,
      }));
      // Through the registry's policy, which refuses a row naming a table
      // another owner holds. The runner refused such a module before it ran;
      // this decides again on the rows as they stand when the write happens.
      await createOwnerRegistry(store).record(recorded);
      // The drop guard reads `ownerRows` before every module, so it has to
      // learn what each module created as the run goes. Read once before the
      // phase, it did not know a table a dependency's module had just made,
      // and a later module in the same run could drop that table unchallenged.
      for (const row of recorded) ownerRows.set(row.tableName, row);
    },
  });
  // What each plugin's modules added to other owners' tables, claimed as
  // `syncElementOwners` claims it after every stream, and what a later module
  // stopped adding, retired. Here as well because `nextly plugins install`
  // runs this phase alone: without it, an install left the column or index
  // it added unclaimed, and so did a run of it again after one that stopped
  // between a module's ledger row and its owner rows, which skips the module
  // and repairs only its tables' rows. And a claim a later module's drop left
  // behind gave a same-named element another owner adds afterwards to this
  // plugin's stream, whose reconcile then refused the owner's next module as
  // drift. Only with the compiled schema, which alone says what is declared:
  // without it nothing can tell an element gone from the config.
  if (deps.extensionSchema !== undefined) {
    await syncElementOwners(
      deps,
      new Set(deps.pluginMigrationSets.map(set => set.pluginName))
    );
  }
  if (pluginOutcome.applied > 0 || pluginOutcome.adopted > 0) {
    deps.logger.success(
      `Plugin migrations: ${pluginOutcome.applied} applied, ${pluginOutcome.adopted} adopted, ${pluginOutcome.skipped} already recorded.`
    );
  }
  return { ...pluginOutcome, ran: [...appliedModules] };
}

/**
 * Refuse to migrate a plugin's tables when that plugin ships no migrations.
 *
 * A plugin that DOES ship migration modules is applied by the plugin phase.
 * One that declares tables and ships nothing to create them has no path to
 * production, and a run that proceeded would report success having created
 * none of them — the first sign being a query against a table nothing made.
 *
 * Narrowed from refusing every plugin table: that was correct while no plugin
 * could ship migrations at all, and became wrong the moment one could.
 */
function assertPluginTablesAreMigratable(
  extensionSchema: ExtensionSchema | undefined,
  pluginsWithMigrations: ReadonlySet<string>
): void {
  if (!extensionSchema) return;

  // Tables a plugin owns, and elements a plugin added to somebody else's
  // table. The second counts as much as the first: a plugin that only extends
  // a dependency's table owns no table of its own, so a table-only check let
  // it through and its column or index reached development through push and
  // production never.
  const unmigratable = [
    ...[...extensionSchema.owners.entries()]
      .filter(
        ([, owner]) =>
          owner.kind === "plugin" && !pluginsWithMigrations.has(owner.id)
      )
      .map(([name]) => name),
    ...[...extensionSchema.elementOwners.entries()].flatMap(
      ([table, elements]) =>
        elements
          .filter(
            element =>
              element.owner.kind === "plugin" &&
              !pluginsWithMigrations.has(element.owner.id)
          )
          .map(element => `${table}.${element.elementName}`)
    ),
  ];
  if (unmigratable.length === 0) return;

  throw new NextlyError({
    code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
    publicMessage:
      "A plugin declares tables or table elements but ships no migrations to create them. They exist in development through push; generate the plugin's migrations before deploying.",
    logContext: { tables: unmigratable },
  });
}

/**
 * `deps.refuseUnwrittenChanges`, which refuses a configuration holding a change no migration
 * records. Where it refuses, a retirement a stopped run left is finished first, under the lock, and
 * then the refusal ends the run: a configuration declaring a retired entity again must not keep the
 * run from removing what the retired one left, or the entity declared again would find it as its
 * own. Finishing is Phase 3 as every run takes it, from the migrations recorded applied, and only
 * where something is owed; a failure there is warned of, and the refusal still ends the run.
 */
async function refuseUnwrittenChangesOnceRetired(
  deps: MigrateCoreDeps
): Promise<void> {
  if (deps.refuseUnwrittenChanges === undefined) return;
  try {
    await deps.refuseUnwrittenChanges();
  } catch (refusal) {
    await finishRetirements(deps).catch((error: unknown) => {
      deps.logger.warn(
        `What a deleted entity left was not finished before the refusal below: ${
          error instanceof Error ? error.message : String(error)
        }.`
      );
    });
    throw refusal;
  }
}

/**
 * Finishes, under the lock, the retirements the applied migrations owe; nothing, and no lock, where
 * none is owed (`finishOwedRetirements`).
 */
async function finishRetirements(deps: MigrateCoreDeps): Promise<void> {
  await finishOwedRetirements(
    metadataArgsOf(deps, []),
    deps.reconcileMetadataFn ?? reconcileMigrationMetadata,
    work =>
      (deps.withLock ?? withMigrateLock)(
        deps.adapter as unknown as DrizzleAdapter,
        deps.dialect,
        work,
        lockOptionsOf(deps)
      )
  );
}

/**
 * Records "removed from code, data kept" for each plugin the database records that the
 * configuration no longer lists (`recordPluginsRemovedFromCode`), and names each. Only where the
 * run was asked to (`recordRemovedPlugins`) and knows every plugin the configuration lists.
 */
async function recordRemovedPlugins(deps: MigrateCoreDeps): Promise<void> {
  if (deps.recordRemovedPlugins !== true || deps.declaredPlugins === undefined)
    return;
  const { recordPluginsRemovedFromCode } = await import(
    "../../domains/schema/ownership/recorded-plugins"
  );
  const removed = await recordPluginsRemovedFromCode({
    adapter: deps.adapter as unknown as DrizzleAdapter,
    dialect: deps.dialect,
    configured: deps.declaredPlugins,
  });
  for (const name of removed) {
    deps.logger.info(
      `The plugin "${name}" is no longer in your config. Its tables and data are kept, and it is recorded as removed from code. To use them again, add it back and run \`nextly plugins install ${name}\`.`
    );
  }
}

/**
 * Marks orphaned the permissions a removal applied in an earlier run left unmarked
 * (`leftoverPermissionsOf`): its file was recorded applied by hand, or its run stopped first.
 */
async function markLeftoverPermissions(deps: MigrateCoreDeps): Promise<void> {
  if (deps.markOrphanedPermissions === undefined) return;
  const left = await leftoverPermissionsOf(metadataArgsOf(deps, []));
  if (left === undefined) return;
  await assertSchemaLockHeld();
  await deps.markOrphanedPermissions(left.scope, left.migration);
}

/**
 * Phase 3's arguments: the registry rows the applied migrations record, and what deleted entities
 * left, for `deps`' run, with the translations tables its judgement covered (`judgedLeftovers`).
 */
function metadataArgsOf(
  deps: MigrateCoreDeps,
  judgedLeftovers: readonly string[]
): Parameters<typeof reconcileMigrationMetadata>[0] {
  return {
    adapter: deps.adapter as unknown as DrizzleAdapter,
    db: deps.db,
    dialect: deps.dialect,
    migrationsDir: deps.migrationsDir,
    ...(deps.declared === undefined ? {} : { declared: deps.declared }),
    ...(deps.registryRows === undefined
      ? {}
      : { registryRows: deps.registryRows }),
    ...(deps.entitySources === undefined
      ? {}
      : { entitySources: deps.entitySources }),
    ...(deps.prepareLeftoverTables === undefined
      ? {}
      : { prepareLeftoverTables: deps.prepareLeftoverTables }),
    ...(judgedLeftovers.length === 0
      ? {}
      : { dropLeftoverTranslations: new Set(judgedLeftovers) }),
    logger: {
      info: (m: string) => deps.logger.debug(m),
      warn: (m: string) => deps.logger.warn(m),
      debug: (m: string) => deps.logger.debug(m),
    },
  };
}

/** The schema lock a run takes, as `nextly migrate` and the boot take it. */
function lockOptionsOf(
  deps: MigrateCoreDeps
): Parameters<typeof withMigrateLock>[3] {
  return {
    command: deps.lockCommand ?? "nextly migrate",
    mode: deps.lockMode ?? "wait",
    ttlSeconds: deps.ttlSeconds,
    waitMs: deps.lockWaitMs,
    // Off unless the caller asks: a boot, production or development, runs inside a server whose
    // shutdown may let the migration run on, and the lock must not be freed under it.
    releaseOnInterrupt: deps.lockReleaseOnInterrupt === true,
    isSettled: deps.isSettled,
    logger: {
      warn: m => deps.logger.warn(m),
      info: m => deps.logger.info(m),
    },
    // The run's own bounds, its flags among them, for a busy SQLite database met while the
    // lock is taken.
    ...(deps.busyTable === undefined
      ? {}
      : { busyBounds: deps.busyTable.bounds }),
  };
}

/**
 * Say what Phase 3 did, and what it could not do.
 *
 * Extracted from the command body because the reporting is four independent
 * decisions about one result — could the registries be read, what was recorded,
 * what is waiting for a migration to exist, what is waiting for one to run —
 * and interleaving them with the migrate flow made both harder to follow than
 * either is alone.
 */
function reportMetadataOutcome(
  metadata: MigrateCoreResult["metadata"],
  logger: CommandContext["logger"]
): void {
  const {
    marked,
    stillPending,
    awaitingMigration,
    unscopedMigrations,
    unreadable,
  } = metadata;

  if (unreadable.length > 0) {
    // Not a count of rows: this is "the sweep could not look". Reported
    // separately because zero repaired and zero readable are the same
    // number and opposite facts.
    logger.warn(
      `Could not read the ${unreadable.join(", ")} registry, so migration ` +
        `status was not reconciled. The tables are in place; re-run \`nextly migrate\`.`
    );
  }

  // Rows the registry source records that could not be written: each is
  // warned on as it fails, and named again here beside the run's outcome, so
  // a run that left them behind never reads as an up-to-date registry.
  if (metadata.rowsNotWritten.length > 0) {
    logger.warn(
      `${formatCount(metadata.rowsNotWritten.length, "registry row")} not brought to the newest applied snapshot: ${metadata.rowsNotWritten.join(", ")}. Re-run \`nextly migrate\` once the cause is fixed.`
    );
  }

  // The rows of entities an applied migration dropped, removed with it.
  if (metadata.rowsRemoved.length > 0) {
    logger.success(
      `${formatCount(metadata.rowsRemoved.length, "registry row")} of a dropped entity removed: ${metadata.rowsRemoved.join(", ")}.`
    );
  }

  // What deleted entities left in the tables every entity shares, removed once
  // their rows were gone: each entity named with what went.
  for (const line of metadata.leftoversRemoved) {
    logger.success(`Removed what the deleted ${line}.`);
  }

  if (marked > 0) {
    logger.success(
      `${formatCount(marked, "registry row")} recorded as applied.`
    );
  }

  /*
   * Split, because the two causes send an operator to different places. A row
   * whose table is absent is waiting for a migration to be GENERATED; a row
   * whose shape disagrees with the applied migrations has one generated and
   * not yet run, or has been edited since. One combined count says "something
   * is owed" and leaves them to guess which.
   */
  if (unscopedMigrations.length > 0) {
    /*
     * Named, because the remedy is to add one line to those files. Silence here
     * would leave an operator with rows recorded as migrated by a rule that
     * could not see the migration that changes them.
     */
    logger.warn(
      `${formatCount(unscopedMigrations.length, "pending migration")} name no collection, single or field group, ` +
        `so registry rows were recorded from their tables alone: ${unscopedMigrations.join(", ")}. ` +
        // Taken from the formatter rather than restated, because a remediation
        // that drifts from the format tells an operator to do something that
        // does not work — which is exactly how this line came to name only
        // `-- Collections:` while the template named all three.
        `${ENTITY_HEADER_GUIDANCE}.`
    );
  }

  const awaitingTable = stillPending - awaitingMigration;
  if (awaitingTable > 0) {
    logger.warn(
      `${formatCount(awaitingTable, "registry row")} still awaiting a migration. ` +
        `Run \`nextly migrate:create\` if the change has no migration yet.`
    );
  }
  if (awaitingMigration > 0) {
    logger.warn(
      `${formatCount(awaitingMigration, "registry row")} awaiting a migration that has not been applied. ` +
        `Run \`nextly migrate\` without --step to apply it.`
    );
  }
}

/**
 * What is left of `--step` for the app's files once the plugin phase has
 * recorded `pluginRecorded` modules, applied or adopted.
 *
 * `--step N` is "run only N migrations", and the plugin phase runs first, so
 * one budget is shared: handing the whole of it to each phase let
 * `--step 1` apply every pending plugin module and then an app file as well.
 * Undefined, as no limit, when no positive step was given — the meaning
 * `runFileMigrations` already gives an absent one. Zero means the app phase
 * must not run at all, which is why it is not passed on as a step: a zero
 * step reads as no limit there.
 */
function appStepAfter(
  step: number | undefined,
  pluginRecorded: number
): number | undefined {
  if (step === undefined || !(step > 0)) return undefined;
  return Math.max(0, step - pluginRecorded);
}

/**
 * One statement of the run's own steps, sent as the file runner sends one: refused once the run
 * has lost the schema lock (`assertSchemaLockHeld`), and marked with the lock's claim on the
 * servers (`markedForSchemaLock`), where a run taking over a lapsed lock looks for a statement of
 * the earlier holder still running. SQLite runs one writer at a time and reads a statement's
 * first word, so its statements go unmarked.
 */
async function executeHoldingSchemaLock(
  deps: MigrateCoreDeps,
  statement: string
): Promise<unknown> {
  await assertSchemaLockHeld();
  return (deps.adapter as unknown as DrizzleAdapter).executeQuery(
    deps.dialect === "sqlite" ? statement : markedForSchemaLock(statement)
  );
}

/**
 * Each one-to-one an earlier release left without its uniqueness gets it, judged on the
 * definitions the run's files just left, and refused, creating nothing, while any repeats a value
 * (`makeOneToOnesUnique`). A run `--step` stops short leaves it to one that runs every file; a
 * step of zero or less limits nothing, as the planners read it (`appStepAfter`).
 */
async function makeOneToOnesUniqueAfterFiles(
  deps: MigrateCoreDeps
): Promise<void> {
  if (appStepAfter(deps.step, 0) !== undefined) return;
  const { makeOneToOnesUnique } = await import(
    "../../domains/schema/migrate/one-to-one-uniques"
  );
  await makeOneToOnesUnique({
    db: deps.db,
    dialect: deps.dialect,
    executeQuery: statement => executeHoldingSchemaLock(deps, statement),
    logger: deps.logger,
  });
}

/**
 * Each inline UNIQUE an earlier release's Builder gave a one-to-one goes once no field makes its
 * column unique (`letGoOfEarlierInlineUniques`), judged, like the one-to-ones' uniqueness, on the
 * definitions the run's files just left; a run `--step` stops short leaves it to one that runs
 * every file.
 */
async function letGoOfEarlierInlineUniquesAfterFiles(
  deps: MigrateCoreDeps
): Promise<void> {
  if (appStepAfter(deps.step, 0) !== undefined) return;
  const { letGoOfEarlierInlineUniques } = await import(
    "../../domains/schema/migrate/earlier-inline-uniques"
  );
  await letGoOfEarlierInlineUniques({
    db: deps.db,
    dialect: deps.dialect,
    executeQuery: statement => executeHoldingSchemaLock(deps, statement),
    logger: deps.logger,
  });
}

/**
 * What runs before each app file applies: `first` once, before the first, and
 * then `each`, as the first run's steps give it. `undefined` when neither is.
 */
function beforeEachFile(
  first: (() => Promise<void>) | undefined,
  each: ((name: string) => Promise<void>) | undefined
): ((name: string) => Promise<void>) | undefined {
  if (first === undefined) return each;
  let started: Promise<void> | undefined;
  return async name => {
    await (started ??= first());
    await each?.(name);
  };
}

/**
 * Phases 1.5 and 2: the plugins' modules, then the app's files, under one
 * `--step` budget (`appStepAfter`).
 */
async function runMigrationStreams(
  deps: MigrateCoreDeps,
  runFiles: typeof runFileMigrations,
  judged: ReadonlyMap<string, string>,
  beforeApply?: (name: string) => Promise<void>,
  afterApply?: (applied: AppliedAppMigration) => Promise<void>
): Promise<{ pluginModulesApplied: number; applied: number }> {
  const pluginOutcome = await runPluginPhase(deps);
  const pluginModulesApplied = pluginOutcome.applied + pluginOutcome.adopted;
  const appStep = appStepAfter(deps.step, pluginModulesApplied);
  if (appStep === 0) {
    deps.logger.info(
      "Phase 2: skipped; --step was spent on plugin migrations."
    );
    return { pluginModulesApplied, applied: 0 };
  }
  deps.logger.info("Phase 2: applying user migrations...");
  const applied = await runFiles({
    adapter: deps.adapter,
    db: deps.db,
    dialect: deps.dialect,
    migrationsDir: deps.migrationsDir,
    step: appStep,
    logger: deps.logger,
    knownJunctions: deps.knownJunctions,
    declared: deps.declared,
    ...(deps.refuseUnrecognisedBuilderFiles === true
      ? { refuseUnrecognisedBuilderFiles: true }
      : {}),
    judged,
    ...(beforeApply === undefined ? {} : { beforeApply }),
    ...(deps.defaultLanguage === undefined
      ? {}
      : { defaultLanguage: deps.defaultLanguage }),
    ...(afterApply === undefined ? {} : { afterApply }),
    ...(deps.entitySources === undefined
      ? {}
      : { entitySources: deps.entitySources }),
    ...(deps.busyTable === undefined
      ? {}
      : {
          busyTable: deps.busyTable,
          // A file's busy-table stop names the plugin modules this run applied before it too.
          appliedBefore: pluginOutcome.ran,
        }),
    columnOverrides: overriddenColumns(deps.extensionSchema),
    ...(deps.extensionSchema === undefined
      ? {}
      : { extensionSchema: deps.extensionSchema }),
    ...(deps.declaredPlugins === undefined
      ? {}
      : { configuredPlugins: deps.declaredPlugins }),
  });
  return { pluginModulesApplied, applied };
}

/** The per-document columns every content table needs (`addDocumentColumns`). */
async function addDocumentColumnsFor(deps: MigrateCoreDeps): Promise<void> {
  await addDocumentColumns({
    db: deps.db,
    dialect: deps.dialect,
    logger: { info: m => deps.logger.info(m) },
  });
}

export async function migrateCore(
  deps: MigrateCoreDeps
): Promise<MigrateCoreResult> {
  // A test's stop points (`stopAt`), installed for this run alone: the run itself goes on below.
  if (deps.stopAt !== undefined) {
    const { stopAt, ...run } = deps;
    return withStopPoints(stopAt, () => migrateCore(run));
  }
  // Refused HERE rather than in `runMigrate`, because this function is also
  // reached from `runMigrationsOnBoot` and from boot-apply. A refusal in the
  // command alone would let a production boot apply migrations that silently
  // skip every plugin-owned table, and the first failure would be a query
  // against a table nothing created.
  assertPluginTablesAreMigratable(
    deps.extensionSchema,
    new Set(deps.pluginsWithMigrations ?? [])
  );
  // The history checks that need no database, before the lock is waited on:
  // a list edited by hand is refused with nothing changed.
  assertPluginListsSound(deps.pluginMigrationSets ?? []);
  // A plugin whose prefix moved since its tables were created, before the
  // lock and before any stream plans its tables under the new names.
  await assertPluginPrefixesHold(deps);
  // The ledger's old Builder marks in the declared names every reader below
  // reads the folder through: the command and the boot alike hand only what
  // is declared. Read again under the lock.
  deps = await withOldBuilderMarks(deps);
  // Each old Schema Builder file the run ignores, named once so a file that
  // merely carries the signature never vanishes without a word. Information:
  // the run does what it would without the file. The boot hands its own log.
  await nameOldBuilderFiles(deps);
  // The app's history, before the lock and anything else, in
  // `assertAppHistoryHolds`'s order: an older build stops with exit 3 while
  // the ledger records an app migration its folder lacks, an unresolved
  // attempt is named before any consent is asked, and an edited applied
  // file stops with exit 2. Read-only here, recording no checksum; asked
  // again under the lock, below, where no other run changes the ledger.
  const assertFilesPresent =
    deps.assertAppliedFilesPresentFn ?? assertAppliedFilesPresent;
  const refuseAttempts =
    deps.refuseUnresolvedAttemptsFn ?? refuseUnresolvedAppAttempts;
  const assertFilesUnchanged =
    deps.assertAppliedFilesUnchangedFn ?? assertAppliedFilesUnchanged;
  const historyArgs = {
    ...deps,
    command: deps.lockCommand ?? "nextly migrate",
  };
  await assertFilesPresent(historyArgs);
  await refuseAttempts(historyArgs);
  await assertFilesUnchanged({ ...historyArgs, recordChecksums: false });
  // And the history is one line: migrations written without each other are
  // refused before any of them applies, until a migration records the merge,
  // with those this database has applied, where it has, named as applied.
  await refuseForkedAppHistory(deps);
  // Before the lock as well: taking it creates the lock's own table on a
  // database that has none, and a refused run leaves the schema as it was. A
  // file another run records meanwhile is only refused once more.
  const refuseUnrecognised =
    deps.refuseUnrecognisedBuilderFilesFn ?? refuseUnrecognisedBuilderFiles;
  if (deps.refuseUnrecognisedBuilderFiles === true) {
    await refuseUnrecognised(deps);
  }
  // Before the lock too, reading only: a migration without registry metadata
  // ordered after one with it, or once the registry record exists, is
  // refused with nothing changed, since nothing would record the registry
  // after it. Asked again under the lock, below.
  await refuseMigrationsOutOfOrder(deps);
  // Once the folder and the ledger are known sound: a configuration ahead of
  // its migrations is refused, naming each change, before the lock or any
  // write. Asked once, since what it compares is the configuration and the
  // folder, which no other run changes.
  await refuseUnwrittenChangesOnceRetired(deps);
  // And a database that lacks what its applied migrations made, read-only;
  // asked again under the lock, below.
  await refuseFieldGroupHistoryBehindStorage(deps);
  await refuseDatabaseBehindLedger(deps);
  // An element on an entity's or a core table recorded for one plugin that another now adds is
  // refused here, before any statement, rather than once the files have applied.
  await refuseEntityOwnerHandoffs(deps);
  // Before the lock as well, so a person is asked without other runs waiting
  // on them; judged again under the lock, below, against the database as it
  // stands then, accepting only what was agreed here.
  const { agreement: agreedDeletions } = await judgeFileDeletions(deps);
  // The translations tables deleted entities left that the judgement under the lock covered, for
  // the metadata pass to drop (`judgeLeftoverTranslations`).
  let judgedLeftovers: readonly string[] = [];

  const reconcile = deps.reconcileCoreFn ?? reconcileCore;
  const runFiles = deps.runFileMigrationsFn ?? runFileMigrations;
  const reconcileMetadata =
    deps.reconcileMetadataFn ?? reconcileMigrationMetadata;
  const lock = deps.withLock ?? withMigrateLock;
  let applied = 0;
  let pluginModulesApplied = 0;
  let coreChanged = false;
  let metadata = {
    collectionsRegistered: 0,
    singlesRegistered: 0,
    fieldGroupsRegistered: 0,
    rowsNotWritten: [] as string[],
    rowsRemoved: [] as string[],
    leftoversRemoved: [] as string[],
    marked: 0,
    stillPending: 0,
    awaitingMigration: 0,
    unscopedMigrations: [] as string[],
    unreadable: [] as string[],
  };

  /**
   * Phase 3: the registry rows the applied migrations record, and the status
   * of the rows they settled. Called under the lock, after the files run, and
   * again when a file fails, so the migrations that did apply still have
   * their rows: the registry source is the newest APPLIED snapshot, which a
   * failed file never reaches.
   *
   * CAUGHT, and the command still succeeds. The DDL has landed by now, and
   * MySQL commits DDL implicitly, so there is no transaction to roll back
   * into: a bookkeeping failure leaves working tables beside a row that is
   * behind. Failing here would report a migration that worked as broken,
   * and the next invocation repairs the row because this runs every time.
   */
  const metadataArgs = () => metadataArgsOf(deps, judgedLeftovers);
  /**
   * The registry rows of the files that applied before one failed with `error`, except after a
   * test's stop at a point (`stop-points.ts`), which ends the run where it stands.
   */
  const recordMetadataAfter = async (error: unknown): Promise<void> => {
    if (!isStoppedAtPoint(error)) await recordMetadata();
  };
  const recordMetadata = async (): Promise<void> => {
    deps.logger.info("Phase 3: recording migration metadata...");
    try {
      metadata = await reconcileMetadata(metadataArgs());
    } catch (error) {
      // A run that lost the schema lock stops here: it is not a bookkeeping
      // failure to warn about and carry on from into Phase 4's writes. Nor is
      // a test's stop at a point (`stop-points.ts`).
      if (endsTheRun(error)) throw error;
      // The whole pass failed, so nothing was read: say so in the result
      // rather than returning zeroes that read like "nothing needed doing".
      metadata = {
        ...metadata,
        unreadable: ["collection", "single", "field group"],
      };
      deps.logger.warn(
        `Migration metadata was not recorded: ${
          error instanceof Error ? error.message : String(error)
        }. The tables are in place; run \`nextly migrate\` again to record it.`
      );
    }
  };
  /** Phase 4 on its own, after Phase 3 committed: see `MigrateCoreDeps.seedPermissions`. */
  const seedAccess = async (): Promise<void> => {
    if (deps.seedPermissions === undefined) return;
    deps.logger.info("Phase 4: adding permissions, roles and preset grants...");
    await assertSchemaLockHeld();
    await deps.seedPermissions();
  };
  /**
   * What an applied app migration orphans, as it applies (`MigrateCoreDeps.markOrphanedPermissions`):
   * its snapshot's declared permissions, for the owners it and the point before it speak for. The
   * registry record is read here, after the file, since a first run may have just committed it
   * before that file applied.
   */
  const markOrphans =
    deps.markOrphanedPermissions === undefined
      ? undefined
      : async (applied: AppliedAppMigration): Promise<void> => {
          const scope = orphanScopeOf({
            snapshot: applied.snapshot,
            before: applied.before,
            previous: applied.previous,
            record: await storedRegistryRecord(deps),
          });
          if (scope === undefined) return;
          await assertSchemaLockHeld();
          await deps.markOrphanedPermissions?.(scope, applied.name);
        };
  /**
   * What follows an applied app migration: its orphaned permissions marked, then the point a test
   * stops the run at once the file and that are done (`stop-points.ts`), since a later run passes
   * over a recorded file and nothing of it may be left for one.
   */
  const afterApplied = async (applied: AppliedAppMigration): Promise<void> => {
    await reachStopPoint(`${applied.name}.sql: permissions not marked yet`);
    await markOrphans?.(applied);
    await reachStopPoint(`${applied.name}.sql: recorded applied`);
  };
  const dz = deps.adapter as unknown as DrizzleAdapter;
  /**
   * Store the registry record on `tx` at the point the database is now at,
   * the newest applied app migration as the transaction reads the ledger,
   * with the registry baseline as the transaction holds it where that point
   * has no registry metadata (`registry-record.ts`). Returns the point.
   */
  const recordAtPoint = async (
    tx: TransactionContext,
    standings: readonly AppMigrationStanding[]
  ): Promise<string | null> => {
    const db = tx.getDrizzle();
    const point = newestAppliedAppMigration(
      await new SchemaEventsRepository(db, deps.dialect).listFileApplies()
    );
    const record: RegistryRecord = pointCarriesMetadata(standings, point)
      ? // No rows to keep, and the owned permissions all the same: that
        // point's snapshot may predate recording them.
        {
          point,
          ownedPermissions: await takeOwnedPermissions(db, deps.dialect),
        }
      : {
          point,
          baseline: await takeRegistryBaseline({
            adapter: dz,
            db,
            dialect: deps.dialect,
            logger: {
              debug: m => deps.logger.debug(m),
              info: m => deps.logger.debug(m),
              warn: m => deps.logger.warn(m),
              error: m => deps.logger.warn(m),
            },
          }),
        };
    await storeRegistryRecord(db, deps.dialect, record);
    return point;
  };
  /**
   * A first run's one commit where it writes the bookkeeping (`first-run.ts`):
   * the registry rows (from `configurationRows` where given, otherwise from the
   * registry source, the newest applied snapshot), then the permissions, roles
   * and preset grants, then the record, all in one transaction, so a stop
   * anywhere before it commits keeps none of it. A row that cannot be written
   * fails the whole commit rather than leave a record of rows not written.
   */
  const commitFirstRun = async (
    standings: readonly AppMigrationStanding[],
    configurationRows?: EntitySettingsRecord
  ): Promise<void> => {
    deps.logger.info(
      configurationRows === undefined
        ? "Phase 3: recording migration metadata..."
        : "Phase 3: writing the registry rows from the configuration..."
    );
    // A process that already started an instance (a test that booted one) has
    // the services a grants change reaches registered on that instance's own
    // connection, which would wait behind this transaction's locks. There the
    // permissions and grants are written just before the commit, as an
    // ordinary run writes them; `nextly migrate` starts none, and writes them
    // inside it.
    const seedInside = !container.has("adapter");
    if (!seedInside) await seedAccess();
    const committed = await writeRegistryRows(
      dz,
      async tx => {
        const recorded = await reconcileMetadata({
          ...metadataArgs(),
          ...(configurationRows === undefined ? {} : { configurationRows }),
        });
        const missed = [
          ...recorded.rowsNotWritten,
          ...recorded.unreadable.map(kind => `the ${kind} registry`),
        ];
        if (missed.length > 0) {
          throw new NextlyError({
            code: "INTERNAL_ERROR",
            publicMessage:
              `The first run on this release wrote none of its bookkeeping and no registry record: ` +
              `${missed.join(", ")} could not be written. Run \`nextly migrate\` again once the cause is fixed.`,
            logContext: { missed },
          });
        }
        if (seedInside) await seedAccess();
        return { recorded, point: await recordAtPoint(tx, standings) };
      },
      // Only rows written move the version's count (the pass reports its own);
      // the version names the point the record is at.
      { wrote: () => false, migration: ({ point }) => point }
    );
    metadata = committed.recorded;
    if (configurationRows !== undefined) {
      deps.logger.success(
        configurationRowsMessage(
          committed.recorded.collectionsRegistered +
            committed.recorded.singlesRegistered +
            committed.recorded.fieldGroupsRegistered,
          declaredRowCount(configurationRows)
        )
      );
    }
  };
  /**
   * A first run's record, committed on its own just before `migration`, the
   * first that carries the registry metadata, applies: the registry and the
   * live permissions as they stand become the baseline, and no row is written.
   */
  const commitRecordBefore = async (
    standings: readonly AppMigrationStanding[],
    migration: string
  ): Promise<void> => {
    await assertSchemaLockHeld();
    const point = await writeRegistryRows(
      dz,
      tx => recordAtPoint(tx, standings),
      { wrote: () => false }
    );
    deps.logger.info(
      `Registry record taken at ${point ?? "the point before any app migration"}, with the registry as it stands as its baseline, before ${migration}.sql applies.`
    );
  };
  const outcome = await lock(
    deps.adapter as unknown as DrizzleAdapter,
    deps.dialect,
    async () => {
      // Where a test stops or changes the run as it takes the lock.
      await reachStopPoint("schema lock held");
      // A Builder save left part-way first, on the records as they stand now that no other run
      // changes them: a save that started while this run waited for the lock refuses it.
      await deps.recheckSaveRecords?.();
      // Before anything changes the database, the core reconcile included:
      // a deploy refused after the core reconcile would leave core's tables
      // at a release that never ran.
      await assertPluginHistoriesHold(deps);
      // The marks as the ledger holds them now, which no other run changes
      // before this one writes: a mark withdrawn while this run waited is not
      // read as standing.
      deps = await withOldBuilderMarks(deps);
      const lockedHistory = {
        ...deps,
        command: deps.lockCommand ?? "nextly migrate",
      };
      // Under the lock, so the ledger read is the one no other run changes
      // before this one writes, and before Phase 1's first write: the
      // history checks of `assertAppHistoryHolds`, in its order.
      await assertFilesPresent(lockedHistory);
      await refuseAttempts(lockedHistory);
      // And again under the lock, before anything writes (the checksum check
      // below records a missing checksum): a file changed while this run
      // waited for the lock is judged as it now reads.
      if (deps.refuseUnrecognisedBuilderFiles === true) {
        await refuseUnrecognised(deps);
      }
      // The ordering refusal once more, on the ledger and the record no
      // other run changes now, and which first run this is, decided from
      // them alone (`first-run.ts`), so a run that stopped part-way is
      // finished by this one.
      const firstRun = firstRunSteps(
        deps,
        await refuseMigrationsOutOfOrder(deps),
        {
          commitFirstRun,
          commitRecordBefore,
          recordMetadata,
          seedAccess,
          ...retirementSteps(metadataArgs),
        }
      );
      // The takeover refusal once more, on the owner record no other run changes now: a run that
      // recorded a conflicting owner while this one waited is seen before any file runs.
      await refuseEntityOwnerHandoffs(deps);
      // A file that deletes data runs only with consent covering each
      // deletion, judged from the database this run holds the lock on. The
      // files run only as they were judged here (`assertRunsAsJudged`).
      const { files: judgedFiles, leftovers } = await judgeFileDeletions(
        deps,
        agreedDeletions
      );
      judgedLeftovers = leftovers;
      // And the history as one line, read again under the lock and after the
      // files this run applies were read from the folder: a migration written
      // beside another while the run waited is among those files only if it
      // is in the folder now, where this reads it, before the first write.
      await refuseForkedAppHistory(deps);
      // An applied file edited since it ran is refused here too, before the
      // first write; one recorded without a checksum gets its checksum.
      await (deps.assertAppliedFilesUnchangedFn ?? assertAppliedFilesUnchanged)(
        {
          ...deps,
          command: deps.lockCommand ?? "nextly migrate",
        }
      );
      // The ledger as no other run changes it now: what it says applied is
      // still in the database, before Phase 1's first write.
      await refuseFieldGroupHistoryBehindStorage(deps);
      await refuseDatabaseBehindLedger(deps);
      deps.logger.info("Phase 1: reconciling core schema...");
      // Resolved here, where a failure can still fail the command cleanly. The
      // core schema is a desired shape, so naming a registry the database does
      // not have is an instruction to create it — and an empty legacy registry
      // beside a populated migrated one is preferred by every reader.
      const { newSiteNaming, fieldGroupRegistryTable } =
        await phaseOneFieldGroupRegistry(deps);
      // DETECTED rather than asserted: a caller of this seam may hand an
      // adapter without these operations, and a cast to a shape with
      // `tableExists` would then call `undefined`, a TypeError that skips the
      // whole migration phase. The cleanup already reports itself as skipped
      // when these are absent, so omitting them degrades to a note instead of
      // a crash.
      const retiredOps = deps.adapter as unknown as {
        tableExists?: (table: string) => Promise<boolean>;
        executeQuery?: (sql: string) => Promise<unknown>;
      };
      const canDropRetired =
        typeof retiredOps.tableExists === "function" &&
        typeof retiredOps.executeQuery === "function";
      const r = await reconcile({
        db: deps.db,
        dialect: deps.dialect,
        fieldGroupRegistryTable,
        // What hooks contributed to the core tables: carried by the app's
        // migrations, so the reconcile sets them aside when comparing, and
        // its push reaches a state that includes the ones already live.
        ...(deps.extensionSchema !== undefined
          ? { contributions: deps.extensionSchema }
          : {}),
        // And what a plugin taken out of the config added to them, kept the same way.
        keptElements: await keptPluginElementsOf(
          deps.db,
          deps.dialect,
          deps.declaredPlugins
        ),
        logger: {
          info: m => deps.logger.debug(m),
          warn: m => deps.logger.warn(m),
        },
        allowDestructive: deps.allowDestructive,
        // What the core upgrade deletes was listed and agreed with the files'
        // before the lock; the reconcile judges it again here, against the
        // core tables under this lock, accepting only what was agreed or what
        // the consent covers. The development boot's run (`allowDestructive`)
        // drops nothing and is not judged.
        ...(deps.allowDestructive === true
          ? {}
          : {
              judgeDeletions: (deletions: readonly Deletion[]) =>
                judgeCoreDeletionsAgreed(deps, deletions, agreedDeletions),
            }),
        ...(deps.dropRetiredAuthTables === true
          ? { dropRetiredAuthTables: true }
          : {}),
        ...(deps.allowDropNonEmptyRetired === true
          ? { allowDropNonEmptyRetired: true }
          : {}),
        // The operations the retired-table drop needs. Without them the
        // cleanup returned at its first guard, so the documented
        // NEXTLY_DROP_RETIRED_AUTH_TABLES flow dropped nothing and said nothing.
        // Passed as a group: half of them is not a usable cleanup, and the
        // guard reads their absence as "this caller is not asking for it".
        ...(canDropRetired
          ? {
              tableExists: (table: string) =>
                (retiredOps.tableExists as (t: string) => Promise<boolean>)(
                  table
                ),
              countRows: async (
                database: unknown,
                d: SupportedDialect,
                table: string
              ) => {
                const { countRows } = await import(
                  "../../domains/schema/pipeline/classifier/count-helpers"
                );
                return countRows(database, d, table);
              },
              executeSql: (sql: string) =>
                (retiredOps.executeQuery as (s: string) => Promise<unknown>)(
                  sql
                ),
            }
          : {}),
        ensureLedger: deps.ensureLedger,
      });
      coreChanged = r.changed;
      await recordNewDatabaseNaming(deps, newSiteNaming);
      // With the run's first write behind it, and every refusal it makes
      // before writing passed, the marks it owes.
      await (deps.markOldBuilderFilesFn ?? markOldBuilderFiles)(deps);

      // A first run's commit before anything applies, where an applied
      // migration already carries the registry metadata (`firstRunSteps`).
      await firstRun.beforeFiles();

      // Before the app's files as well as after them (below, once Phase 3 has
      // recorded the registry): a file written after these columns existed may
      // rebuild a SQLite table, copying them from the live one.
      await (deps.documentColumnsFn ?? addDocumentColumnsFor)(deps);
      await recordAppTableOwners(deps);
      try {
        ({ pluginModulesApplied, applied } = await runMigrationStreams(
          deps,
          runFiles,
          judgedFiles,
          beforeEachFile(deps.beforeFirstFile, firstRun.beforeApply),
          afterApplied
        ));
      } catch (error) {
        // A file failed after earlier ones applied: their registry rows are
        // still written, from the newest snapshot that did apply, before the
        // failure ends the run. So are the owner rows of what the files that
        // committed made: only what the database holds is recorded.
        await recordMetadataAfter(error);
        await recordOwnersAfter(deps, error);
        throw error;
      }

      // Element rows for contributed elements: written AFTER every stream has
      // applied, so a row exists exactly when the element does — then rows
      // whose element is gone from both the config and the database are
      // retired, so a reused name is never attributed to a stream that no
      // longer holds it. Each stream's reconcile ignores elements it does not
      // own, which is what these rows say.
      await (deps.syncElementOwnersFn ?? syncElementOwners)(deps);

      // Each one-to-one an earlier release left without its uniqueness gets it
      // (`makeOneToOnesUniqueAfterFiles`).
      await makeOneToOnesUniqueAfterFiles(deps);

      // What the caller must hold true before the registry records the files' metadata.
      await deps.beforeMetadata?.();

      /*
       * Phase 3 — make the registry agree with the migrations Phase 2 just
       * applied (`recordMetadata`).
       *
       * 🔴 Inside the lock. The development boot runs a snapshot pass of its
       * own after this one, outside the lock, because several dev-server
       * workers race there (`registerMigrationMetadata`). A run of this
       * function already holds the lock, so this sweep cannot interleave with
       * another migrate and needs no conflict tolerance of its own.
       */
      //
      // A first run that finds no migration carrying the registry metadata
      // writes the rows from the configuration instead, with Phase 4 and the
      // record, in one commit, once no app migration is pending: the record
      // is taken at the point the run ends at, and a migration still pending
      // without the metadata could not apply after it.
      await firstRun.recordMetadata();

      // After Phase 3, which removes a dropped entity's registry row, and before Phase 4, which
      // makes live what the configuration declares.
      await markLeftoverPermissions(deps);

      // Each inline UNIQUE an earlier release gave a one-to-one no field makes unique any more goes
      // (`letGoOfEarlierInlineUniquesAfterFiles`). After Phase 3: a Builder row its own database left
      // `pending` is judged once this run has recorded it applied, not left to the next run.
      await letGoOfEarlierInlineUniquesAfterFiles(deps);

      // After the files and after Phase 3: a file written before these
      // columns creates tables without them, and an entity whose registry
      // row only Phase 3 records is found only once it has.
      await (deps.documentColumnsFn ?? addDocumentColumnsFor)(deps);

      // Phase 4, still inside the lock: the permissions of the entities whose rows Phase 3 just
      // wrote, with core's, the app's and the plugins', then the roles and the preset grants
      // computed from them. Under the lock so no other run sets them from another state between.
      // A first run's commit above has done it already (`firstRunSteps`).
      await firstRun.seedAccess();

      // Last, once everything the run applies has applied: each plugin taken out of the config
      // is recorded "removed from code, data kept", and nothing of its data is touched.
      await recordRemovedPlugins(deps);
    },
    lockOptionsOf(deps)
  );

  return {
    applied,
    pluginModulesApplied,
    coreChanged,
    ran: outcome.ran,
    metadata,
  };
}

/** The steps of a run that finish retirements earlier runs left, from its Phase 3 arguments. */
function retirementSteps(
  metadataArgs: () => Parameters<typeof reconcileMigrationMetadata>[0]
): {
  retiredDocumentEvents: () => Promise<void>;
  settleRetirements: () => Promise<void>;
} {
  return {
    retiredDocumentEvents: () =>
      deletionEventsOfRetiredDocuments(metadataArgs()),
    settleRetirements: () =>
      settleRetiredDocumentEvents(metadataArgs(), "down"),
  };
}

/**
 * The steps a first run takes around the files (`first-run.ts`), decided once
 * under the lock from the record and the migrations as found there. A run with
 * the record, or one whose caller writes no record (`MigrateCoreDeps.firstRun`
 * absent), takes none of them.
 *
 * - `beforeFiles`: where an applied migration already carries the registry
 *   metadata, the rows from it, the permissions and grants, and the record at
 *   that point, as one commit, before anything applies.
 * - `beforeApply`: where a pending one carries it and none applied does, the
 *   record, with the registry as it stands as its baseline, just before that
 *   migration applies.
 * - `recordMetadata`: where none carries it, once no app migration is pending,
 *   the rows from the configuration, the permissions and grants, and the
 *   record, as one commit, in place of the run's own Phase 3; otherwise Phase
 *   3. A migration still pending without the metadata could not apply after a
 *   record taken now, so with one pending nothing is committed and the next
 *   run decides afresh.
 * - `seedAccess`: Phase 4, unless that commit has written it.
 */
function firstRunSteps(
  deps: MigrateCoreDeps,
  found: {
    record: RegistryRecord | undefined;
    standings: AppMigrationStanding[];
  },
  commits: {
    commitFirstRun: (
      standings: readonly AppMigrationStanding[],
      configurationRows?: EntitySettingsRecord
    ) => Promise<void>;
    commitRecordBefore: (
      standings: readonly AppMigrationStanding[],
      migration: string
    ) => Promise<void>;
    /** The run's own Phase 3. */
    recordMetadata: () => Promise<void>;
    /** The run's own Phase 4. */
    seedAccess: () => Promise<void>;
    /**
     * The deletion events a retired entity's documents owe (`retired-documents.ts`), which Phase 3
     * records once its registry write commits: after the first run's commit, which stands in for
     * it, they are recorded on their own, and before the files, those of a DOWN.
     */
    retiredDocumentEvents: () => Promise<void>;
    /**
     * The same, failing when it cannot finish: before any file applies, so a file a DOWN's capture
     * waits on is not applied again over it.
     */
    settleRetirements: () => Promise<void>;
  }
): {
  beforeFiles: () => Promise<void>;
  beforeApply: ((name: string) => Promise<void>) | undefined;
  recordMetadata: () => Promise<void>;
  seedAccess: () => Promise<void>;
} {
  const { standings } = found;
  const plan: FirstRun =
    deps.firstRun === undefined
      ? { kind: "recorded" }
      : firstRunOf(found.record !== undefined, standings);
  const configurationRows = deps.firstRun?.configurationRows;
  // Whether the first run's commit wrote the bookkeeping, Phase 4 included.
  let committed = false;
  /** Whether this run writes its rows from the configuration, now the files are done. */
  const fromConfiguration = async (): Promise<boolean> => {
    if (plan.kind !== "from-configuration" || !configurationRows) return false;
    const pending = await findPendingFiles(
      deps.adapter,
      deps.db,
      deps.dialect,
      deps.migrationsDir,
      deps.logger,
      deps.declared
    );
    return pending.length === 0;
  };
  return {
    beforeFiles: async () => {
      // What a stopped `migrate:down` left to record is settled before any file applies again.
      await commits.settleRetirements();
      if (plan.kind === "from-applied-snapshot") {
        await commits.commitFirstRun(standings);
      }
    },
    beforeApply:
      plan.kind === "before-migration"
        ? async name => {
            if (name === plan.migration) {
              await commits.commitRecordBefore(standings, plan.migration);
            }
          }
        : undefined,
    recordMetadata: async () => {
      if (configurationRows !== undefined && (await fromConfiguration())) {
        await commits.commitFirstRun(standings, configurationRows());
        committed = true;
        await commits.retiredDocumentEvents();
        return;
      }
      await commits.recordMetadata();
    },
    seedAccess: async () => {
      if (!committed) await commits.seedAccess();
    },
  };
}

/**
 * Refuses, reading only, where the database lacks a table or column the newest
 * applied snapshot of the app's stream, or of a declared plugin's, records
 * (`MigrateCoreDeps.refuseDatabaseBehind`). Every stream is read before the
 * refusal, so one run names everything missing.
 */
async function refuseDatabaseBehindLedger(
  deps: MigrateCoreDeps
): Promise<void> {
  if (deps.refuseDatabaseBehind !== true) return;
  const refusal = databaseBehindError([
    ...(await missingFromAppStream(deps)),
    ...(await missingFromPluginStreams(deps)),
  ]);
  if (refusal !== undefined) throw refusal;
}

/**
 * What `snapshots`, one stream's applied snapshots in run order, record that
 * the database lacks. A core table the reconcile makes again bare is marked
 * (`remade`), so the stream's columns on it are named even where the whole
 * table is gone.
 */
async function missingFromStream(
  deps: Pick<MigrateCoreDeps, "db" | "dialect">,
  snapshots: readonly AppliedSnapshot[]
): Promise<MissingFromDatabase[]> {
  const newest = snapshots.at(-1);
  if (newest === undefined || newest.snapshot.tables.length === 0) return [];
  const remade = coreTableNames(deps.dialect);
  const live = await liveColumnNames(
    deps.db,
    deps.dialect,
    newest.snapshot.tables.map(table => table.name)
  );
  return missingFromDatabase(
    snapshots.map(entry => ({ ...entry, remade })),
    live
  );
}

/**
 * The app's stream. Nextly's own tables are left to the core reconcile, which
 * brings them to this release whatever a snapshot froze of them; the columns
 * the app's migrations added to one are the app's, and are checked.
 */
async function missingFromAppStream(
  deps: MigrateCoreDeps
): Promise<MissingFromDatabase[]> {
  // The app migrations in run order, as the files are discovered.
  const files = await listMigrationFiles(
    deps.adapter,
    deps.db,
    deps.dialect,
    deps.migrationsDir,
    deps.logger,
    deps.declared
  );
  const appliedInOrder = files
    .filter(entry => entry.applied)
    .map(entry => entry.file.name);
  if (appliedInOrder.length === 0) return [];
  const applied = new Set(appliedInOrder);
  const core = coreTableNames(deps.dialect);
  const snapshots = (
    await appliedSnapshotsOf(deps.migrationsDir, sql =>
      Promise.resolve(applied.has(sql.replace(/\.sql$/, "")))
    )
  ).map(entry => ({
    ...entry,
    snapshot: {
      ...entry.snapshot,
      // A core table the app contributed to stays: `appOwnedTables` has
      // narrowed it to the app's own columns, which the core reconcile sets
      // aside and never makes again. Nextly's own columns are not in it.
      tables: entry.snapshot.tables.filter(
        table =>
          !core.has(table.name) || entry.foreign?.has(table.name) === true
      ),
    },
  }));
  // With the move to the current names still to apply, the database already holds the field
  // groups under them, so the legacy snapshots are read as the storage migration renamed them.
  const compared = await underDatabaseFieldGroupNames(
    deps.adapter as unknown as DrizzleAdapter,
    snapshots
  );
  // An applied migration with no snapshot of its own (`migrate:create --blank`, a translations
  // file) ordered after the newest applied snapshot may have dropped or renamed what that snapshot
  // records, and no snapshot says what it left. The database's end state cannot be read from the
  // files then, so nothing is named rather than a table or column it removed on purpose.
  if (appliedInOrder.at(-1) !== snapshots.at(-1)?.migration) return [];
  return missingFromStream(deps, compared);
}

/**
 * The field-group registry Phase 1 reconciles core with. A database this run sets up for the first
 * time starts its field groups on the names its history keeps them under
 * (`newDatabaseFieldGroupNaming`, then `newSiteNaming`); every other keeps the registry it holds.
 */
async function phaseOneFieldGroupRegistry(
  deps: Pick<MigrateCoreDeps, "db" | "dialect" | "migrationsDir"> & {
    adapter?: unknown;
  }
) {
  const newSiteNaming = await newDatabaseFieldGroupNaming({
    adapter: deps.adapter,
    migrationsDir: deps.migrationsDir,
  });
  const fieldGroupRegistryTable =
    newSiteNaming === undefined
      ? await resolveRegistryNameFromCatalog({
          dialect: deps.dialect,
          getDrizzle: <T>() => deps.db as T,
        })
      : storageNamesFor(newSiteNaming).registryTable;
  return { newSiteNaming, fieldGroupRegistryTable };
}

/**
 * A new database on the current names records that its field groups are settled there, as a first
 * start records it, so `migrate:field-groups` finds nothing to do.
 */
async function recordNewDatabaseNaming(
  deps: MigrateCoreDeps,
  newSiteNaming: FieldGroupNaming | undefined
): Promise<void> {
  if (newSiteNaming !== "current") return;
  const { recordNewSiteOnCurrentNames } = await import(
    "../../domains/field-groups/services/field-group-new-site"
  );
  await recordNewSiteOnCurrentNames(
    deps.adapter as unknown as DrizzleAdapter,
    serviceLoggerOf(deps.logger)
  );
}

/**
 * Refuses, before anything applies, a database whose field groups moved to the current names
 * while the history's newest applied file is still on the legacy ones and the next file is not
 * the one that moves it (`refuseMovedStorageBehindLegacyHistory`), and one holding a field-group
 * table an earlier release created after the move, on the legacy type column the history does not
 * record (`refuseTypeColumnsHistoryDoesNotRecord`). Run on every migrate run, the development
 * start's included: unlike the comparison of the database with its ledger, which only some runs
 * make, a legacy file applied to moved storage writes under names the registry no longer has.
 */
async function refuseFieldGroupHistoryBehindStorage(
  deps: MigrateCoreDeps
): Promise<void> {
  const files = await listMigrationFiles(
    deps.adapter,
    deps.db,
    deps.dialect,
    deps.migrationsDir,
    deps.logger,
    deps.declared
  );
  const metaDir = resolve(deps.migrationsDir, "meta");
  for (const entry of [...files].reverse()) {
    if (!entry.applied) continue;
    const newest = await loadTargetSnapshot(metaDir, entry.file.name);
    if (newest === null) continue;
    const next = await nextPendingSnapshot(deps.migrationsDir, files);
    const adapter = deps.adapter as unknown as DrizzleAdapter;
    await refuseMovedStorageBehindLegacyHistory({
      adapter,
      newestApplied: snapshotFieldGroupNaming(newest),
      newestRecordsFieldGroups: snapshotRecordsFieldGroups(newest),
      pending: await pendingFieldGroupFiles(metaDir, files),
    });
    // What the run holds the database to: the newest applied file, and the move of the history
    // where it is the next to apply.
    const heldTo =
      next !== null && isFieldGroupTransition(newest, next)
        ? [newest, next]
        : [newest];
    await refuseTypeColumnsHistoryDoesNotRecord({
      adapter,
      snapshots: heldTo.map(file => ({
        snapshot: file.snapshot,
        fieldGroupNaming: snapshotFieldGroupNaming(file),
      })),
    });
    return;
  }
}

/**
 * Every app file still to apply, in order, with the field-group names its snapshot records and
 * whether it records a field group at all: what tells a moved database's run whether a pending
 * file is planned against names the database does not keep its field groups under.
 */
async function pendingFieldGroupFiles(
  metaDir: string,
  files: ReadonlyArray<{ applied: boolean; file: { name: string } }>
): Promise<PendingFieldGroupFile[]> {
  const pending: PendingFieldGroupFile[] = [];
  for (const entry of files) {
    if (entry.applied) continue;
    const snapshot = await loadTargetSnapshot(metaDir, entry.file.name);
    pending.push({
      file: `${entry.file.name}.sql`,
      naming:
        snapshot === null ? undefined : snapshotFieldGroupNaming(snapshot),
      recordsFieldGroups:
        snapshot !== null && snapshotRecordsFieldGroups(snapshot),
    });
  }
  return pending;
}

/**
 * The snapshot of the next app file to apply, where it has one: what tells a moved database's run
 * whether the file in front of it is the one that moves the history.
 */
async function nextPendingSnapshot(
  migrationsDir: string,
  files: ReadonlyArray<{ applied: boolean; file: { name: string } }>
): Promise<SnapshotFile | null> {
  const next = files.find(entry => !entry.applied);
  if (next === undefined) return null;
  return loadTargetSnapshot(resolve(migrationsDir, "meta"), next.file.name);
}

/**
 * Each declared plugin's stream: what its newest applied module records. A
 * plugin's modules all carry their snapshot, so the newest applied one is the
 * stream's end state. Reads the ledger only when a plugin ships modules.
 */
async function missingFromPluginStreams(
  deps: MigrateCoreDeps
): Promise<MissingFromDatabase[]> {
  const sets = deps.pluginMigrationSets ?? [];
  if (sets.length === 0) return [];
  // A module rewritten since it ran is refused as a changed history before
  // its snapshot is read: what it now says it made is not what ran.
  await assertPluginHistoriesHold(deps);
  const applied = await (
    deps.appliedPluginModulesFn ?? (() => appliedPluginModules(deps))
  )();
  if (applied.size === 0) return [];
  const missing: MissingFromDatabase[] = [];
  for (const set of sets) {
    missing.push(
      ...(await missingFromStream(
        deps,
        appliedPluginSnapshots({
          pluginName: set.pluginName,
          migrations: set.migrations,
          isApplied: key => applied.has(key),
          dialect: deps.dialect,
        })
      ))
    );
  }
  return missing;
}

/**
 * Each app migration in run order, with whether the ledger records it applied
 * and what its snapshot says of the registry (`snapshotMetadataOf`).
 */
async function appMigrationStandings(
  deps: MigrateCoreDeps
): Promise<AppMigrationStanding[]> {
  const metaDir = resolve(deps.migrationsDir, "meta");
  const standings: AppMigrationStanding[] = [];
  for (const { file, applied } of await listMigrationFiles(
    deps.adapter,
    deps.db,
    deps.dialect,
    deps.migrationsDir,
    deps.logger,
    deps.declared
  )) {
    standings.push({
      name: file.name,
      applied,
      metadata: snapshotMetadataOf(
        await loadTargetSnapshot(metaDir, file.name)
      ),
    });
  }
  return standings;
}

/**
 * The stored registry record, or undefined where none is: on a database whose
 * `nextly_meta` does not exist yet, which the core reconcile creates, there
 * is none to read. A record that cannot be read is refused, never taken for
 * an absent one (`readRegistryRecord`). An adapter offering no table check
 * (a test's) reads as none.
 */
async function storedRegistryRecord(
  deps: MigrateCoreDeps
): Promise<RegistryRecord | undefined> {
  const { tableExists } = deps.adapter as unknown as {
    tableExists?: (table: string) => Promise<boolean>;
  };
  if (typeof tableExists !== "function") return undefined;
  if (!(await tableExists.call(deps.adapter, "nextly_meta"))) return undefined;
  return readRegistryRecord(deps.db, deps.dialect);
}

/**
 * Refuses a pending migration without registry metadata where nothing would
 * record the registry after it (`refuseMigrationsWithoutMetadata`), reading
 * only, and returns the record and the migrations it read.
 */
async function refuseMigrationsOutOfOrder(deps: MigrateCoreDeps): Promise<{
  record: RegistryRecord | undefined;
  standings: AppMigrationStanding[];
}> {
  const record = await storedRegistryRecord(deps);
  const standings = await appMigrationStandings(deps);
  refuseMigrationsWithoutMetadata(record !== undefined, standings);
  return { record, standings };
}

/**
 * Refuses, reading only, while an app migration file in the folder has an
 * unresolved attempt that may have stopped part-way (`refuseUnresolvedAttempts`):
 * its statements are judged from the live database, and the operator records
 * with `migrate:resolve` what they did about them. Every command that runs or
 * rolls back app migrations asks this before its first write: `nextly migrate`
 * and the boot migrate step through `migrateCore`, and `migrate:down`.
 *
 * A database with no ledger yet has no attempt to refuse on.
 */
export async function refuseUnresolvedAppAttempts(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  logger: CommandContext["logger"];
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /** The command refusing, as the operator typed it. */
  command: string;
}): Promise<void> {
  const history = await readAppHistory(args);
  if (history === undefined) return;
  const { files, rows } = history;
  await refuseUnresolvedAttempts({
    files: files.map(m => ({
      filename: `${m.name}.sql`,
      upSql: m.upSql,
      downSql: m.downSql,
      transaction: m.transaction,
      checksum: m.checksum,
      // A file moving fields out of translation says exactly how to tell
      // whether it landed.
      ...(m.localization?.kind === "shared"
        ? {
            advice: sharedFileRecoveryAdvice(
              `${m.name}.sql`,
              m.localization.spec
            ),
          }
        : {}),
    })),
    rows,
    dialect: args.dialect,
    readLive: statements => readLiveSchema(args.db, args.dialect, statements),
    command: args.command,
  });
}

/**
 * Refuses, before the run changes anything, an app migration file it would
 * apply that deletes data (`pendingRunDeletions`, read from the files'
 * statements for this dialect, never from a header, each file against the
 * schema as the files before it leave it) unless the consent covers every
 * deletion in it, naming the file and each deletion (`judgeRunDeletions`).
 *
 * Asked twice. Before the lock (`agreed` absent), a person at a terminal is
 * shown every file's deletions, each file named above its own, and asked once
 * for the whole run; a decline stops the run with nothing changed. Under the
 * lock (`agreed` given), the files are judged again against
 * the database as it stands then, and only what was agreed is accepted without
 * asking: anything new is refused rather than asked about while other runs
 * wait. Returns the deletions agreed to.
 *
 * Every pending file within `--step` is judged; the plugin modules a run
 * applies first may leave the step fewer app files than that, so this can ask
 * about a file the run then leaves for the next one, never miss one it runs.
 */
async function judgeFileDeletions(
  deps: MigrateCoreDeps,
  agreed?: Agreement
): Promise<{
  agreement: Agreement;
  files: ReadonlyMap<string, string>;
  /** The translations tables deleted entities left that this judgement covered. */
  leftovers: readonly string[];
}> {
  const consent = runConsent(deps);
  const listed = await listMigrationFiles(
    deps.adapter,
    deps.db,
    deps.dialect,
    deps.migrationsDir,
    deps.logger
  );
  const plan = fileRunPlan(listed, deps.step);
  // Each deletion keeps the file it comes from, by identity, for the listing
  // and for binding an agreement to the file as it stands.
  const sources = new Map<Deletion, DeletionSource>();
  // What the core upgrade deletes comes first, as the core upgrade runs
  // first, listed under its own heading and asked about in the same question.
  // Read before the lock only: under it, the core reconcile judges its own
  // deletions against this agreement (`judgeCoreDeletionsAgreed`), from the
  // one diff it applies.
  if (agreed === undefined) {
    for (const deletion of await coreRunDeletions(deps)) {
      sources.set(deletion, coreUpgradeSource(deletion));
    }
  }
  // The plugin modules a run applies first, then the app files within the
  // step, read as one run in that order.
  const fileUnits = listed.flatMap(({ file }) =>
    plan.runs.has(file) ? [fileUnit(file, deps.dialect)] : []
  );
  const modules = await moduleUnits(deps);
  // A module or file renaming a column or a table onto one already there is refused here, before
  // any statement and before anyone is asked to consent to the run: on MySQL, which commits each
  // schema statement as it runs, the database's own refusal would stop the unit part-way. Asked
  // with this judgement both times, so again under the lock against the database as it stands.
  // Only what this run reaches is judged: the modules, then the files the step leaves them
  // (`appFileUnits`). A rename after another change to the same table in the run is left to the
  // runner's failure (`renamesOntoTakenTargets`).
  await refuseRenamesOntoTakenTargets(
    [
      ...modules,
      ...appFileUnits(
        listed,
        appStepAfter(deps.step, modules.length),
        deps.dialect
      ),
    ],
    deps.db,
    deps.dialect
  );
  // So is a file whose snapshot says an entity is removed while its statements do not plainly drop
  // its table: nothing would say whether its documents ended (`retired-entities.ts`).
  await refuseUnsettledRetirements(
    listed.map(({ file }) => file),
    new Set(appFilesInStep(listed, appStepAfter(deps.step, modules.length))),
    resolve(deps.migrationsDir, "meta"),
    deps.dialect
  );
  // A file turning translation on or off whose move would lose a column's comment, character set
  // or collation is refused here too, before any statement (`refuseMigrationFilesLosingDefinition`).
  await refuseMigrationFilesLosingDefinition(
    // The files the step leaves the run after the modules, as the rename refusal above judges.
    appFilesInStep(listed, appStepAfter(deps.step, modules.length)),
    deps.db,
    deps.dialect
  );
  // A file whose answers are decided in another language than this database's default settles other
  // rows than the ones they were given for, so it is refused here too, before any statement and
  // before anyone is asked to consent to what it deletes (`refuseAnswersInAnotherLanguage`). One
  // with no entry to settle here is not.
  await refuseAnswersInAnotherLanguage(
    appFilesInStep(listed, appStepAfter(deps.step, modules.length)),
    {
      units: [
        ...modules,
        ...appFileUnits(
          listed,
          appStepAfter(deps.step, modules.length),
          deps.dialect
        ),
      ],
      adapter: deps.adapter as unknown as DrizzleAdapter,
      db: deps.db,
      dialect: deps.dialect,
    },
    () => defaultLanguageOf(deps)
  );
  const units = [...modules, ...fileUnits];
  // The translations tables deleted entities left standing, asked about with the files' deletions
  // and dropped by the metadata pass once covered: a table drop runs only under the consent.
  const leftovers =
    deps.judgeLeftoverTranslations === true
      ? await leftoverTranslationsOf(
          deps,
          // The app files the run applies, from the window it runs them in: plugin modules
          // take their part of a step first (`appStepAfter`), as the run applies them.
          new Set(
            appFileUnits(
              listed,
              appStepAfter(deps.step, modules.length),
              deps.dialect
            ).map(unit => unit.label)
          )
        )
      : [];
  if (leftovers.length > 0) {
    const source = deletionSource(
      LEFTOVER_TRANSLATIONS_LABEL,
      leftovers.map(left => left.table).join("\n")
    );
    for (const deletion of await leftoverDeletions(leftovers, deps)) {
      sources.set(deletion, source);
    }
  }
  // A file's drop of a declared Single's column an earlier release made under the wrong name
  // carries why, so the listing and the refusal name it as the development push does.
  const reasonOf = strandedDropReason(deps.declaredSingles, deps.dialect);
  for (const { unit, deletions } of await pendingRunDeletions(
    units,
    deps.db,
    deps.dialect,
    { adapter: deps.adapter, migrationsDir: deps.migrationsDir },
    // This run reconciles Nextly's own tables first (Phase 1), before a module or a file.
    true
  )) {
    const source = deletionSource(unit.label, unit.text);
    // A drop of a declared Single's column an earlier release misnamed says why first. Then an
    // app file's removed column names the departed plugins' indexes it takes; a plugin module's
    // deletions are its own plugin's (`going-index-consent.ts`).
    const reasoned = deletions.map(deletion =>
      withDropReason(deletion, reasonOf)
    );
    const named = fileUnits.includes(unit)
      ? await fileDeletionsNamingGoingIndexes({
          deletions: reasoned,
          label: unit.label,
          db: deps.db,
          dialect: deps.dialect,
          extensionSchema: deps.extensionSchema ?? null,
          configuredPlugins: deps.declaredPlugins,
        })
      : reasoned;
    for (const deletion of named) sources.set(deletion, source);
  }
  // A refusal, or a no at the terminal (`DATA_LOSS_DECLINED`, exit 1),
  // throws before anything changes.
  const agreement = await judgeRunDeletions({
    sources,
    consent,
    agreed,
    interactive: deps.interactive,
    askToDelete: deps.askToDelete,
    warn: line => deps.logger.warn(line),
    notice:
      sources.size === 0
        ? undefined
        : await eventTriggerNotice(eventTriggersOf(deps)),
  });
  // Each app file judged, by filename, with the digest of the UP judged.
  const files = new Map(
    fileUnits.map(unit => [unit.label, textDigest(unit.text)])
  );
  return { agreement, files, leftovers: leftovers.map(left => left.table) };
}

/** The database's default language, as the run was given it or as Settings stores it. */
function defaultLanguageOf(
  deps: Pick<MigrateCoreDeps, "adapter" | "defaultLanguage">
): Promise<string> {
  return (
    deps.defaultLanguage?.() ??
    siteDefaultLanguage(deps.adapter as unknown as DrizzleAdapter, {})
  );
}

/** The word a deletion's reason names each kind of entity by. */
const KIND_WORDS: Record<SettingsEntityKind, string> = {
  collection: "collection",
  single: "Single",
  fieldGroup: "field group",
};

/**
 * The translations tables the entities the run's migrations dropped left
 * standing (`leftoverTranslationsTables`), read from the history the run ends
 * at: the applied records and `runFiles`, the app files this run applies. An
 * entity a pending file of the run makes again is not dropped there, so its
 * old table is not asked about, as the metadata pass, reading the same history
 * once the files have run, would not drop it. None where it cannot be read.
 */
async function leftoverTranslationsOf(
  target: Pick<MigrateCoreDeps, "adapter" | "db" | "dialect" | "migrationsDir">,
  runFiles: ReadonlySet<string>
): Promise<LeftoverTranslations[]> {
  // A database without the ledger yet (a first run) has applied no file, so
  // no deleted entity left anything; the ledger is not read where it is absent.
  const hasLedger = await (
    target.adapter as unknown as {
      tableExists: (n: string) => Promise<boolean>;
    }
  ).tableExists("nextly_schema_events");
  if (!hasLedger) return [];
  // One read of the ledger answers every snapshot's file (`appliedFileReader`).
  const isApplied = new SchemaEventsRepository(
    target.db,
    target.dialect
  ).appliedFileReader();
  const source = await readRegistrySource({
    migrationsDir: target.migrationsDir,
    isApplied: async filename =>
      runFiles.has(filename) || (await isApplied(filename)),
  });
  if (source.kind !== "snapshot") return [];
  return leftoverTranslationsTables({
    adapter: target.adapter as unknown as DrizzleAdapter,
    chain: source.chain ?? [source.entities],
  });
}

/** The heading a run lists the translations tables deleted entities left under. */
const LEFTOVER_TRANSLATIONS_LABEL = "tables deleted entities left";

/**
 * The deletion each table in `leftovers` is listed and judged as: named for
 * the entity it belonged to, covered as that entity's table's translations,
 * and counted (`countDeletions`) so the listing says how many rows go.
 */
async function leftoverDeletions(
  leftovers: readonly LeftoverTranslations[],
  target: Pick<MigrateCoreDeps, "db" | "dialect">
): Promise<Deletion[]> {
  return countDeletions(
    leftovers.map(left => ({
      kind: "table" as const,
      table: left.table,
      translates: left.translates,
      reason: `left by the deleted ${KIND_WORDS[left.kind]} "${left.slug}"`,
    })),
    target.db,
    target.dialect
  );
}

/**
 * The run's consent: the command's, or from the environment alone, as a boot
 * reads it. NEXTLY_ALLOW_CORE_DESTRUCTIVE is honoured, as deprecated, for
 * Nextly's own tables only.
 */
function runConsent(deps: MigrateCoreDeps): DataLossConsent {
  return (
    deps.consent ??
    resolveDataLossConsent({
      env: process.env,
      honours: ["NEXTLY_ALLOW_CORE_DESTRUCTIVE"],
    })
  );
}

/**
 * What the run's core upgrade would delete (`planCoreDeletions`), read from
 * the database as it stands. None for the development boot's run, which keeps
 * what it would delete (`allowDestructive`).
 */
async function coreRunDeletions(deps: MigrateCoreDeps): Promise<Deletion[]> {
  if (deps.allowDestructive === true) return [];
  const plan = deps.planCoreDeletionsFn ?? planCoreDeletions;
  return plan({
    db: deps.db,
    dialect: deps.dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog({
      dialect: deps.dialect,
      getDrizzle: <T>() => deps.db as T,
    }),
    ...(deps.extensionSchema !== undefined
      ? { contributions: deps.extensionSchema }
      : {}),
    keptElements: await keptPluginElementsOf(
      deps.db,
      deps.dialect,
      deps.declaredPlugins
    ),
  });
}

/**
 * What a plugin the configuration no longer lists added to other owners' tables, as the owner
 * rows record it (`readKeptPluginElements`): what the core upgrade sets aside and keeps. None where
 * the caller does not know which plugins the configuration lists, as before. A record that cannot
 * be read refuses the run as the other readers of that record do (`readingOthersElements`): what
 * the upgrade would then drop is unknown.
 */
async function keptPluginElementsOf(
  db: unknown,
  dialect: SupportedDialect,
  configured: ReadonlySet<string> | undefined
): Promise<KeptPluginElement[]> {
  if (configured === undefined) return [];
  const { readKeptPluginElements } = await import(
    "../../domains/schema/ownership/recorded-plugins"
  );
  return readingOthersElements("The database", () =>
    readKeptPluginElements(db, dialect, configured)
  );
}

/**
 * The core upgrade's deletions as its reconcile finds them under the lock,
 * accepted only where the run's judgement before the lock agreed to them
 * (`agreed`), or the consent covers them; otherwise refused, naming each.
 */
async function judgeCoreDeletionsAgreed(
  deps: MigrateCoreDeps,
  deletions: readonly Deletion[],
  agreed: Agreement
): Promise<void> {
  await judgeCoreDeletions({
    deletions,
    consent: runConsent(deps),
    agreed,
    warn: line => deps.logger.warn(line),
  });
}

/** How a run reads the database's DDL event triggers: injected, or from the catalog. */
function eventTriggersOf(
  deps: Pick<MigrateCoreDeps, "readEventTriggersFn" | "db" | "dialect">
): () => Promise<readonly string[]> {
  return (
    deps.readEventTriggersFn ??
    (() => readDdlEventTriggers(deps.db, deps.dialect))
  );
}

/** One unit of a run as its consent judges it: its name in the listing, its text (for binding an agreement) and its statements. */
interface RunUnit {
  label: string;
  text: string;
  statements: string[];
  /** A plugin module's: what the rename check reads of where a run may adopt it (`RenameUnit.adoptableAt`). */
  adoptableAt?: readonly SchemaShape[];
}

/**
 * The app files a run applies after its plugin modules have spent their share
 * of `--step` (`step`, from `appStepAfter`), as units of the run: none when the
 * modules spend all of it.
 */
function appFileUnits(
  listed: readonly { file: ParsedMigration; applied: boolean }[],
  step: number | undefined,
  dialect: SupportedDialect
): RunUnit[] {
  return appFilesInStep(listed, step).map(file => fileUnit(file, dialect));
}

/**
 * The app files a run applies within `step` (`appStepAfter`), in order: none when the plugins'
 * modules took the whole step. One window for every judgement of the run's app files.
 */
function appFilesInStep(
  listed: readonly { file: ParsedMigration; applied: boolean }[],
  step: number | undefined
): ParsedMigration[] {
  if (step === 0) return [];
  const plan = fileRunPlan(listed, step);
  return listed.flatMap(({ file }) => (plan.runs.has(file) ? [file] : []));
}

/** An app migration file as a unit of the run: its UP section. */
function fileUnit(file: ParsedMigration, dialect: SupportedDialect): RunUnit {
  return {
    label: `${file.name}.sql`,
    text: file.upSql,
    statements: splitSqlStatements(file.upSql, dialect, file),
  };
}

/**
 * The plugin modules a run applies before the app files, in that order, as
 * units of the run (`pendingPluginModules`), read against the applied
 * checksums the history checks read.
 */
async function moduleUnits(deps: MigrateCoreDeps): Promise<RunUnit[]> {
  const lists = deps.pluginMigrationSets ?? [];
  if (lists.length === 0) return [];
  const applied = await (
    deps.appliedPluginModulesFn ?? (() => appliedPluginModules(deps))
  )();
  return pluginModuleUnits(lists, applied, deps.step, deps.dialect);
}

/**
 * What the pending modules of `sets` delete, judged as one run in the order a
 * run applies them (`pluginModuleUnits`, over the ledger's applied
 * checksums): what `plugins install` asks consent for before it applies
 * them, as `nextly migrate` does for the same modules.
 */
export async function pendingPluginDeletions(
  sets: readonly PluginMigrationSet[],
  deps: Pick<MigrateCoreDeps, "adapter" | "db" | "dialect">
): Promise<{ label: string; text: string; deletions: Deletion[] }[]> {
  const applied = await appliedPluginModules(deps);
  const units = pluginModuleUnits(sets, applied, undefined, deps.dialect);
  // The modules' renames, judged as `nextly migrate` judges a run's before any statement: an
  // install applies the same modules through the same phase, so a module renaming onto a name
  // already there is refused before it starts (`refuseRenamesOntoTakenTargets`).
  await refuseRenamesOntoTakenTargets(units, deps.db, deps.dialect);
  // An install runs the modules alone: nothing makes Nextly's own tables first.
  return (
    await pendingRunDeletions(units, deps.db, deps.dialect, undefined, false)
  ).map(({ unit, deletions }) => ({
    label: unit.label,
    text: unit.text,
    deletions,
  }));
}

/**
 * The pending plugin modules over `applied`, within `step`, as units of the
 * run (`pendingPluginModules`): what the consent gate and `migrate --dry-run`
 * both judge, so the two cannot read different modules.
 */
function pluginModuleUnits(
  lists: readonly PluginMigrationSet[],
  applied: ReadonlyMap<string, string | null>,
  step: number | undefined,
  dialect: SupportedDialect
): RunUnit[] {
  const pending = pendingPluginModules(lists, applied, step);
  // Every pending module, past the step as well: a run looks for where the database stands over
  // a plugin's whole history before the step caps what it records.
  const allPending = pendingPluginModules(lists, applied, undefined);
  const pluginOf = (migration: PluginMigration) =>
    lists.find(set => set.migrations.includes(migration));
  return pending.map(({ filename, migration }) => {
    const statements = pluginModuleStatements(migration, dialect, "up");
    // Where a run may find the database already standing and adopt the module without running
    // it: the tables it leaves behind (`moduleTargetTables`, its own and those it contributes to)
    // and each later pending module's of the same plugin, within the step or past it. Read only by the rename check (`refuseRenamesOntoTakenTargets`); the runner
    // decides adoption itself.
    const at = allPending.findIndex(later => later.migration === migration);
    const adoptableAt = allPending
      .slice(at)
      .filter(later => pluginOf(later.migration) === pluginOf(migration))
      .map(later => ({
        tables: moduleTargetTables(later.migration, dialect),
      }));
    return {
      label: filename,
      text: statements.join("\n;\n"),
      statements,
      adoptableAt,
    };
  });
}

/**
 * Nextly's own tables as the run's first phase makes them, by the names the deletion facts
 * use: the core schema's, with the field-group registry under the name that phase gives it
 * (`phaseOneFieldGroupRegistry`, the one answer both take): on a database that holds nothing,
 * the one its history begins on. Read from the catalog alone, an empty database names the legacy
 * registry, and the rows of a field group's file went to a table the run did not know for its own.
 * None where that name could not be read, so nothing is taken for made that may not be.
 */
async function coreTablesTheRunMakes(
  deps: Parameters<typeof phaseOneFieldGroupRegistry>[0]
): Promise<ReadonlySet<string>> {
  try {
    const { fieldGroupRegistryTable } = await phaseOneFieldGroupRegistry(deps);
    return new Set(
      getCoreTableNames({ fieldGroupRegistryTable }).map(name =>
        name.toLowerCase()
      )
    );
  } catch {
    return new Set();
  }
}

/**
 * What each unit of a run deletes, the run read as one list
 * (`runDeletions`): a unit is judged against the schema as the units before
 * it leave it, so a table an earlier one creates holds only what the run
 * put there. The live facts are read once, for every unit's statements.
 *
 * With `entities`, as `nextly migrate` judges its run, each deletion in a
 * table a collection or Single owns belongs to its main table, and a unit
 * dropping an entity's main table lists the entity's rows in shared tables,
 * counted (`withEntityCoverage`): a consent naming the main table covers all
 * of it. `entities.adapter` finds the field groups' tables; the entity's
 * rows in shared tables are listed only where the snapshot the run ends at no
 * longer records it (`retiredByRun`, over `entities.migrationsDir`).
 */
async function pendingRunDeletions(
  units: readonly RunUnit[],
  db: unknown,
  dialect: SupportedDialect,
  entities: { adapter?: unknown; migrationsDir: string } | undefined,
  /**
   * Whether the run these units belong to makes Nextly's own tables before any of them runs:
   * `nextly migrate` and a start's migrations do, in their first phase (the core reconcile),
   * so a registry row a unit writes on a database that holds nothing lands in a plain new
   * table. An install of a plugin's modules makes nothing first, and passes no `entities`, which
   * name the folder the run's history is in.
   */
  makesCoreTablesFirst: boolean
): Promise<{ unit: RunUnit; deletions: Deletion[] }[]> {
  const lists = units.map(unit => unit.statements);
  const facts = await readDeletionFacts(
    db,
    dialect,
    runStatements(lists),
    makesCoreTablesFirst && entities !== undefined
      ? {
          madeBeforeTheFiles: await coreTablesTheRunMakes({
            db,
            dialect,
            ...entities,
          }),
        }
      : {}
  );
  const read = runDeletions(lists, dialect, facts);
  const retires =
    entities === undefined
      ? undefined
      : await retiredByRun(
          resolve(entities.migrationsDir, "meta"),
          units.map(unit => unit.label.replace(/\.sql$/, ""))
        );
  const perUnit =
    entities === undefined
      ? read
      : await withEntityCoverage(read, {
          db,
          dialect,
          adapter: entities.adapter,
          ...(retires === undefined ? {} : { retires }),
        });
  return units.map((unit, at) => ({ unit, deletions: perUnit[at] ?? [] }));
}

/**
 * A column drop with what `reasonOf` knows of its column as its reason, where it has no reason
 * yet and `reasonOf` says anything; every other deletion as it is. The reason only explains: the
 * deletion's key, which the consent and an agreement match by, does not read it.
 */
function withDropReason(
  deletion: Deletion,
  reasonOf: (table: string, column: string) => string | undefined
): Deletion {
  if (deletion.kind !== "column" || deletion.reason !== undefined) {
    return deletion;
  }
  const reason = reasonOf(deletion.table, deletion.column);
  return reason === undefined ? deletion : { ...deletion, reason };
}

/**
 * The consent a file that deletes data needs, at the command line: from the
 * flag or the environment, with a person at a terminal asked instead.
 */
function commandLineConsent(
  options: Pick<MigrateCommandOptions, "acceptDataLoss">,
  logger: CommandContext["logger"]
): Pick<MigrateCoreDeps, "consent" | "interactive" | "askToDelete"> {
  return {
    consent: migrateConsent(options, m => logger.warn(m)),
    interactive: canPrompt(),
    askToDelete: askToDeleteInTerminal,
  };
}

/**
 * `nextly migrate`'s consent: `--accept-data-loss` or
 * `NEXTLY_ACCEPT_DATA_LOSS`. `NEXTLY_ALLOW_CORE_DESTRUCTIVE` is honoured for
 * what it always covered, Nextly's own tables, and so never covers an app
 * migration's deletion.
 */
function migrateConsent(
  options: Pick<MigrateCommandOptions, "acceptDataLoss">,
  warn: (message: string) => void
): DataLossConsent {
  return readDataLossConsent({
    flag: options.acceptDataLoss,
    honours: ["NEXTLY_ALLOW_CORE_DESTRUCTIVE"],
    warn,
  });
}

/** What the history checks read: how `readAppHistory` is asked. */
interface AppHistoryArgs {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  logger: CommandContext["logger"];
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
}

/**
 * The app's migration files as the run reads them, and every attempt and
 * outcome row of the ledger, for the history checks made before a run's
 * first write. Undefined where the database has no ledger yet: nothing ran,
 * so there is nothing to check.
 */
async function readAppHistory(args: AppHistoryArgs): Promise<
  | {
      files: ParsedMigration[];
      rows: SchemaEventRow[];
      /** The files whose removal `migrate:resolve --removed` recorded. */
      removed: ReadonlySet<string>;
      repo: SchemaEventsRepository;
      oldBuilder: OldBuilderLedger;
    }
  | undefined
> {
  const hasLedger = await (
    args.adapter as unknown as { tableExists: (n: string) => Promise<boolean> }
  ).tableExists("nextly_schema_events");
  if (!hasLedger) return undefined;
  const repo = new SchemaEventsRepository(args.db, args.dialect);
  const allRows = [
    ...(await repo.listFileApplies()),
    ...(await repo.listFailedRollbacks()),
  ];
  const oldBuilder = await readOldBuilderLedger(args, repo, allRows);
  // An old Builder file's rows are not an app migration's, for any check.
  const rows = allRows.filter(
    row => row.filename === null || !oldBuilder.ignoredRows.has(row.filename)
  );
  // Read under the marks the judgement above read, so the files compared and
  // the rows ignored are of one reading.
  const files = await discoverMigrations(
    args.migrationsDir,
    args.logger,
    args.dialect,
    "app",
    { ...args.declared, marks: oldBuilder.marked }
  );
  // A removal stands for the applied outcome it was recorded after.
  const removed = removedOnPurpose(rows, await repo.listFileRemovals());
  return { files, rows, removed, repo, oldBuilder };
}

/**
 * Those of `adopted`, the indexes a file adopts, that are on a table
 * `before`, the snapshot before the file, holds: the ones the comparison of
 * the database with the file's sides leaves out. One on a table the file
 * itself creates stays in it.
 */
function adoptedOnTablesOf<T extends { table: string }>(
  before: NextlySchemaSnapshot,
  adopted: readonly T[]
): T[] {
  const held = new Set(before.tables.map(table => table.name.toLowerCase()));
  return adopted.filter(index => held.has(index.table));
}

/**
 * Refuses a forked history of the app's migrations (`history-line.ts`),
 * read-only: the folder's snapshots, and the migrations the ledger records
 * applied where the database has a ledger.
 */
async function refuseForkedAppHistory(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
}): Promise<void> {
  // Detected, not assumed: a caller of the run's seam may hand an adapter
  // without this operation, which then has no ledger to read.
  const probe = args.adapter as unknown as {
    tableExists?: (table: string) => Promise<boolean>;
  };
  const hasLedger =
    typeof probe.tableExists === "function" &&
    (await probe.tableExists("nextly_schema_events"));
  const applied = hasLedger
    ? appliedAppMigrations(
        await new SchemaEventsRepository(
          args.db,
          args.dialect
        ).listFileApplies()
      )
    : new Set<string>();
  await refuseForkedHistory(args.migrationsDir, applied);
}

/**
 * Every check of the app's history a command that runs, records or rolls back
 * app migrations, or changes core tables, makes before its first write, in
 * the order an older build's operator needs them: an applied migration the
 * folder lacks (exit 3), an unresolved attempt, then an applied file edited
 * since it ran (exit 2). `recordChecksums` false (a dry run) leaves the
 * checksum of an applied row that has none unrecorded, so nothing is written.
 */
export async function assertAppHistoryHolds(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
    recordChecksums?: boolean;
  }
): Promise<void> {
  await assertAppliedFilesPresent(args);
  await refuseUnresolvedAppAttempts(args);
  await assertAppliedFilesUnchanged(args);
}

/**
 * Refuses, before the run's first write, while the ledger holds an app
 * migration this build's folder lacks that is applied, or that has an
 * unresolved attempt: a newer build migrated the database, or tried to, or the
 * file was removed. The command exits with code 3 (`migrateExitCode`), naming
 * each one. A migration's state is its latest outcome (`migrationStanding`);
 * an applied one whose removal `migrate:resolve --removed` recorded is not
 * missing, and a plugin's rows are never an app migration's.
 */
export async function assertAppliedFilesPresent(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
  }
): Promise<void> {
  const history = await readAppHistory(args);
  if (history !== undefined) refuseMissing(history, args.command);
}

/**
 * `assertAppliedFilesPresent`'s judgement of one read of the ledger and the
 * folder, so a check reading them again for its own question (the checksums)
 * judges presence from the same read.
 */
function refuseMissing(
  history: NonNullable<Awaited<ReturnType<typeof readAppHistory>>>,
  command: string
): void {
  const inFolder = new Set(history.files.map(m => `${m.name}.sql`));
  // The app's rows the folder has no file for, each migration's standing read
  // as every rule reads it; a plugin's rows are its own stream's.
  const absent = standingsByFilename(
    history.rows.filter(
      row =>
        row.filename !== null &&
        !isPluginLedgerRow(row.filename) &&
        !inFolder.has(row.filename)
    )
  );
  const missing: string[] = [];
  const tried: string[] = [];
  for (const filename of [...absent.keys()].sort()) {
    const standing = absent.get(filename);
    if (standing?.unresolvedAttempt !== undefined) tried.push(filename);
    else if (standing?.state === "applied" && !history.removed.has(filename)) {
      missing.push(filename);
    }
  }
  if (missing.length > 0 || tried.length > 0) {
    throw appliedFilesMissing(command, missing, tried);
  }
}

/** The command that adopts a database as the start of its history, as its refusals name it. */
const BASELINE_COMMAND = "nextly migrate:baseline";

/** Each file named in backticks, separated by commas. */
function namedFiles(files: readonly string[]): string {
  return files.map(f => `\`${f}\``).join(", ");
}

/**
 * The refusal for app migrations the folder lacks (`MIGRATION_MISSING`):
 * `missing`, applied, and `tried`, with an unresolved attempt a newer build
 * left, each said with its own reason and its own way out.
 */
export function appliedFilesMissing(
  command: string,
  missing: readonly string[],
  tried: readonly string[]
): CliError {
  const whats: string[] = [];
  const whys: string[] = [];
  const nexts: string[] = [];
  if (missing.length > 0) {
    whats.push(
      `the ledger records ${formatCount(missing.length, "applied migration")} this build's migrations folder lacks (${namedFiles(missing)})`
    );
    whys.push(
      "A newer build has migrated this database, or a file was removed from the folder after it ran."
    );
    nexts.push(
      // A baseline adopts the database as the start of a history, so an applied migration it
      // keeps would stand before that start: it is recorded rolled back, its tables adopted,
      // rather than recorded removed and still applied, which the baseline refuses next.
      command === BASELINE_COMMAND
        ? "Deploy the build that holds the files, or put them back, and run `nextly migrate` instead. If their files are gone for good and the database is to be adopted as it stands, record each rolled back with `nextly migrate:resolve --rolled-back <file> --file-missing`, which runs nothing and keeps every table, then run `nextly migrate:baseline` again."
        : "Deploy the build that holds the files, or put them back. If a file was removed on purpose, record that with `nextly migrate:resolve --removed <file>`: the migration stays applied, and is never run again if its file returns."
    );
  }
  if (tried.length > 0) {
    whats.push(
      `${formatCount(tried.length, "migration")} this build's folder lacks ${tried.length === 1 ? "has" : "have"} an unresolved attempt (${namedFiles(tried)})`
    );
    whys.push(
      "A newer build tried it and did not finish, so the database may hold part of it."
    );
    nexts.push(
      "Deploy the build that holds the file and let it finish; or reverse what of it ran and record it with `nextly migrate:resolve --rolled-back <file> --file-missing`."
    );
  }
  const what = whats.join("; and ");
  return new CliError("MIGRATION_MISSING", {
    what: `${what.charAt(0).toUpperCase()}${what.slice(1)}, so \`${command}\` ran nothing.`,
    why: whys.join(" "),
    next: nexts.join(" "),
    context: { files: [...missing], unresolved: [...tried] },
  });
}

/**
 * Refuses a pending file that has a Schema Builder name and no snapshot but
 * is not recognised as an earlier Builder's (`classifyMigrationFile`'s
 * "partial"), naming each with the part of the signature it lacks and the
 * fix. Its statements are old Builder SQL that no snapshot checks, and the
 * signature cannot know every file an earlier Builder wrote, so a file it
 * does not recognise stops the run rather than running unchecked. One with a
 * snapshot, or an ordinary name, is judged as any migration.
 */
async function refuseUnrecognisedBuilderFiles(
  deps: AppHistoryArgs
): Promise<void> {
  const folder = await readMigrationFolder(
    deps.migrationsDir,
    deps.dialect,
    deps.declared
  );
  const snapshotless = folder.partialBuilderFiles.filter(
    file => !file.lacks.includes("snapshot")
  );
  if (snapshotless.length === 0) return;
  // The pending files as the run and the dry run find them, so all agree,
  // each by the file its dialect selects: a migration may exist only as one
  // dialect's variant, and only the file that would run is judged.
  const pending = new Set(
    (
      await findPendingFiles(
        deps.adapter,
        deps.db,
        deps.dialect,
        deps.migrationsDir,
        deps.logger,
        deps.declared
      )
    ).map(m => basename(m.filePath))
  );
  const refused = snapshotless.filter(file => pending.has(file.file));
  if (refused.length === 0) return;
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_SNAPSHOT_MISSING",
    publicMessage:
      `nextly migrate does not apply a file with a Schema Builder name that is not recognised as an earlier Builder's: ` +
      refused
        .map(file => `${file.file}, which ${partialBuilderFileLacks(file)}`)
        .join("; ") +
      ". " +
      refused.map(file => builderMigrationRemedy(file.file)).join(" "),
    logContext: { files: refused.map(file => file.file) },
  });
}

/** Names each old Schema Builder file in the folder (`oldBuilderFileLine`). */
async function nameOldBuilderFiles(
  args: Pick<
    AppHistoryArgs,
    "migrationsDir" | "dialect" | "logger" | "declared"
  >
): Promise<void> {
  const folder = await readMigrationFolder(
    args.migrationsDir,
    args.dialect,
    args.declared
  );
  for (const file of folder.oldBuilderFiles) {
    args.logger.info(oldBuilderFileLine(file));
  }
}

/**
 * Records the marks a run owes (`judgeOldBuilderLedger`'s `toMark`): each old
 * Schema Builder file a ledger row names, with its checksum, where no mark of
 * that checksum stands. Called with the run's first write behind it, so
 * every refusal the run makes before writing comes first; a run refused
 * earlier records none, and the next run records them. Without a ledger no
 * row names a file, so there is nothing to mark.
 */
async function markOldBuilderFiles(args: AppHistoryArgs): Promise<void> {
  const history = await readAppHistory(args);
  if (history === undefined) return;
  for (const { file, checksum } of history.oldBuilder.toMark) {
    await history.repo.recordOldBuilderMark({
      filename: file,
      sha256: checksum,
      source: "cli-migrate",
    });
  }
}

/**
 * Refuses, before the run's first write, while an applied app migration file
 * has changed since it ran (`appliedChecksums`): the database holds what its
 * earlier text did, and running the files after it on top of that would build
 * on a history nobody has. The refusal names every such file and says how to
 * accept an intended edit; the command exits with code 2 (`migrateExitCode`).
 *
 * An applied row recorded without a checksum, by an earlier version or an
 * earlier `migrate:resolve --applied`, is taken as matching: once nothing is
 * refused, the file's checksum is recorded on it in place, and the files are
 * listed.
 */
export async function assertAppliedFilesUnchanged(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
    /** False (a dry run): refuse as a run would, recording no checksum. */
    recordChecksums?: boolean;
  }
): Promise<void> {
  const history = await readAppHistory(args);
  if (history === undefined) return;
  // Presence judged again from the folder this check reads: a file removed
  // since the earlier check would otherwise drop out of the comparison.
  refuseMissing(history, args.command);
  // A marked old Builder file that no longer carries the signature: its mark's
  // checksum is its recorded one, so a change of content is an edited applied
  // file; with the content as marked, the snapshot beside it is the change.
  if (history.oldBuilder.changed.length > 0) {
    throw oldBuilderFilesChanged(args.command, history.oldBuilder.changed);
  }
  const { changed, unrecorded } = appliedChecksums(
    history.files.map(m => ({
      filename: `${m.name}.sql`,
      checksum: m.checksum,
    })),
    history.rows
  );
  if (changed.length > 0) throw appliedFilesChanged(args.command, changed);
  if (args.recordChecksums === false) return;
  for (const row of unrecorded) {
    await history.repo.recordChecksum(
      row.outcomeId,
      row.checksum,
      "checksum recorded (none was)"
    );
  }
  if (unrecorded.length > 0) {
    args.logger.info(
      `Recorded the checksum of ${formatCount(unrecorded.length, "applied migration")} that had none: ${unrecorded.map(row => row.filename).join(", ")}.`
    );
  }
}

/**
 * The refusal for marked old Builder files that changed since they were
 * recognised (`markedFileChange`): `MIGRATION_TAMPERED` (exit 2) where any
 * file's content changed, as for an edited applied file; else
 * `OLD_BUILDER_FILE_VARIANT_ADDED` where a dialect variant took a marked
 * name; else `OLD_BUILDER_FILE_SNAPSHOT_ADDED`. The strictest change names
 * the code, and every file is named.
 */
export function oldBuilderFilesChanged(
  command: string,
  changed: readonly ChangedOldBuilderFile[]
): CliError {
  const named = changed
    .map(c => `\`${c.file}\` ${markedFileChange(c)}`)
    .join("; ");
  const what = `${named} since it was recognised as a file an earlier Schema Builder wrote, so \`${command}\` ran nothing.`;
  const why =
    "A ledger row marks the file as an old Schema Builder file, which every command ignores, and it no longer carries the whole signature that recognised it, so it would be read as a migration.";
  const context = { files: changed.map(c => c.file) };
  if (changed.some(c => c.change === "content")) {
    return new CliError("MIGRATION_TAMPERED", {
      what,
      why,
      next: SETTLE_MARKED_FILE,
      context,
    });
  }
  if (changed.some(c => c.change === "variant")) {
    // Accepting the file would leave the variant's rows and the Builder's
    // under one name, so the only way on is to part them.
    return new CliError("OLD_BUILDER_FILE_VARIANT_ADDED", {
      what,
      why: "A ledger row marks the name as an old Schema Builder file's, which every command ignores, and a dialect variant now shares that name, so its rows and the Builder's cannot be told apart.",
      next: "Remove the dialect variant, and put its change in a migration of its own with `nextly migrate:create`; the marked file is then ignored again.",
      context,
    });
  }
  return new CliError("OLD_BUILDER_FILE_SNAPSHOT_ADDED", {
    what,
    why,
    next: SETTLE_MARKED_FILE,
    context,
  });
}

/** How a marked file whose content or snapshot changed is settled. */
const SETTLE_MARKED_FILE =
  "Put the file back as it was, or remove the snapshot, and it is ignored again; delete it, and its ledger rows stay ignored; or accept it as it now stands with `nextly migrate:resolve --applied <file>`, after which it is checked as any migration.";

/** The refusal for applied files edited since they ran (`MIGRATION_TAMPERED`). */
function appliedFilesChanged(
  command: string,
  changed: readonly string[]
): CliError {
  const [only] = changed;
  const what =
    changed.length === 1 && only !== undefined
      ? `\`${only}\` has changed since it was applied, so \`${command}\` ran nothing.`
      : `${String(changed.length)} applied migrations have changed since they were applied (${changed.map(f => `\`${f}\``).join(", ")}), so \`${command}\` ran nothing.`;
  return new CliError("MIGRATION_TAMPERED", {
    what,
    why: "A file's checksum no longer matches the one recorded when it ran on this database, so the database holds what its earlier text did.",
    next: "Restore each file as it was when it ran, and put the change in a new migration with `nextly migrate:create`. If the edit is intended and the database already stands as the file now says, accept it with `nextly migrate:resolve --applied <file>`, which compares the database with the file's snapshot (add `--skip-verify` where it has none).",
    context: { files: [...changed] },
  });
}

/** The codes the app history checks refuse with (`assertAppHistoryHolds`). */
const HISTORY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "MIGRATION_MISSING",
  "MIGRATION_TAMPERED",
  // A marked old Builder file that gained a snapshot or a dialect variant,
  // refused by the same check.
  "OLD_BUILDER_FILE_SNAPSHOT_ADDED",
  "OLD_BUILDER_FILE_VARIANT_ADDED",
  "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
]);

/**
 * The refusal `check` (one of the app history checks) makes, as a dry run
 * reports it: its message, or undefined when the history holds. Any other
 * error travels.
 */
export async function historyRefusalIn(
  check: () => Promise<void>
): Promise<string | undefined> {
  try {
    await check();
    return undefined;
  } catch (error) {
    const refusal = historyRefusalOf(error);
    if (refusal === undefined) throw error;
    return refusal;
  }
}

/** A history check's refusal (`HISTORY_REFUSAL_CODES`) as a dry run reports it: its message; undefined for any other error. */
export function historyRefusalOf(error: unknown): string | undefined {
  return NextlyError.is(error) && HISTORY_REFUSAL_CODES.has(error.code)
    ? error.publicMessage
    : undefined;
}

/**
 * The exit code a command that checks the app's history ends with on `error`:
 * 2 for an applied file edited since it ran, or a pending file the database
 * stands at the end of whose snapshot does not prove all of it, 3 for an app
 * migration the folder lacks, the codes the guide documents, so a deploy
 * script can tell them from any other failure (1).
 */
export function migrateExitCode(error: unknown): 1 | 2 | 3 {
  if (NextlyError.isCode(error, "NEXTLY_MIGRATION_NOT_PROVEN")) return 2;
  if (!(error instanceof CliError)) return 1;
  if (error.code === "MIGRATION_TAMPERED") return 2;
  return error.code === "MIGRATION_MISSING" ? 3 : 1;
}

/**
 * Discover migration files with no applied `file_apply` event yet. On a fresh
 * DB the ledger table does not exist yet (only the real `migrate` bootstraps
 * it in Phase 1); dry-run must stay read-only, so if the ledger is absent we
 * report every discovered file as pending rather than querying (and throwing).
 */
export async function findPendingFiles(
  adapter: CLIDatabaseAdapter,
  db: unknown,
  dialect: SupportedDialect,
  migrationsDir: string,
  logger: CommandContext["logger"],
  declared?: DeclaredNames
): Promise<ParsedMigration[]> {
  return (
    await listMigrationFiles(
      adapter,
      db,
      dialect,
      migrationsDir,
      logger,
      declared
    )
  ).flatMap(({ file, applied }) => (applied ? [] : [file]));
}

/**
 * How many migrations a run left for a later one: the app's files and the plugins' modules both.
 * The work that follows the configuration's final schema (translation tables, user fields, the
 * workflow pass) waits while any is pending, which a run cut short by `--step` leaves. Plugin
 * modules count too: they run before the app's files, so a step can stop among them while no app
 * file is pending.
 */
export async function migrationsStillPending(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  logger: CommandContext["logger"];
  declared?: DeclaredNames;
  pluginMigrationSets: readonly PluginMigrationSet[];
}): Promise<number> {
  const files = await findPendingFiles(
    args.adapter,
    args.db,
    args.dialect,
    args.migrationsDir,
    args.logger,
    args.declared
  );
  const modules =
    args.pluginMigrationSets.length === 0
      ? []
      : pendingPluginModules(
          args.pluginMigrationSets,
          await appliedPluginModules({
            adapter: args.adapter,
            db: args.db,
            dialect: args.dialect,
          }),
          undefined
        );
  return files.length + modules.length;
}

/**
 * What a run with `step` leaves of the migrations, read from the plan the run itself follows:
 * the plugin modules within its budget first (`pendingPluginModules`), then the app files within
 * what is left (`appStepAfter`, `fileRunPlan`), which runs past the budget to close a move and
 * reads a step of zero or less as no limit. `leavesPending` says whether any module or file stays
 * pending; `dropped` names the tables the app files it runs leave dropped (`tablesLeftDropped`),
 * whose rows the data steps after them never reach.
 */
export async function migrationsAhead(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  logger: CommandContext["logger"];
  declared?: DeclaredNames;
  pluginMigrationSets: readonly PluginMigrationSet[];
  step: number | undefined;
}): Promise<{ leavesPending: boolean; dropped: ReadonlySet<string> }> {
  const listed = await listMigrationFiles(
    args.adapter,
    args.db,
    args.dialect,
    args.migrationsDir,
    args.logger,
    args.declared
  );
  const applied =
    args.pluginMigrationSets.length === 0
      ? new Map<string, string | null>()
      : await appliedPluginModules({
          adapter: args.adapter,
          db: args.db,
          dialect: args.dialect,
        });
  const modulesPending = pendingPluginModules(
    args.pluginMigrationSets,
    applied,
    undefined
  ).length;
  const modulesToRun = pendingPluginModules(
    args.pluginMigrationSets,
    applied,
    args.step
  );
  const modulesRun = modulesToRun.length;
  const files = appFilesInStep(listed, appStepAfter(args.step, modulesRun));
  const runs = new Set(files);
  const filesLeft = listed.some(
    ({ file, applied: done }) => !done && !runs.has(file)
  );
  return {
    leavesPending: modulesRun < modulesPending || filesLeft,
    // Read in the order the run applies them: the plugin modules within the step, then the files,
    // so a plugin's entity a module removes is left out as an app file's is.
    dropped: new Set(
      tablesLeftDropped(
        [
          ...modulesToRun.flatMap(({ migration }) =>
            pluginModuleStatements(migration, args.dialect, "up")
          ),
          ...files.flatMap(file =>
            splitSqlStatements(file.upSql, args.dialect, file)
          ),
        ],
        args.dialect
      )
    ),
  };
}

/** The app's migration files in run order, each with whether the ledger records it applied. */
async function listMigrationFiles(
  adapter: CLIDatabaseAdapter,
  db: unknown,
  dialect: SupportedDialect,
  migrationsDir: string,
  logger: CommandContext["logger"],
  declared?: DeclaredNames
): Promise<{ file: ParsedMigration; applied: boolean }[]> {
  // Passing dialect prefers {name}.{dialect}.sql over base {name}.sql when both exist
  const all = await discoverMigrations(
    migrationsDir,
    logger,
    dialect,
    "app",
    declared
  );
  // No files, nothing to look up: the ledger is not read at all.
  if (all.length === 0) return [];
  const hasLedger = await (
    adapter as unknown as { tableExists: (n: string) => Promise<boolean> }
  ).tableExists("nextly_schema_events");
  if (!hasLedger) return all.map(file => ({ file, applied: false }));
  return withApplied(all, new SchemaEventsRepository(db, dialect));
}

/** `files` in run order, each with whether the ledger records it applied. */
async function withApplied(
  files: readonly ParsedMigration[],
  repo: SchemaEventsRepository
): Promise<{ file: ParsedMigration; applied: boolean }[]> {
  // No files, nothing to look up: the ledger is not read at all.
  if (files.length === 0) return [];
  // One read of the ledger answers every file (`appliedFileReader`): nothing is recorded between
  // these questions, and asking per file cost a round trip per migration on every pass.
  const isApplied = repo.appliedFileReader();
  const listed: { file: ParsedMigration; applied: boolean }[] = [];
  for (const file of files) {
    listed.push({
      file,
      applied: await isApplied(`${file.name}.sql`),
    });
  }
  return listed;
}

/**
 * What a run with `step` does with `listed`: the files the ledger records applied (`done`), the
 * files it applies (`runs`, as `filesWithinStep` reads them, so the dry run lists the same), and
 * the file it goes on to past its step inside a move (`continuesAt`), with what it says there. A
 * step of zero or less reads as no limit here, as it always has; to `filesWithinStep` it would
 * mean no file at all.
 */
function fileRunPlan(
  listed: readonly { file: ParsedMigration; applied: boolean }[],
  step: number | undefined
): {
  done: ReadonlySet<ParsedMigration>;
  runs: ReadonlySet<ParsedMigration>;
  continuesAt: ParsedMigration | undefined;
  notice: string;
} {
  const within = filesWithinStep(
    listed.map(({ file, applied }) => ({ file, done: applied })),
    step !== undefined && step > 0 ? step : undefined,
    "up"
  );
  return {
    done: new Set(listed.filter(l => l.applied).map(l => l.file)),
    runs: new Set(within.run),
    // Past the budget only inside a move, so this is set exactly when `continued` is.
    continuesAt: within.run[within.budget],
    notice:
      within.continued === undefined
        ? ""
        : stepContinuedNotice(within.continued),
  };
}

async function safeListTables(adapter: CLIDatabaseAdapter): Promise<string[]> {
  try {
    return await (
      adapter as unknown as { listTables: () => Promise<string[]> }
    ).listTables();
  } catch {
    return [];
  }
}

/** Load a migration's paired target snapshot, or null if absent. */
/**
 * Refuse, in a dry run as the run would, a pending app file that adds what the
 * server cannot hold: each file judged on what its snapshot adds over the one
 * before it — an applied file's, or a pending file's ahead of it — and on its
 * statements (`server-constructs.ts`).
 */
async function refusePendingFilesTheServerCannotHold(args: {
  files: readonly { file: ParsedMigration; done: boolean }[];
  pending: ReadonlySet<ParsedMigration>;
  metaDir: string;
  dialect: SupportedDialect;
  server: ServerConstructCapabilities;
}): Promise<void> {
  let before: NextlySchemaSnapshot = EMPTY_SNAPSHOT;
  for (const { file } of args.files) {
    const targetFile = await loadTargetSnapshot(args.metaDir, file.name);
    if (args.pending.has(file)) {
      refuseUnitTheServerCannotHold({
        source: `${file.name}.sql`,
        dialect: args.dialect,
        server: args.server,
        statements: splitSqlStatements(file.upSql, args.dialect, file),
        added: targetFile
          ? constructsAdded(
              before.tables,
              targetFile.snapshot.tables,
              targetFile.contributions ?? {}
            )
          : [],
      });
    }
    if (targetFile) before = targetFile.snapshot;
  }
}

/**
 * The companion files `migrate:create` writes ahead of their change's own file
 * (`generate.ts`' `beforeMain`): an entity's translation turned off, a field leaving translation's
 * archive, a field joining translation's move, and a translated field's translations column taking
 * its new type. The others are written after it.
 */
const WRITTEN_AHEAD: ReadonlySet<string> = new Set([
  "disable",
  "archive",
  "joins",
  "retypes",
]);

/**
 * Whether `migrate:create` wrote `file` ahead of its change's own file: one of the kinds it always
 * writes there (`WRITTEN_AHEAD`), or a `unique` file that drops per-language unique indexes, which
 * runs first of all. A `unique` file that adds them is written after its change, and its header
 * names the fields it indexes; one that only drops them names none.
 */
function writtenAhead(file: ParsedMigration): boolean {
  const intent = file.localization;
  if (intent === undefined) return false;
  if (WRITTEN_AHEAD.has(intent.kind)) return true;
  return intent.kind === "unique" && intent.spec.unique === undefined;
}

/**
 * The files one change between two snapshots is written in, from `files[at]`: the companion files
 * `migrate:create` writes ahead of the change's own file, each declaring what it is for
 * (`localization`; a translated field's moves and renames among them), and that file, whose
 * snapshot records the change. Null where `files[at]` begins no such change: a hand-written file,
 * which states no field types and runs as it is written, before anything after it is judged; or a
 * change whose own file `within` leaves out (the run stops before it).
 */
async function changeFilesFrom(
  files: readonly ParsedMigration[],
  at: number,
  metaDir: string,
  within: (file: ParsedMigration) => boolean = () => true
): Promise<{
  /** The change's own file's snapshot: what the next change is judged after. */
  target: SnapshotFile;
  files: readonly ParsedMigration[];
  /** What `refuseFileTypeChanges` is asked with, judged after the change `before` records. */
  source: (
    before: SnapshotFile | null,
    dialect: SupportedDialect
  ) => Parameters<typeof refuseFileTypeChanges>[1];
} | null> {
  for (let end = at; end < files.length; end += 1) {
    if (!within(files[end])) return null;
    const target = await loadTargetSnapshot(metaDir, files[end].name);
    if (target === null) {
      // Only a companion `migrate:create` writes ahead of its change's own file heads that change
      // (`writtenAhead`). Any other (one written after its own change's file, as a field leaving
      // translation's `shared` copy and a `unique` file adding indexes are; a hand-written file)
      // runs before the next change is judged, never inside it.
      if (!writtenAhead(files[end])) return null;
      continue;
    }
    const written = files.slice(at, end + 1);
    return {
      target,
      files: written,
      source: (before, dialect) => ({
        filename: `${files[end].name}.sql`,
        before: before?.entities,
        target: target.entities,
        fieldGroupNaming: snapshotFieldGroupNaming(target),
        statements: written.flatMap(file =>
          splitSqlStatements(file.upSql, dialect, file)
        ),
        dialect,
        retyped: retypedByFiles(written),
      }),
    };
  }
  return null;
}

/**
 * The fields the `retypes` files among `files` give a new translations column type, by that
 * table's name lower-cased: the change's own statements for those columns.
 */
function retypedByFiles(
  files: readonly ParsedMigration[]
): Map<string, Set<string>> {
  const retyped = new Map<string, Set<string>>();
  for (const file of files) {
    const intent = file.localization;
    if (intent?.kind !== "retypes") continue;
    const table = intent.spec.companionTable.toLowerCase();
    const fields = retyped.get(table) ?? new Set<string>();
    for (const each of intent.spec.retyped ?? []) fields.add(each.field);
    retyped.set(table, fields);
  }
  return retyped;
}

/** What `file` retires between the newest snapshot before it and its own (`fileRetirements`). */
function retirementsOfFile(
  file: ParsedMigration,
  before: SnapshotFile | null,
  target: SnapshotFile | null,
  dialect: SupportedDialect
): Retirements | undefined {
  return fileRetirements({
    content: file.content,
    recordedHash: target?.migrationHash,
    before,
    after: target,
    statements: splitSqlStatements(file.upSql, dialect, file),
    dialect,
  });
}

/**
 * What the run tells the unit that runs `file` of the entities it retires, after saying what it drops
 * where nothing says what it retires (`warnOfUnrecordedDrops`).
 */
async function retirementContextOf(
  run: {
    db: unknown;
    dialect: SupportedDialect;
    logger: Pick<CommandContext["logger"], "warn">;
  },
  file: ParsedMigration,
  before: SnapshotFile | null,
  target: SnapshotFile | null
): Promise<RetirementContext> {
  const judged = retirementsOfFile(file, before, target, run.dialect);
  if (judged === undefined) {
    await warnOfUnrecordedDrops(
      run,
      `${file.name}.sql`,
      splitSqlStatements(file.upSql, run.dialect, file)
    );
  }
  const by = runPersonRef();
  return {
    entities: judged?.retired ?? [],
    kept: ({ kind, slug }) =>
      run.logger.warn(keptDespiteItsDrop(`${kind} ${slug}`)),
    unheld: (source, reason) =>
      run.logger.warn(unheldWhileDropped(source, reason)),
    // The person the command line acts as, whom the deletion events of what the file drops name.
    ...(by === undefined ? {} : { by }),
  };
}

/**
 * Refuses the first of `files` in `runs` that may retire an entity and does not say so plainly
 * (`Retirements.unsettled`), before any statement of the run. `files` are every app file in run
 * order, since each is judged after the snapshots before it.
 */
async function refuseUnsettledRetirements(
  files: readonly ParsedMigration[],
  runs: ReadonlySet<ParsedMigration>,
  metaDir: string,
  dialect: SupportedDialect
): Promise<void> {
  let before: SnapshotFile | null = null;
  for (const file of files) {
    const target = await loadTargetSnapshot(metaDir, file.name);
    if (runs.has(file)) {
      const judged = retirementsOfFile(file, before, target, dialect);
      const refusal = unsettledRetirement(`${file.name}.sql`, judged);
      if (refusal !== undefined) throw refusal;
    }
    before = target ?? before;
  }
}

/**
 * Says, of a file whose snapshots say nothing of what it retires, each registered collection or
 * Single whose main table it plainly drops: its documents end with no event.
 */
async function warnOfUnrecordedDrops(
  run: {
    db: unknown;
    dialect: SupportedDialect;
    logger: Pick<CommandContext["logger"], "warn">;
  },
  filename: string,
  statements: readonly string[]
): Promise<void> {
  const { db, dialect, logger } = run;
  if (!statements.some(each => tablesDroppedIn(each, dialect).length > 0)) {
    return;
  }
  for (const { kind, slug, table } of droppedRegisteredEntities(
    await readCoveredEntities(db, dialect),
    statements,
    dialect
  )) {
    logger.warn(
      `${filename} drops ${table}, the table of ${kind} ${slug}, and no snapshot records it as removed: its documents get no \`deleted\` event. To record them, remove ${slug} from the configuration and let \`nextly migrate:create\` write the migration and its snapshot.`
    );
  }
}

/** The newest snapshot of a file before `files[at]`, or null where none before it has one. */
async function newestSnapshotBefore(
  files: readonly ParsedMigration[],
  at: number,
  metaDir: string
): Promise<SnapshotFile | null> {
  for (let i = at - 1; i >= 0; i -= 1) {
    const snapshot = await loadTargetSnapshot(metaDir, files[i].name);
    if (snapshot !== null) return snapshot;
  }
  return null;
}

async function loadTargetSnapshot(
  metaDir: string,
  name: string
): Promise<SnapshotFile | null> {
  const file = `${name}.snapshot.json`;
  const filePath = resolve(metaDir, file);

  // Check if file exists first
  let content: string;
  try {
    content = await readFile(filePath, "utf-8");
  } catch (err) {
    // File not found - treat as no snapshot (apply SQL verbatim)
    if ((err as { code?: string }).code === "ENOENT") return null;
    throw NextlyError.internal({ cause: err as Error });
  }

  // Detect snapshot format before parsing
  // - Drift snapshots have { version, migrationHash, snapshot: { tables: [...] } }
  // - Custom metadata snapshots (e.g., blog template) have { collections, singles }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Invalid JSON - let parseSnapshotFile handle the error reporting
  }

  // A template's older-format snapshot records no tables: no snapshot, so the
  // migration runs verbatim.
  if (isOlderFormatSnapshot(parsed)) return null;

  // Otherwise, parse as a drift snapshot. The whole file, because its
  // `contributions` say which parts of a foreign table the drift check may
  // judge.
  return parseSnapshotFile(content, file);
}

/**
 * Refuses a `unique` companion file whose per-language unique index cannot hold
 * (`refuseTranslatedUniqueMigrationThatCannotHold`), and returns the UP it should run here: the
 * file's own, less any index this database already carries.
 *
 * A companion file is snapshotless and runs verbatim, so one generated from a pre-feature
 * snapshot still creates an index that `db:sync` or a Schema Builder save may already have
 * installed on this database. PostgreSQL and SQLite adopt it through `IF NOT EXISTS`; MySQL has
 * no such spelling and would fail on the duplicate name. Any other file passes untouched.
 */
async function refuseUniqueFileThatCannotHold(
  adapter: DrizzleAdapter,
  localization: LocalizationMigrationIntent | undefined,
  filename: string,
  upSql: string
): Promise<string> {
  if (localization?.kind !== "unique") return upSql;
  const {
    installedTranslatedUniqueIndexes,
    refuseTranslatedUniqueMigrationThatCannotHold,
    withoutAlreadyInstalledIndexes,
  } = await import(
    "../../domains/i18n/migration/translated-unique-preconditions"
  );
  const installed = await installedTranslatedUniqueIndexes(
    adapter,
    localization.spec.companionTable
  );
  await refuseTranslatedUniqueMigrationThatCannotHold(
    adapter,
    localization.spec,
    filename,
    installed
  );
  const statements = splitSqlStatements(upSql, adapter.dialect);
  const keep = withoutAlreadyInstalledIndexes(statements, installed);
  return keep.length === statements.length
    ? upSql
    : keep
        .map(statement => `${statement};`)
        .join("\n--> statement-breakpoint\n");
}

/**
 * The UP an `adds` companion file should run here: the file's own, less the ADD of any column its
 * translations table already has (`withoutColumnsAlreadyThere`). Any other file passes untouched.
 *
 * A companion file is snapshotless and runs verbatim, so one adding a translated field's column
 * failed on a database where a dev push, the Schema Builder or a change that stopped part-way had
 * already added it. Whether that column can hold the field is judged once the files have applied
 * (`refuseCompanionColumnsThatCannotHold`), as for a column the run finds without a file.
 */
async function adoptColumnsAlreadyAdded(
  adapter: DrizzleAdapter,
  localization: LocalizationMigrationIntent | undefined,
  upSql: string
): Promise<string> {
  if (localization?.kind !== "adds") return upSql;
  const { companionTable } = localization.spec;
  const snapshot = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [companionTable]
  );
  const live = new Set(
    snapshot.tables
      .find(table => table.name === companionTable)
      ?.columns.map(column => column.name) ?? []
  );
  const { withoutColumnsAlreadyThere } = await import(
    "../../domains/i18n/migration/field-added-to-translation"
  );
  const statements = splitSqlStatements(upSql, adapter.dialect);
  const keep = withoutColumnsAlreadyThere(statements, companionTable, live);
  return keep.length === statements.length
    ? upSql
    : keep
        .map(statement => `${statement};`)
        .join("\n--> statement-breakpoint\n");
}

/**
 * Refuses a companion file whose header records the settings a move out of translation applies
 * (an `archive` or `shared` file, or a `unique` file dropping a per-language index ahead of them),
 * where the fields' default-language values cannot take them
 * (`refuseLeavingFileThatCannotTakeItsSettings`). Any other file, and one written before headers
 * recorded settings, passes untouched.
 */
async function refuseLeavingFileThatCannotTakeItsSettings(
  adapter: DrizzleAdapter,
  localization: LocalizationMigrationIntent | undefined,
  filename: string
): Promise<void> {
  // The archive and shared files of a move out of translation carry its settings, and so does a
  // per-language unique-index drop that runs before them for a field unique before and after.
  if (
    localization?.kind !== "archive" &&
    localization?.kind !== "shared" &&
    localization?.kind !== "unique"
  )
    return;
  if (localization.spec.settings === undefined) return;
  const { refuseLeavingFileThatCannotTakeItsSettings: refuse } = await import(
    "../../domains/i18n/migration/leaving-constraint-preconditions"
  );
  // The shared file runs after the main file, so the main table has the fields' columns by then.
  await refuse(
    adapter,
    localization.spec,
    filename,
    localization.kind === "shared"
  );
}

/**
 * Phase 2 — apply pending user migration files via §4.7 drift reconciliation.
 * Walks files in lex order, carrying each file's target snapshot forward as the
 * next file's baseline. Returns the count actually applied.
 */
/**
 * Refuses, before any app file runs, a file to run whose UP is not the one its
 * deletions were judged from under the lock (`judgeFileDeletions`): the files
 * are read again to run, and one edited, or added, in between would otherwise
 * run without its deletions ever judged.
 */
function assertRunsAsJudged(
  files: readonly ParsedMigration[],
  judged: ReadonlyMap<string, string> | undefined
): void {
  // A caller that judged nothing (a boot's own run) has nothing to hold the files to.
  if (judged === undefined) return;
  for (const m of files) {
    const filename = `${m.name}.sql`;
    if (judged.get(filename) === textDigest(m.upSql)) continue;
    throw NextlyError.invalidInput({
      message: `\`${filename}\` changed after this run judged what it deletes, so none of the app's migration files ran. Run \`nextly migrate\` again to judge it as it stands.`,
      logContext: { reason: "file-changed-after-judgement", file: filename },
    });
  }
}

/**
 * The file's UP less each unique index the database already carries under the file's name for it
 * (`adoptUniqueIndexesAlreadyThere`), made by the run's own one-to-one step or a Builder save before
 * the file was written, with the indexes it left out, which the file's drift check reads the live
 * table without. A file with a snapshot of its own is judged against the schema that snapshot says
 * it starts from (`before`); one without is judged on the live table alone.
 */
async function upWithoutUniquesAlreadyThere(
  db: unknown,
  dialect: SupportedDialect,
  m: ParsedMigration,
  snapshots: {
    target: NextlySchemaSnapshot | null;
    before: NextlySchemaSnapshot;
  }
): Promise<{ upSql: string; adopted: AdoptedUniqueIndex[] }> {
  const adoption = await adoptUniqueIndexesAlreadyThere(
    db,
    dialect,
    splitSqlStatements(m.upSql, dialect, m),
    snapshots.target ? snapshots.before : undefined
  );
  if (adoption.adopted.length === 0) return { upSql: m.upSql, adopted: [] };
  return {
    upSql: adoption.statements
      .map(statement => `${statement};`)
      .join("\n--> statement-breakpoint\n"),
    adopted: adoption.adopted,
  };
}

/** An app migration file `runFileMigrations` has just applied, with the point before it. */
export interface AppliedAppMigration {
  /** Its base name. */
  name: string;
  /** Its own snapshot. */
  snapshot: SnapshotFile;
  /** The newest snapshot of a migration ordered before it, or null where none has one. */
  before: SnapshotFile | null;
  /** The base name of the app migration ordered just before it, or null where it is the first. */
  previous: string | null;
}

export async function runFileMigrations(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  step?: number;
  logger: CommandContext["logger"];
  /**
   * Junction tables the config names outright via `options.junctionTable`.
   *
   * The generated `<mainA>_<mainB>_<field>` shape can be inferred; a custom
   * name cannot. Such a table appears in neither the before nor the target
   * snapshot, so without this it stays in the live scope and the first
   * migration after adoption stops with drift no migration could resolve.
   */
  knownJunctions?: ReadonlySet<string>;
  /** What the declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /** See `MigrateCoreDeps.refuseUnrecognisedBuilderFiles`. */
  refuseUnrecognisedBuilderFiles?: boolean;
  /**
   * The app files the run judged under its lock for what they delete, by
   * filename, with the digest of the UP judged (`judgeFileDeletions`). Given,
   * a file to run that differs, or was not judged, is refused before any file
   * runs (`assertRunsAsJudged`).
   */
  judged?: ReadonlyMap<string, string>;
  /**
   * Awaited just before each pending file applies, once its refusals have passed, with its base
   * name: a first run commits the registry record here before the first migration that carries
   * the registry metadata (`first-run.ts`). A throw stops the run before the file.
   */
  beforeApply?: (name: string) => Promise<void>;
  /**
   * Awaited just after each file with a snapshot applies (or is recorded as already applied), with
   * its snapshot, the newest snapshot ordered before it and the base name of the migration just
   * before it: `nextly migrate` marks orphaned here what the snapshot no longer declares
   * (`permission-orphans.ts`), as each migration applies, so a later file in the same run that
   * declares a permission again clears the mark again. A throw stops the run after the file.
   */
  afterApply?: (applied: AppliedAppMigration) => Promise<void>;
  /**
   * Each plugin-contributed entity's origin, so a registry row a file
   * creates with itself is that plugin's (`RegistryWriteDeps.entitySources`).
   */
  entitySources?: PluginEntitySources;
  /** See `MigrateCoreDeps.busyTable`. */
  busyTable?: Omit<BusyTableRun, "appliedBefore">;
  /**
   * What this run applied before the app's files (the plugin modules of its plugin phase), named
   * first by a busy table's report as the changes before the one that stopped.
   */
  appliedBefore?: readonly string[];
  /**
   * The columns whose storage the app overrides (`overriddenColumns`): the
   * one in-place change to another owner's column its files may make.
   */
  columnOverrides?: ReadonlyArray<{ table: string; column: string }>;
  /**
   * The compiled extension schema the run applies: what each owner adds to
   * the app's tables, read by the check that a file removes none of it.
   */
  extensionSchema?: ExtensionSchema;
  /**
   * Every plugin the configuration lists, whatever it declares (`MigrateCoreDeps.declaredPlugins`):
   * a plugin among them removes its own parts with a file, one not among them is gone and removes
   * nothing. None given, no plugin is read as configured, and none as gone.
   */
  configuredPlugins?: ReadonlySet<string>;
  /** As `MigrateCoreDeps.defaultLanguage`. */
  defaultLanguage?: () => Promise<string>;
}): Promise<number> {
  const { adapter, db, dialect, migrationsDir, logger } = args;
  // The files about to run judged once more, as they read now: the folder may
  // have changed since the run's earlier checks.
  if (args.refuseUnrecognisedBuilderFiles === true) {
    await refuseUnrecognisedBuilderFiles(args);
  }
  // Passing dialect prefers {name}.{dialect}.sql over base {name}.sql when both exist
  const all = await discoverMigrations(
    migrationsDir,
    logger,
    dialect,
    "app",
    args.declared
  );
  if (all.length === 0) {
    logger.debug("No user migration files found.");
    return 0;
  }

  const repo = new SchemaEventsRepository(db, dialect);
  const metaDir = resolve(migrationsDir, "meta");

  const dz = adapter as unknown as DrizzleAdapter;
  // What this run applied, named by a busy table's report as the changes before the one that
  // stopped: the plugin modules it ran first, then each file as it applies.
  const appliedFiles: string[] = [...(args.appliedBefore ?? [])];
  const executeSql = buildSqlExecutor(
    dz,
    dialect,
    logger,
    withAppliedBefore(args.busyTable, appliedFiles)
  );
  // The record of a file that stopped waiting for a busy table waits for the ledger table no
  // longer than one try (`writeLedgerBounded`).
  const busyTableTryMs = args.busyTable?.bounds.tryMs;
  const recordStopped =
    busyTableTryMs === undefined
      ? {}
      : {
          recordStopped: boundedStopRecord(dz, busyTableTryMs),
        };

  // Owner rows for the drop guard: an app file dropping a plugin-migrated
  // table is refused whole, before its first statement. Read once; an absent
  // registry, a database predating it, reads as no owner rows. The guard
  // still refuses an app file dropping or renaming a core table, which needs
  // no row to be core's; any other table is the app's. Absent only when the
  // listing says so: a listing that fails stops the run rather than
  // disabling the guard.
  const {
    SchemaOwnersRepository: OwnersRepoForFiles,
    schemaOwnersTableExists,
    tableOwnersByName,
  } = await import("../../domains/schema/ownership/schema-owners-repository");
  // A record there that cannot be read refuses the run, before its first file: what another owner
  // built on the app's tables is then unknown.
  const fileOwnerRows = await readingOthersElements("The database", async () =>
    (await schemaOwnersTableExists(
      adapter as unknown as { listTables: () => Promise<string[]> }
    ))
      ? new OwnersRepoForFiles(db, dialect).read()
      : []
  );
  const fileOwners = tableOwnersByName(fileOwnerRows);

  let before: NextlySchemaSnapshot = EMPTY_SNAPSHOT;
  let beforeContributions: Record<string, ContributedElements> = {};
  // The newest snapshot file ordered before the file in hand, and the file just before it: the
  // point before each migration, as `afterApply` is told it.
  let beforeFile: SnapshotFile | null = null;
  let previous: string | null = null;
  let applied = 0;
  const plan = fileRunPlan(await withApplied(all, repo), args.step);
  assertRunsAsJudged(
    all.filter(m => plan.runs.has(m)),
    args.judged
  );
  // The translations tables the pending companion files are about, compared with what the
  // migrations around this point record of them, before any file applies: a table or column
  // both the last applied and the newest pending snapshot name, and the database lacks, is
  // drift and ends the run here.
  const companions = await checkCompanionFiles({
    adapter,
    db,
    dialect,
    applied: all.filter(m => plan.done.has(m)),
    pending: all.filter(m => !plan.done.has(m)),
    runs: new Set(all.filter(m => plan.runs.has(m)).map(m => m.name)),
    snapshotOf: name => loadTargetSnapshot(metaDir, name),
  });

  // What the run's files remove takes no element another owner built on the app's tables: an
  // index, foreign key or check on a column one drops, anything on a table one drops
  // (`removed-elements.ts`). Every file is judged before the first runs, each as the files before
  // it leave the database, so a refused file leaves none of them applied.
  // On SQLite, what the history says of each file decides whether it drops a going index first.
  const histories =
    dialect === "sqlite"
      ? await runFileHistories(all, plan.runs, name =>
          loadTargetSnapshot(metaDir, name)
        )
      : undefined;
  await refuseRunRemovingOthersElements({
    files: all
      .filter(m => plan.runs.has(m))
      .map(m => ({
        name: m.name,
        statements: splitSqlStatements(m.upSql, dialect, m),
        history: histories?.get(m),
      })),
    db,
    dialect,
    sources: removedElementsSourcesOn({
      db,
      dialect,
      extensions: args.extensionSchema ?? null,
      configuredPlugins: args.configuredPlugins,
      rows: fileOwnerRows,
    }),
  });

  // The last file this run applied, which a run that lost the schema lock names, so the operator
  // knows where the database stands.
  let lastApplied: string | null = null;
  // The file being run, while some of its statements may stay applied if the run stops in it: one
  // not wrapped in a transaction, or any file on MySQL, where DDL commits as it runs. A lost lock
  // names it, since the database may then stand part-way through it.
  let running: string | undefined;
  // The last file of the newest change whose field type changes were judged: each change is judged
  // once, at its first file, before any of its files runs.
  let judgedThrough = -1;
  try {
    for (const [index, m] of all.entries()) {
      const filename = `${m.name}.sql`;
      running = undefined;
      const targetFile = await loadTargetSnapshot(metaDir, m.name);
      const target = targetFile?.snapshot ?? null;

      if (plan.done.has(m)) {
        // Advance the baseline past applied files.
        if (targetFile) {
          before = targetFile.snapshot;
          beforeContributions = targetFile.contributions ?? {};
          beforeFile = targetFile;
        }
        previous = m.name;
        continue;
      }
      if (!plan.runs.has(m)) break;
      if (m === plan.continuesAt) logger.info(plan.notice);
      // The file that moves the history to the current field-group names applies only to a
      // database whose storage already moved; on any other it is refused before it is recorded.
      if (isFieldGroupTransition(beforeFile, targetFile)) {
        await refuseFieldGroupTransitionOnLegacy(
          adapter as unknown as DrizzleAdapter,
          filename,
          beforeFile === null
        );
      }

      // Both apply routes run the same whole-file judgement, so a foreign drop
      // — or a statement the runner's transaction cannot hold — is refused
      // identically with or without a paired snapshot, before the ledger
      // records an attempt.
      const upStatements = splitSqlStatements(m.upSql, dialect, m);
      // What the file adds that this server cannot hold, judged with or
      // without a paired snapshot (`server-constructs.ts`).
      refuseUnitTheServerCannotHold({
        source: filename,
        dialect,
        server: (adapter as unknown as DrizzleAdapter).getCapabilities(),
        statements: upStatements,
        added: target
          ? constructsAdded(
              before.tables,
              target.tables,
              targetFile?.contributions ?? {}
            )
          : [],
      });
      assertNoForeignDrops({
        statements: upStatements,
        stream: "app",
        owners: fileOwners,
        elementOwners: fileOwnerRows,
        // What the app's earlier files contributed to other owners' tables is
        // the app's before the run ends and writes its element rows.
        ownedElements: beforeContributions,
        dialect,
        source: filename,
        liveColumns: await readLiveColumns(db, dialect, [upStatements]),
        liveElements: await readLiveElements(db, dialect, [upStatements]),
        // Read before each file, after the files before it have run.
        liveTables: await readLiveTables(db, dialect, [upStatements]),
        liveIndexTables: await readLiveIndexTables(db, dialect, [upStatements]),
        columnOverrides: args.columnOverrides,
      });
      assertRunnableStatements(upStatements, dialect, filename, {
        transaction: m.transaction,
        unit: "file",
      });
      // A column made required over rows that would break it: refused here, before any statement.
      await refuseRequiredColumnsOverNulls(db, dialect, upStatements, filename);
      // A column made unique while its entries repeat a value: refused here too, before any
      // statement, where MySQL would otherwise keep every statement before the index's.
      await refuseUniqueIndexesOverRepeats(db, dialect, upStatements, filename);
      // A field type change is judged over the values its column holds here, as a Schema Builder
      // save judges it, once per change and before the first of the change's files runs, while
      // every old column still holds its values: a value the new type cannot read refuses the run
      // before any statement, naming the field, its rows and the file (`refuseFileTypeChanges`).
      // It is taken here, with the files as written, and asked once the database is read below.
      let typeChanges: Parameters<typeof refuseFileTypeChanges>[1] | undefined;
      if (index > judgedThrough) {
        const change = await changeFilesFrom(all, index, metaDir, file =>
          plan.runs.has(file)
        );
        if (change !== null) {
          judgedThrough = index + change.files.length - 1;
          typeChanges = change.source(beforeFile, dialect);
        }
      }
      // A file adding per-language unique indexes is refused here, before the ledger records an
      // attempt and before any statement, where one cannot hold. It also answers with the UP to
      // run on THIS database, which leaves out an index already installed here.
      m.upSql = await refuseUniqueFileThatCannotHold(
        dz,
        m.localization,
        filename,
        m.upSql
      );
      // A file adding translated fields' columns runs without the ADD of a column already there.
      m.upSql = await adoptColumnsAlreadyAdded(dz, m.localization, m.upSql);
      // A file moving fields out of translation is refused here too, where their default language's
      // values cannot take the Required or Unique setting the move applies after its copy: at the
      // archive file, before the move's first statement, and again at the shared file.
      await refuseLeavingFileThatCannotTakeItsSettings(
        dz,
        m.localization,
        filename
      );
      // A unique index the database already carries under the file's name for it is left out.
      const adoption = await upWithoutUniquesAlreadyThere(db, dialect, m, {
        target,
        before,
      });
      m.upSql = adoption.upSql;
      // The database as this file finds it, read before the caller's last word below so the type
      // change judgement can ask where it stands. Read only; nothing is written before the file.
      let sides: ReturnType<typeof narrowToContributions> | undefined;
      if (target) {
        // Recompute the managed-table scope per file: tables created by earlier
        // migrations in THIS run must be visible to this file's drift check.
        // Capturing it once before the loop left it empty on a fresh DB, so the
        // 2nd+ migration saw its tables as "absent" and aborted with false drift.
        const liveTables = await safeListTables(adapter);
        // Managed main tables only, for the same reason `migrate:resolve` uses
        // this predicate: a localized companion never appears in the snapshot this
        // is diffed against, so including one reports drift that is not there.
        // Junctions are excluded alongside companions: neither is declared by
        // config, so neither can appear in the snapshot this is compared against,
        // and including one reports drift that no migration could ever resolve.
        //
        // The snapshots on either side of this file ARE the declaration, so a
        // table named in them is a real one however much its name resembles the
        // `<mainA>_<mainB>_<field>` shape a relationship produces.
        const declared = new Set([
          ...before.tables.map(t => t.name),
          ...target.tables.map(t => t.name),
        ]);
        const managed = snapshotComparableTables(
          liveTables,
          declared,
          args.knownJunctions
        );
        // Tables the app only contributes to are judged on the app's elements
        // alone; see `narrowToContributions`.
        sides = narrowToContributions({
          before,
          target,
          // Without the indexes the file adopted, which its snapshot before it does not record.
          // On a table the file itself creates they stay: a table that is there already, with
          // them, is the file's own end, as where a migration written to record a merge
          // creates a table an earlier one of the merge made.
          // And without what the owner record says a plugin built there and the file leaves alone,
          // which the app's history never describes (`recorded-drift.ts`).
          live: withoutRecordedPluginElements({
            live: withoutAdoptedIndexes(
              await introspectLiveSnapshot(db, dialect, managed),
              adoptedOnTablesOf(before, adoption.adopted)
            ),
            rows: fileOwnerRows,
            before,
            target,
            statements: upStatements,
            generated: isGeneratedText(m.content, targetFile?.migrationHash),
            dialect,
          }),
          contributions: mergeContributions(
            beforeContributions,
            targetFile?.contributions ?? {}
          ),
        });
      }
      // Where the database already stands at this file's end (its statements committed, as MySQL
      // commits each, and its ledger row never written), the reconcile records it without running
      // a statement: no value is converted, and the column holds the new type already, so there
      // is nothing to judge. Read as the source, it would refuse values the run never converts.
      const atItsEnd =
        sides !== undefined &&
        !snapshotsEquivalent(sides.live, sides.before) &&
        snapshotsEquivalent(sides.live, sides.target);
      if (typeChanges !== undefined && !atItsEnd) {
        await refuseFileTypeChanges(db, typeChanges);
      }
      // The language of the file's answers is judged again, over the database as the files before
      // it left it: a row one of them put in is an entry now. The default language is read again
      // too, since a file may have changed the one Settings holds.
      await refuseAnswersInAnotherLanguage(
        [m],
        { units: [{ statements: upStatements }], adapter: dz, db, dialect },
        () => defaultLanguageOf(args),
        "file"
      );
      // The caller's last word before the file applies, every refusal of it passed.
      await args.beforeApply?.(m.name);

      // The entities this file retires, judged from the file as it runs.
      const retirements = await retirementContextOf(
        { db, dialect, logger },
        m,
        beforeFile,
        targetFile
      );

      // The statements of this file, sent through `executeSql`. Once the first is sent, a file
      // whose statements commit one by one (one outside a transaction, or any file on MySQL) may
      // stand part-way, so a lost lock names it; a refusal before then left it untouched.
      const executeFileSql: typeof executeSql = (sqlText, unit, after) => {
        if (m.transaction === false || dialect === "mysql") running = filename;
        return executeSql(sqlText, { ...unit, retirements }, after);
      };
      if (!target || sides === undefined) {
        // No paired snapshot: run verbatim + record. A hand-written file is said to have no
        // drift check; a companion file had its table checked before the run's first file.
        warnOfSnapshotlessFile(
          message => logger.warn(message),
          filename,
          companions
        );
        // With no snapshot to place the database, a failed attempt that may
        // have left statements applied is refused here as the reconcile
        // refuses it, rather than run again on top of what stayed.
        await assertNotPartiallyApplied(
          { filename, transaction: m.transaction },
          dialect,
          repo,
          "rerun",
          // A file moving fields out of translation says exactly how to tell whether it landed.
          m.localization?.kind === "shared"
            ? sharedFileRecoveryAdvice(filename, m.localization.spec)
            : undefined
        );
        // Recorded as the reconcile records a file it runs, with the attempt
        // before the first statement or inside the file's transaction. A
        // statement's own failure is named with its file, as the reconcile
        // names it; a refusal of the run's own already says what it refused.
        try {
          await runRecordedAttempt({
            file: {
              filename,
              sql: m.upSql,
              path: m.filePath,
              sha256: m.checksum,
              transaction: m.transaction,
            },
            dialect,
            repo,
            executeSql: executeFileSql,
            ...recordStopped,
          });
        } catch (err) {
          throw NextlyError.is(err) ? err : applyFailedError(filename, err);
        }
        applied++;
        lastApplied = filename;
        appliedFiles.push(filename);
        running = undefined;
        logger.success(`Applied ${filename}`);
        previous = m.name;
        continue;
      }

      // A field whose type this file changes has its entity's registry row
      // written with the file, not at the run's end, so no write is judged
      // against the type the column no longer has (`typeChangedRowsWriter`).
      const withFile = typeChangedRowsWriter({
        from: beforeFile,
        to: targetFile,
        file: filename,
        deps: {
          adapter: dz,
          logger: asServiceLogger(logger),
          ...(args.entitySources === undefined
            ? {}
            : { entitySources: args.entitySources }),
        },
      });
      await reconcileFile({
        file: {
          filename,
          sql: m.upSql,
          path: m.filePath,
          sha256: m.checksum,
          transaction: m.transaction,
        },
        before: sides.before,
        target: sides.target,
        live: sides.live,
        dialect,
        repo,
        executeSql: executeFileSql,
        ...recordStopped,
        ...(withFile === undefined
          ? {}
          : { beforeRecorded: () => withFile(m.transaction) }),
        // Where the database already stands at the file's end, it is recorded without running
        // only when its snapshot proves all of it: each statement as written, judged against both
        // sides whole, and the checksum the snapshot recorded when the file was written.
        // Read only where the database stands at the file's end, with each statement judged
        // against the live database too: the snapshot comparison cannot see an index left invalid
        // or a constraint not validated.
        snapshotProof: async () => ({
          statements: await proveStatements({
            statements: upStatements,
            dialect,
            sides: { before, target },
            live: {
              schema: await readLiveSchema(db, dialect, upStatements),
              // Loaded where it is used, as the core upgrade loads it: most runs never reach here.
              nullsIn: async (table, column) => {
                const { countNulls } = await import(
                  "../../domains/schema/pipeline/classifier/count-helpers"
                );
                return countNulls(db, dialect, table, column);
              },
            },
          }),
          recordedChecksum: targetFile?.migrationHash ?? "",
          // SQLite enforces a foreign key only as a run's check finds it; a record without running
          // is held to the same check, for the keys this file adds.
          dangling:
            dialect === "sqlite"
              ? danglingOnAddedKeys(
                  { before, target },
                  await danglingReferences({
                    read: <T>(statement: string) =>
                      dz.executeQuery<T>(statement),
                  })
                )
              : [],
        }),
      });
      // The file and its ledger row have committed (`stop-points.ts`).
      applied++;
      lastApplied = filename;
      appliedFiles.push(filename);
      running = undefined;
      logger.success(`Applied ${filename}`);
      // Once the file is recorded applied, so what its snapshot no longer declares leaves with it.
      // `targetFile` is never null here (its snapshot is `target`); asked so the type says so.
      if (targetFile !== null) {
        await args.afterApply?.({
          name: m.name,
          snapshot: targetFile,
          before: beforeFile,
          previous,
        });
      }
      before = target;
      beforeContributions = targetFile?.contributions ?? {};
      beforeFile = targetFile;
      previous = m.name;
    }
  } catch (error) {
    throw withLastApplied(error, lastApplied, running);
  }

  return applied;
}

/**
 * A run that lost the schema lock part-way through the files, refused naming the last file it
 * applied and the file it stopped in where that one's statements may stay applied; any other error
 * as it is.
 */
function withLastApplied(
  error: unknown,
  lastApplied: string | null,
  running: string | undefined
): unknown {
  if (!isSchemaLockLost(error)) return error;
  const command = error.logContext?.command;
  return lostLockError(
    typeof command === "string" ? command : "nextly migrate",
    lastApplied,
    running
  );
}

async function discoverMigrations(
  migrationsDir: string,
  logger: CommandContext["logger"],
  dialect: SupportedDialect,
  source: MigrationSource = "app",
  declared?: DeclaredNames
): Promise<ParsedMigration[]> {
  const migrations: ParsedMigration[] = [];
  for (const { baseName, filePath } of await migrationFilesInRunOrder(
    migrationsDir,
    dialect,
    declared
  )) {
    if (filePath === undefined) {
      logger.warn(`No suitable migration file found for ${baseName}`);
      continue;
    }

    try {
      // Read only when the file changed: a Schema Builder save checks the history whole, several
      // times over (`readUnchanged`). The parse is kept with it, and given this read's path.
      const parsed = await readUnchanged(
        `migrate parse (${source})`,
        filePath,
        content => parseMigrationFile(baseName, filePath, content, source)
      );
      migrations.push({ ...parsed, filePath });
    } catch (error) {
      // A declared intent this build cannot read has to stop the run. Dropping the file with a
      // warning, as an unreadable file is dropped, would let every later migration apply and the
      // run report success while the transition this one describes never happened.
      if (isLocalizationIntentRefusal(error)) throw error;
      logger.warn(
        `Failed to parse migration file ${basename(filePath)}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  // Sort migrations by name to ensure consistent ordering
  migrations.sort((a, b) => a.name.localeCompare(b.name));

  return migrations;
}

function parseMigrationFile(
  name: string,
  filePath: string,
  content: string,
  source: MigrationSource = "app"
): ParsedMigration {
  const checksum = checksumOf(content);

  const checksumMatch = content.match(/^-- Checksum:\s*([a-f0-9]+)/m);
  const originalChecksum = checksumMatch?.[1];

  const { collections, singles, components } = parseEntityHeaders(content);

  const timestampMatch = name.match(/^(\d{8}_\d{6})/);
  const timestamp = timestampMatch?.[1] ?? name;

  const { upSql, downSql } = parseSqlSections(content);
  const localization = parseLocalizationIntent(content, `${name}.sql`);
  const answersIn = recordedAnswerLanguage(content);

  return {
    name,
    filePath,
    upSql,
    downSql,
    checksum,
    content,
    originalChecksum,
    collections,
    singles,
    components,
    timestamp,
    source,
    transaction: !marksNoTransaction(content),
    ...(localization === null ? {} : { localization }),
    ...(answersIn === undefined ? {} : { answersIn }),
  };
}

/**
 * The splitter lives with the migration domain, where the plugin runner and
 * the drop guard read it; re-exported for the command modules and tests that
 * import it from here.
 */
export { splitSqlStatements };

// F11: dropped local generateUUID() in favor of node:crypto's randomUUID,
// which is what the rest of the codebase uses (matches schema/migration-journal
// pattern from F8 PR 5). Avoids re-implementing UUID v4 generation.
