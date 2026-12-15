/**
 * Migrate Status Command
 *
 * Implements the `nextly migrate:status` command for displaying migration status.
 *
 * **Runtime restriction (F11):** This module is CLI-only. Do NOT
 * import it from runtime code (init/, route-handler/, dispatcher/, api/,
 * actions/, direct-api/, routeHandler.ts, next.ts). Enforced by ESLint
 * (`no-restricted-imports`); see docs/guides/production-migrations.mdx.
 *
 * @module cli/commands/migrate-status
 * @since 1.0.0
 *
 * @example
 * ```bash
 * # Show migration status
 * nextly migrate:status
 *
 * # Output as JSON (for CI/scripting)
 * nextly migrate:status --json
 *
 * # Show verbose output with error details
 * nextly migrate:status --verbose
 *
 * # Deploy gate: exit 0 in step, 2 out of step, 1 could not tell
 * nextly migrate:status --check
 * ```
 *
 * It only reads: SQLite's file is opened read-only and never made, and the
 * schema lock is read, never waited for or taken.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import {
  isPluginLedgerRow,
  ledgerFilename,
  pluginOfLedgerRow,
  scopeLedgerRows,
} from "../../domains/schema/events/ledger-scope";
import {
  attemptUnfinished,
  removedOnPurpose,
  standingsByFilename,
} from "../../domains/schema/events/migration-state";
import { newestEventsByFilename } from "../../domains/schema/events/newest-event";
import {
  SchemaEventsRepository,
  type SchemaEventRow,
} from "../../domains/schema/events/schema-events-repository";
import {
  checksumOf,
  isRecordedChecksum,
} from "../../domains/schema/migrate/applied-checksums";
import {
  markedFileChange,
  readOldBuilderLedger,
  withOldBuilderMarks,
  type ChangedOldBuilderFile,
} from "../../domains/schema/migrate/old-builder-ledger";
import {
  migrationChecksum,
  compareModuleNames,
  orderedMigrations,
  qualifiedFilename,
} from "../../domains/schema/migrate/plugin/plugin-migration";
import {
  findRegistryDisagreements,
  migrationsToCompare,
  registryDisagreementLines,
  type RegistryDisagreements,
} from "../../domains/schema/migrate/registry-consistency";
import {
  declaredNamesOf,
  resolveDeclaredSchema,
} from "../../domains/schema/migrate/resolved-schema";
import { marksNoTransaction } from "../../domains/schema/migrate/split-sql";
import { inReadSnapshot } from "../../domains/schema/pipeline/read-snapshot";
import {
  describeHolder,
  observeFieldGroupLock,
  readSchemaLockState,
  type SchemaLockReading,
} from "../../domains/schema/pipeline/schema-lock";
import { reportedSchemaVersion } from "../../domains/schema/schema-version";
import { describeError } from "../../errors/index";
import type { PluginDefinition } from "../../plugins/plugin-context";
import type {
  MigrationErrorJson,
  MigrationRecordStatus,
} from "../../schemas/dynamic-collections/types";
import type { CommandContext } from "../context";
import { databaseEnvError, exitWithError, exitWithJsonError } from "../errors";
import { connectionFailure } from "../errors/areas/database";
import {
  migrationInProgress,
  migrationLockUnreadable,
} from "../errors/areas/migrations";
import { pluginNotListedForCheck } from "../errors/areas/plugins";
import { setRefusalStatus } from "../errors/run-refusal";
import {
  cameAfterConnecting,
  openDryRunAdapter,
  validateDatabaseEnv,
  getDialectDisplayName,
  type CLIDatabaseAdapter,
  type SupportedDialect,
} from "../utils/adapter";
import { loadConfig, type LoadConfigResult } from "../utils/config-loader";
import { formatCount } from "../utils/logger";
import {
  migrationFilesWithText,
  oldBuilderFileLine,
  readMigrationFolder,
  type DeclaredNames,
} from "../utils/migration-discovery";
import { installRegistryResolver } from "../utils/registry-resolver";

import { commandRun } from "./command-run";
import {
  NO_TRANSACTION_ROLLBACK_NOTE,
  PARTIAL_ROLLBACK_NOTE,
} from "./plugin-module-rollback";

/**
 * Options specific to the migrate:status command
 */
export interface MigrateStatusCommandOptions {
  /**
   * Output as JSON for scripting/CI
   * @default false
   */
  json?: boolean;
  /**
   * List <name>'s migration rows instead of the app's
   */
  plugin?: string;
  /**
   * End with the deploy gate's exit code: 0 where every migration is applied and none changed
   * since, 2 where the database and the folder are out of step, 1 where it could not tell.
   */
  check?: boolean;
}

/**
 * Combined options (global + command-specific)
 */
interface ResolvedMigrateStatusOptions extends MigrateStatusCommandOptions {
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
}

/**
 * Parsed migration file data
 */
interface ParsedMigration {
  /** Migration file name (without extension) */
  name: string;
  /** Full file path */
  filePath: string;
  /** SHA-256 checksum of file content */
  checksum: string;
  /**
   * False when the file's first line is `-- nextly:no-transaction`. Absent,
   * it runs in a transaction.
   */
  transaction?: boolean;
  /** Collection slugs (if present in file header) */
  collections: string[];
  /** Timestamp extracted from filename */
  timestamp: string;
}

/**
 * What a migration's status is judged from: its ledger key, the checksum of
 * what would run, and whether it runs outside a transaction. An app file and
 * a plugin module both reduce to this, so one function compares either with
 * the ledger (`buildMigrationStatuses`).
 */
export type MigrationEntry = Pick<
  ParsedMigration,
  "name" | "checksum" | "transaction"
>;

/**
 * Database migration record (F11 schema). Mirrors `nextly_migrations`.
 */
interface MigrationRecord {
  id: string;
  filename: string;
  sha256: string;
  /**
   * `unfinished` for an attempt that recorded no outcome (`attemptUnfinished`):
   * its process stopped, or is still running.
   */
  status: MigrationRecordStatus | "unfinished";
  appliedBy: string | null;
  durationMs: number | null;
  errorJson: MigrationErrorJson | null;
  appliedAt: Date;
  /** An applied migration whose file's removal `migrate:resolve --removed` recorded. */
  removed?: boolean;
}

/**
 * Combined status of a migration (file + database state).
 *
 * F11 adds two new states:
 * - `applied (modified)`: hash mismatch — file edited after apply.
 * - `applied (file missing)`: DB row exists but `.sql` file is gone.
 * - `applied (file removed)`: the same, but its removal was recorded on
 *   purpose (`migrate:resolve --removed`): information, not a problem.
 */
interface MigrationStatus {
  filename: string;
  status:
    | "applied"
    | "applied (modified)"
    | "applied (file missing)"
    | "applied (file removed)"
    | "pending"
    | "failed"
    | "unfinished";
  appliedAt: Date | null;
  durationMs: number | null;
  errorJson: MigrationErrorJson | null;
  checksumMismatch: boolean;
  /**
   * Present when the file is marked to run outside a transaction, so a
   * failure part-way leaves what ran before it applied.
   */
  outsideTransaction?: true;
}

/**
 * Collection with pending schema changes
 */
interface CollectionPendingChange {
  slug: string;
  name: string;
  migrationStatus: string;
  lastMigrationId: string | null;
}

/**
 * Result of the status command for JSON output
 */
interface MigrateStatusResult {
  migrations: MigrationStatus[];
  /** Applied migrations whose latest rollback attempt failed. */
  failedRollbacks: FailedRollback[];
  collections: CollectionPendingChange[];
  /**
   * Where the registry and the tables disagree; null when the database has
   * no registry yet.
   */
  registry: RegistryDisagreements | null;
  /**
   * Why the registry could not be compared with the tables, when it could
   * not; `registry` is then null.
   */
  registryError?: string;
  /** The old Schema Builder files in the folder, which every reader ignores. */
  ignoredOldBuilderFiles: string[];
  /**
   * The database's schema version (`reportedSchemaVersion`): the newest app
   * migration its stored version names, or null where it names none.
   */
  schemaVersion: string | null;
  /** With `--check`: each migration out of step here, and why; none when in step. */
  outOfStep?: OutOfStep[];
  summary: {
    applied: number;
    pending: number;
    failed: number;
    unfinished: number;
    collectionsWithPendingChanges: number;
  };
}

/**
 * Ends the run on `error`. Under `--json`, with the one document it has always printed, which
 * names the error, and nothing else; otherwise in the error shape.
 */
function endWithError(
  options: { json?: boolean },
  logger: CommandContext["logger"],
  jsonError: string,
  error: unknown
): never {
  if (!options.json) exitWithError(logger, error);
  exitWithJsonError({ error: jsonError }, error);
}

/**
 * What `--json` says of a database that could not be used: that the connection failed, unless
 * the failure came after the database had opened.
 */
function openFailureText(error: unknown): string {
  const text = describeError(error);
  return cameAfterConnecting(error)
    ? text
    : `Failed to connect to database: ${text}`;
}

/**
 * A `--plugin` name the configuration does not list and the ledger has no row of leaves the check
 * nothing to compare, so a misspelt name would read as in step: with `--check` it cannot tell, and
 * ends 1. One the configuration no longer lists but the ledger still records is judged from those
 * rows; without `--check` the listing goes on, empty.
 */
function endIfNothingToCheckOfPlugin(
  options: ResolvedMigrateStatusOptions,
  logger: CommandContext["logger"],
  plugins: readonly PluginDefinition[],
  appliedCount: number
): void {
  if (options.check !== true || options.plugin === undefined) return;
  if (configuredPlugin(plugins, options.plugin) !== undefined) return;
  if (appliedCount > 0) return;
  endWithError(
    options,
    logger,
    `Plugin "${options.plugin}" is not among the plugins the configuration lists, and this database records no migration of it.`,
    pluginNotListedForCheck(options.plugin)
  );
}

/**
 * The first read of the schema lock, and the migration files and ledger the verdict is judged
 * from, in one read-only snapshot (`inReadSnapshot`), so the lock and the ledger are of one moment:
 * a run that takes the lock and writes part of its record while the check reads is either seen
 * holding the lock or not seen at all, never judged from its part-written record. The field-group
 * lock, which only an earlier version's run holds alone, is read just before the snapshot begins.
 */
async function readInOneSnapshot(args: {
  database: DrizzleAdapter;
  dialect: SupportedDialect;
  options: ResolvedMigrateStatusOptions;
  logger: CommandContext["logger"];
  /** Whether a lock that could not be read was already warned about in this run. */
  told: { unknown: boolean };
  configResult: LoadConfigResult;
  cwd: string;
  migrationsDir: string;
}) {
  const { database, dialect, options, logger, configResult, migrationsDir } =
    args;
  // Read before the snapshot begins, on a connection of its own (`readSchemaLockState`).
  const fieldGroup = await observeFieldGroupLock(database);
  return inReadSnapshot(database, async reads => {
    const heldAtStart = runInProgress(
      await readSchemaLockState(database, {
        // A lock table that is missing or unreadable is caught there, and the ledger read after it.
        reads: {
          queryStatement: statement => reads.queryThatMayFail(statement),
        },
        fieldGroup,
      }),
      options,
      logger,
      args.told
    );

    logger.debug(`Scanning migrations in ${migrationsDir}...`);

    // Read as `nextly migrate` reads the folder, under the ledger's old
    // Builder marks. A manifest that cannot be read is the registry check's
    // to report; until then none is declared.
    const { declared } = await withOldBuilderMarks({
      adapter: reads,
      db: reads.getDrizzle(),
      dialect,
      declared: await declaredNamesOf(
        { ...configResult, projectRoot: args.cwd },
        { orNone: true }
      ),
    });

    const migrationFiles = await migrationEntries({
      plugin: options.plugin,
      plugins: configResult.config.plugins ?? [],
      migrationsDir,
      dialect,
      declared,
      ...unreadableFileEndsCheck(options, logger),
    });
    logger.debug(`Found ${migrationFiles.length} migration file(s)`);

    const ledger = await readStatusLedger(
      reads,
      dialect,
      options.plugin,
      migrationsDir,
      declared
    );
    return { heldAtStart, declared, migrationFiles, ledger };
  });
}

/**
 * Execute the migrate:status command
 *
 * @param options - Combined global and command options
 * @param context - Command context with logger
 */
export async function runMigrateStatus(
  options: ResolvedMigrateStatusOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;

  if (!options.json) {
    logger.header("Migrate Status");
  }

  logger.debug("Validating database environment...");
  const dbValidation = validateDatabaseEnv();

  if (!dbValidation.valid) {
    endWithError(
      options,
      logger,
      dbValidation.errors.join(", "),
      databaseEnvError(dbValidation)
    );
  }

  const dialect = dbValidation.dialect!;
  logger.debug(`Database dialect: ${dialect}`);

  logger.debug("Loading configuration...");

  let configResult: LoadConfigResult;
  try {
    configResult = await loadConfig({
      // Reads the app's entities: with no configuration file it refuses rather than act on none.
      missing: "refuse",
      configPath: options.config,
      cwd: options.cwd,
      debug: options.verbose,
    });
  } catch (error) {
    endWithError(
      options,
      logger,
      `Failed to load config: ${describeError(error)}`,
      error
    );
  }

  if (!options.json) {
    if (configResult.configPath) {
      logger.debug(`Loaded config from ${configResult.configPath}`);
    } else {
      logger.debug("No config file found, using defaults");
    }
    logger.keyValue("Dialect", getDialectDisplayName(dialect));
  }

  logger.debug(`Connecting to ${getDialectDisplayName(dialect)}...`);

  const adapter = await openReadOnly(options, logger, {
    dialect,
    databaseUrl: dbValidation.databaseUrl,
  });

  try {
    const database = adapter as unknown as DrizzleAdapter;
    // A lock that could not be read at both reads is warned about once.
    const told = { unknown: false };

    const cwd = options.cwd ?? process.cwd();
    const migrationsDir = resolve(cwd, configResult.config.db.migrationsDir);

    // The lock and the ledger are read in one read-only snapshot (`readInOneSnapshot`). The lock is
    // read again once the snapshot ends (below): a run holding it then has changed the database
    // since, and the check cannot tell.
    const { heldAtStart, declared, migrationFiles, ledger } =
      await readInOneSnapshot({
        database,
        dialect,
        options,
        logger,
        told,
        configResult,
        cwd,
        migrationsDir,
      });
    const ignoredOldBuilderFiles = await nameOldBuilderFiles({
      plugin: options.plugin,
      migrationsDir,
      dialect,
      declared,
      changed: ledger.changedOldBuilderFiles,
      json: options.json,
      logger,
    });
    const appliedMigrations = ledger.applied;
    logger.debug(`${appliedMigrations.length} migration(s) in database`);
    endIfNothingToCheckOfPlugin(
      options,
      logger,
      configResult.config.plugins ?? [],
      appliedMigrations.length
    );

    const migrationStatuses = buildMigrationStatuses(
      migrationFiles,
      appliedMigrations
    );

    const failedRollbacks = failedRollbacksSinceApply(
      appliedMigrations,
      ledger.rollbacks
    );

    if (heldAtStart === undefined) {
      runInProgress(await readSchemaLockState(database), options, logger, told);
    }

    const pendingCollections = await getCollectionsWithPendingChanges(
      adapter as unknown as DrizzleAdapter,
      dialect
    );

    const schemaVersion = await statusSchemaVersion(
      adapter as unknown as DrizzleAdapter,
      dialect,
      logger
    );

    const { registry, registryError } = await compareRegistry(
      adapter as unknown as DrizzleAdapter,
      dialect,
      cwd,
      configResult,
      logger,
      migrationsDir
    );

    const outOfStep =
      options.check === true
        ? outOfStepMigrations(
            migrationStatuses,
            failedRollbacks,
            ledger.changedOldBuilderFiles ?? []
          )
        : [];

    printReport(options, context, {
      migrations: migrationStatuses,
      failedRollbacks,
      collections: pendingCollections,
      registry,
      ...(registryError !== undefined ? { registryError } : {}),
      ignoredOldBuilderFiles,
      schemaVersion,
      ...(options.check === true ? { outOfStep } : {}),
      summary: summaryOf(migrationStatuses, pendingCollections),
    });
    // The gate's verdict, once the report is printed: out of step is 2, in step leaves 0.
    if (outOfStep.length > 0) process.exitCode = 2;
  } finally {
    await adapter.disconnect();
  }
}

/** The schema version's line of the status, as text. */
function displaySchemaVersion(
  version: string | null,
  context: CommandContext
): void {
  context.logger.keyValue("Schema version", version ?? "none stored");
}

/**
 * The database's schema version as the status reports it, by the one reading
 * a site's command door answers with too (`reportedSchemaVersion`). A
 * database `nextly migrate` has not prepared has no table to read it from:
 * that reads as none stored, as the version of a database never migrated.
 */
async function statusSchemaVersion(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  logger: CommandContext["logger"]
): Promise<string | null> {
  try {
    return await reportedSchemaVersion(adapter.getDrizzle(), dialect);
  } catch (error) {
    logger.debug(`Schema version not read: ${describeError(error)}`);
    return null;
  }
}

/**
 * The database, opened read-only: a report changes nothing, so a SQLite file that is not there
 * is not made (an empty database there would read as "nothing applied"), and nothing is set on
 * the file. One that is not there, or cannot be opened, ends the run as could-not-run.
 */
async function openReadOnly(
  options: ResolvedMigrateStatusOptions,
  logger: CommandContext["logger"],
  target: { dialect: SupportedDialect; databaseUrl: string | undefined }
): Promise<CLIDatabaseAdapter> {
  try {
    const opened = await openDryRunAdapter({
      dialect: target.dialect,
      databaseUrl: target.databaseUrl,
      logger: options.verbose ? logger : undefined,
    });
    if ("missing" in opened) {
      throw connectionFailure(target.dialect, opened.missing);
    }
    logger.debug("Database connected");
    return opened;
  } catch (error) {
    endWithError(options, logger, openFailureText(error), error);
  }
}

/**
 * The summary's counts. Every applied variant counts as applied, so the count is of the rows
 * actually applied, whether the file was modified, is missing or was removed since.
 */
function summaryOf(
  statuses: readonly MigrationStatus[],
  collections: readonly CollectionPendingChange[]
): MigrateStatusResult["summary"] {
  const count = (...wanted: MigrationStatus["status"][]) =>
    statuses.filter(m => wanted.includes(m.status)).length;
  return {
    applied: count(
      "applied",
      "applied (modified)",
      "applied (file missing)",
      "applied (file removed)"
    ),
    pending: count("pending"),
    failed: count("failed"),
    unfinished: count("unfinished"),
    collectionsWithPendingChanges: collections.length,
  };
}

/** The report: the one document under `--json`, otherwise the listing and, with `--check`, its verdict. */
function printReport(
  options: ResolvedMigrateStatusOptions,
  context: CommandContext,
  result: MigrateStatusResult
): void {
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  displaySchemaVersion(result.schemaVersion, context);
  displayStatus(result.migrations, result.collections, result.summary, context);
  displayFailedRollbacks(result.failedRollbacks, context);
  displayRegistryDisagreements(result.registry, result.registryError, context);
  if (result.outOfStep !== undefined) {
    displayVerdict(result.outOfStep, context.logger);
  }
}

/** A migration out of step here, and why, in the words `--check` reports it with. */
interface OutOfStep {
  filename: string;
  reason:
    | "not applied here"
    | "failed"
    | "failed: its last attempt recorded no outcome"
    | "applied here but missing from the folder"
    | "edited since it was applied (checksum differs)"
    | "a rollback of it failed or stopped part-way, so the schema may not match it"
    | "changed since it was recognised as a file an earlier Schema Builder wrote";
}

/**
 * The migrations `--check` finds out of step, read from the statuses the listing shows: one in
 * the folder not applied here, one whose run failed or stopped with no outcome, one applied here
 * whose file the folder lacks, and one whose file changed since it ran. A file removed on purpose
 * (`migrate:resolve --removed`) is in step, as `nextly migrate` takes it.
 *
 * Two more, read beside the statuses: an applied migration whose newest rollback failed or stopped
 * part-way (`possiblyPartial`), since part of its DOWN may have committed and the schema may no
 * longer be what it applied; a rollback rolled back whole leaves it applied and is only listed.
 * And a marked old Builder file changed since it was recognised, which `nextly migrate` refuses.
 */
function outOfStepMigrations(
  statuses: readonly MigrationStatus[],
  failedRollbacks: readonly FailedRollback[],
  changedOldBuilderFiles: readonly ChangedOldBuilderFile[]
): OutOfStep[] {
  const reasons: Record<MigrationStatus["status"], OutOfStep["reason"] | null> =
    {
      applied: null,
      "applied (file removed)": null,
      pending: "not applied here",
      failed: "failed",
      unfinished: "failed: its last attempt recorded no outcome",
      "applied (file missing)": "applied here but missing from the folder",
      "applied (modified)": "edited since it was applied (checksum differs)",
    };
  return [
    ...statuses.flatMap(({ filename, status }) => {
      const reason = reasons[status];
      return reason === null ? [] : [{ filename, reason }];
    }),
    ...failedRollbacks
      .filter(rollback => rollback.possiblyPartial)
      .map(({ filename }) => ({
        filename,
        reason:
          "a rollback of it failed or stopped part-way, so the schema may not match it" as const,
      })),
    ...changedOldBuilderFiles.map(({ file }) => ({
      filename: file,
      reason:
        "changed since it was recognised as a file an earlier Schema Builder wrote" as const,
    })),
  ];
}

/** `--check`'s verdict under the listing: in step, or each migration out of step with its reason. */
function displayVerdict(
  outOfStep: readonly OutOfStep[],
  logger: CommandContext["logger"]
): void {
  logger.newline();
  if (outOfStep.length === 0) {
    logger.success(
      "Every migration in the folder is applied here, and none changed since."
    );
    return;
  }
  for (const { filename, reason } of outOfStep) {
    logger.error(`${filename}: ${reason}`);
  }
}

/**
 * With `--check`, what ends the run on a migration file that is there and cannot be read: it may
 * be a migration not applied here, so the check cannot answer "in step", and the run ends as
 * could-not-tell (1). Without it, nothing: the listing leaves such a file out, as it always has.
 */
function unreadableFileEndsCheck(
  options: ResolvedMigrateStatusOptions,
  logger: CommandContext["logger"]
): { onUnreadable?: (filePath: string, error: unknown) => void } {
  if (options.check !== true) return {};
  return {
    onUnreadable: (filePath, error) =>
      endWithError(
        options,
        logger,
        `Could not read the migration file ${filePath}: ${describeError(error)}`,
        error
      ),
  };
}

/**
 * What a status run does with the schema lock as it read it, returning the holder where it is
 * held. With `--check` a held lock ends the run as could-not-run (exit 1): a migration is in
 * progress, so the ledger may be part-written, and "out of step" read from it would be wrong.
 * Without it the listing goes on under a warning naming the holder. A lock that could not be read
 * also ends a `--check` run with 1, since the check cannot tell whether a run is writing the
 * ledger; the listing is warned about it once and goes on, the ledger being the best answer there
 * is.
 */
function runInProgress(
  reading: SchemaLockReading,
  options: ResolvedMigrateStatusOptions,
  logger: CommandContext["logger"],
  /** Whether a lock that could not be read was already warned about in this run. */
  told: { unknown: boolean }
): string | undefined {
  if (reading.state === "unknown") {
    if (options.check === true) {
      endWithError(
        options,
        logger,
        `Could not tell whether a migration is in progress: ${reading.reason}.`,
        migrationLockUnreadable(reading.reason)
      );
    }
    if (told.unknown) return undefined;
    told.unknown = true;
    statusNotice(
      options,
      logger,
      `Could not tell whether a migration is in progress: ${reading.reason}.`
    );
    return undefined;
  }
  if (reading.state !== "held") return undefined;
  const holder = describeHolder(reading.holder);
  if (options.check === true) {
    endWithError(
      options,
      logger,
      `A migration is in progress: ${holder} Run this check again when it finishes.`,
      migrationInProgress(holder)
    );
  }
  statusNotice(
    options,
    logger,
    `A migration is in progress: ${holder} The listing below may change when it finishes.`
  );
  return holder;
}

/** A warning: on standard error under `--json`, so standard output holds only the document. */
function statusNotice(
  options: ResolvedMigrateStatusOptions,
  logger: CommandContext["logger"],
  line: string
): void {
  if (options.json === true) process.stderr.write(`${line}\n`);
  else logger.warn(line);
}

/**
 * The migrations a status run lists: the app's files under its migrations
 * directory, or with `plugin` the modules that plugin ships.
 *
 * A plugin's migrations are modules in its definition, not files under the
 * app's directory, so they are read from there; a module no run has applied
 * yet then reads as pending, as an app file without a ledger row does.
 */
/**
 * Names the old Schema Builder files every reader ignores, and the marked
 * ones that changed since, each with a line: on standard error under
 * `--json`, so standard output holds only the document. Returns the ignored
 * files, for the document's `ignoredOldBuilderFiles`; none for a plugin's
 * modules, which are no files of the folder.
 */
async function nameOldBuilderFiles(args: {
  plugin: string | undefined;
  migrationsDir: string;
  dialect: SupportedDialect;
  declared: DeclaredNames | undefined;
  changed: readonly ChangedOldBuilderFile[] | undefined;
  json: boolean | undefined;
  logger: CommandContext["logger"];
}): Promise<string[]> {
  if (args.plugin !== undefined) return [];
  const folder = await readMigrationFolder(
    args.migrationsDir,
    args.dialect,
    args.declared
  );
  const lines = [
    ...folder.oldBuilderFiles.map(oldBuilderFileLine),
    ...(args.changed ?? []).map(changedOldBuilderFileLine),
  ];
  for (const line of lines) {
    if (args.json === true) process.stderr.write(`${line}\n`);
    else args.logger.info(line);
  }
  return folder.oldBuilderFiles.map(f => f.file);
}

/**
 * The line naming a marked old Builder file that no longer carries the
 * signature, and the part it lacks: every history check refuses it.
 */
function changedOldBuilderFileLine(file: ChangedOldBuilderFile): string {
  return `${file.file} ${markedFileChange(file)} since it was recognised as a file an earlier Schema Builder wrote, and lacks: ${file.lacks.join(", ")}. \`nextly migrate\` refuses it until it is restored, deleted or accepted with \`nextly migrate:resolve --applied ${file.file}\`.`;
}

export async function migrationEntries(args: {
  plugin?: string;
  plugins: readonly PluginDefinition[];
  migrationsDir: string;
  dialect: SupportedDialect;
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
  /**
   * Told of each app migration file that is there and could not be read, before the entries are
   * returned. Without it such a file is left out.
   */
  onUnreadable?: (filePath: string, error: unknown) => void;
}): Promise<MigrationEntry[]> {
  return args.plugin
    ? pluginModuleEntries(args.plugins, args.plugin)
    : discoverMigrations(
        args.migrationsDir,
        args.dialect,
        args.declared,
        args.onUnreadable
      );
}

async function discoverMigrations(
  migrationsDir: string,
  dialect: SupportedDialect,
  declared: DeclaredNames | undefined,
  onUnreadable: ((filePath: string, error: unknown) => void) | undefined
): Promise<ParsedMigration[]> {
  const { readable, unreadable } = await migrationFilesWithText(
    migrationsDir,
    dialect,
    declared
  );
  for (const { filePath, error } of unreadable) onUnreadable?.(filePath, error);
  return readable.map(({ baseName, filePath, content }) =>
    parseMigrationFile(baseName, filePath, content)
  );
}

function parseMigrationFile(
  name: string,
  filePath: string,
  content: string
): ParsedMigration {
  const checksum = checksumOf(content);

  const collectionsMatch = content.match(/^-- Collections?:\s*(.+)$/m);
  const collections = collectionsMatch
    ? collectionsMatch[1].split(",").map(c => c.trim())
    : [];

  const timestampMatch = name.match(/^(\d{8}_\d{6})/);
  const timestamp = timestampMatch?.[1] ?? name;

  return {
    name,
    filePath,
    checksum,
    transaction: !marksNoTransaction(content),
    collections,
    timestamp,
  };
}

/**
 * What a status run reads from the ledger (`nextly_schema_events`): each
 * migration's recorded state (`ledgerRecords`), and the rollbacks that failed.
 *
 * A ledger that is not there yet belongs to an install no migrate has run on,
 * so nothing is recorded. A ledger that is there and cannot be read is a
 * fault, and is raised: turning it into an empty ledger listed every applied
 * migration as pending, which is the report most likely to be acted on.
 */
export async function readStatusLedger(
  adapter: Pick<DrizzleAdapter, "getDrizzle" | "tableExists">,
  dialect: SupportedDialect,
  plugin?: string,
  /**
   * The app's migrations folder. Given, the rows of its old Schema Builder
   * files are left out, as every reader leaves them out, and the marked files
   * that changed since are named in `changedOldBuilderFiles`.
   */
  migrationsDir?: string,
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames
): Promise<{
  applied: MigrationRecord[];
  rollbacks: SchemaEventRow[];
  changedOldBuilderFiles?: ChangedOldBuilderFile[];
}> {
  if (!(await adapter.tableExists("nextly_schema_events"))) {
    return { applied: [], rollbacks: [] };
  }
  const repo = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
  const fileApplies = await repo.listFileApplies();
  const rollbacks = await repo.listFailedRollbacks();
  // Each applied file removed on purpose (`migrate:resolve --removed`).
  const removals = await repo.listFileRemovals();
  if (plugin !== undefined || migrationsDir === undefined) {
    return { applied: ledgerRecords(fileApplies, plugin, removals), rollbacks };
  }
  const oldBuilder = await readOldBuilderLedger(
    { migrationsDir, dialect, declared },
    repo,
    [...fileApplies, ...rollbacks]
  );
  const kept = (rows: SchemaEventRow[]) =>
    rows.filter(
      row => row.filename === null || !oldBuilder.ignoredRows.has(row.filename)
    );
  return {
    applied: ledgerRecords(kept(fileApplies), undefined, removals),
    rollbacks: kept(rollbacks),
    changedOldBuilderFiles: oldBuilder.changed,
  };
}

/** An applied migration whose latest rollback attempt failed or stopped. */
export interface FailedRollback {
  filename: string;
  failedAt: Date;
  note: string | null;
  /**
   * The DOWN may have committed part of its statements: on MySQL, or where
   * it ran outside a transaction (`outsideTransaction`).
   */
  possiblyPartial: boolean;
  /** The DOWN ran outside a transaction, as its migration is marked to. */
  outsideTransaction: boolean;
  /**
   * The attempt recorded no outcome: its process stopped, or is still
   * running. Its start is recorded only where part of a DOWN can commit
   * before it ends, so it is `possiblyPartial` too.
   */
  stopped: boolean;
}

/**
 * The applied migrations whose most recent rollback failed, or stopped with
 * no outcome, after they were applied. The failure does not change the migration's applied state — on
 * PostgreSQL and SQLite the DOWN was rolled back whole — but on MySQL part
 * of it may have committed, and the operator needs to know either way that
 * the schema was touched since.
 */
export function failedRollbacksSinceApply(
  applied: readonly MigrationRecord[],
  rollbacks: SchemaEventRow[]
): FailedRollback[] {
  // Keyed by the ledger key (`ledgerFilename`) on both sides: an early release recorded an app
  // migration bare, and `migrate:down` records its rollback with `.sql`, and the two are one
  // migration, as every reader of the applied set takes them.
  const newestFailure = newestEventsByFilename(
    rollbacks.map(row =>
      row.filename === null
        ? row
        : { ...row, filename: ledgerFilename(row.filename) }
    )
  );
  const failures: FailedRollback[] = [];
  for (const record of applied) {
    if (record.status !== "applied") continue;
    const failure = newestFailure.get(ledgerFilename(record.filename));
    // Only a newest rollback that failed or stopped is one: an attempt that
    // ended with nothing applied resolved it, and the failures before it.
    if (
      failure === undefined ||
      !attemptUnfinished(failure) ||
      failure.startedAt <= record.appliedAt
    ) {
      continue;
    }
    const stopped = failure.status === "in_progress";
    failures.push({
      filename: record.filename,
      failedAt: failure.startedAt,
      note: failure.note,
      possiblyPartial:
        stopped ||
        failure.note?.startsWith(PARTIAL_ROLLBACK_NOTE) === true ||
        failure.note?.startsWith(NO_TRANSACTION_ROLLBACK_NOTE) === true,
      outsideTransaction:
        failure.note?.startsWith(NO_TRANSACTION_ROLLBACK_NOTE) === true,
      stopped,
    });
  }
  return failures;
}

/** Warns about each applied migration whose rollback failed. */
function displayFailedRollbacks(
  failures: readonly FailedRollback[],
  context: CommandContext
): void {
  for (const failure of failures) {
    const failed = `${failure.filename}: a rollback failed at ${formatDate(failure.failedAt)}`;
    const compare =
      "It is still recorded as applied; compare the schema with the migration before running migrate or migrate:down again.";
    context.logger.warn(
      failure.stopped
        ? `${failure.filename}: a rollback started at ${formatDate(failure.failedAt)} recorded no outcome: the process running it stopped, or is still running, and part of its DOWN may have committed. ${compare}`
        : failure.outsideTransaction
          ? `${failed}. Its DOWN ran outside a transaction, so the statements before the failing one stayed applied. ${compare}`
          : failure.possiblyPartial
            ? `${failed}, and MySQL may have committed part of its DOWN. ${compare}`
            : `${failed} and was undone; it is still applied.`
    );
  }
}

/**
 * Each migration's current standing in the ledger (`standingsByFilename`, the
 * rule `migrate` and `migrate:down` read it by): the outcome that records it
 * applied, or else its unresolved attempt (`failed`, or still `in_progress`).
 * A migration with neither is not listed here, and reads as pending.
 *
 * An app migration's state is its latest outcome, so an attempt that failed
 * or stopped after it never makes an applied migration read as pending.
 *
 * Plugin rows belong to their own migration stream: excluded unless
 * `plugin` names one, so the app's listing never reports them as
 * "applied (file missing)".
 */
export function ledgerRecords(
  rows: SchemaEventRow[],
  plugin?: string,
  /** The recorded removals (`listFileRemovals`): an applied migration among them is marked `removed`. */
  removals: readonly SchemaEventRow[] = []
): MigrationRecord[] {
  // A removal stands for the applied outcome it was recorded after.
  const removed = removedOnPurpose(scopeLedgerRows(rows, plugin), [
    ...removals,
  ]);
  const records: MigrationRecord[] = [];
  for (const standing of standingsByFilename(
    scopeLedgerRows(rows, plugin)
  ).values()) {
    // An applied migration is listed as applied, as `nextly migrate` reads
    // it. Otherwise an attempt that never finished is listed as one, not as
    // pending: `nextly migrate` may refuse it until it is finished or cleared.
    const r =
      standing.state === "applied"
        ? standing.outcome
        : standing.unresolvedAttempt;
    if (r === undefined) continue;
    // A filename only a file's own ledger rows have can be listed as removed.
    const fileRemoved =
      standing.state === "applied" &&
      r.filename !== null &&
      removed.has(r.filename);
    records.push(recordOf(r, fileRemoved));
  }
  return records;
}

/** A ledger row as the listing records it; `removed` for an applied migration whose removal was recorded. */
function recordOf(r: SchemaEventRow, removed: boolean): MigrationRecord {
  return {
    id: r.id,
    filename: r.filename ?? "",
    sha256: r.sha256 ?? "",
    status:
      r.status === "applied"
        ? "applied"
        : r.status === "failed"
          ? "failed"
          : "unfinished",
    appliedBy: null,
    durationMs: r.durationMs ?? null,
    errorJson: null,
    appliedAt: r.startedAt,
    ...(removed ? { removed: true } : {}),
  };
}

// F11: small coercion helpers for adapter-returned `Record<string, unknown>`.
// Avoids the `String(unknown)` no-base-to-string lint trip when the column
// might (in theory) come back as an object.
function coerceString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return "";
}

function coerceStringOrNull(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return null;
}

async function getCollectionsWithPendingChanges(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect
): Promise<CollectionPendingChange[]> {
  let query: string;

  switch (dialect) {
    case "postgresql":
      query = `
        SELECT "slug", "name", "migration_status", "last_migration_id"
        FROM "dynamic_collections"
        WHERE "migration_status" != 'applied'
        ORDER BY "name" ASC
      `;
      break;
    case "mysql":
      query = `
        SELECT \`slug\`, \`name\`, \`migration_status\`, \`last_migration_id\`
        FROM \`dynamic_collections\`
        WHERE \`migration_status\` != 'applied'
        ORDER BY \`name\` ASC
      `;
      break;
    case "sqlite":
      query = `
        SELECT "slug", "name", "migration_status", "last_migration_id"
        FROM "dynamic_collections"
        WHERE "migration_status" != 'applied'
        ORDER BY "name" ASC
      `;
      break;
    default:
      return [];
  }

  try {
    const results = await adapter.executeQuery<Record<string, unknown>>(query);

    return results.map(row => ({
      slug: coerceString(row.slug),
      name: coerceString(row.name),
      migrationStatus: coerceString(row.migration_status),
      lastMigrationId: coerceStringOrNull(row.last_migration_id),
    }));
  } catch {
    return [];
  }
}

// F11: derive the per-row status from file-vs-record state. Three new
// outcomes vs the pre-F11 model:
// - `applied (modified)`: hash mismatch. File edited after apply.
// - `applied (file missing)`: DB has the row but the .sql is gone.
//   `nextly migrate` will treat the latter as MIGRATION_MISSING (exit 3),
//   but `migrate:status` keeps surfacing it as a row so operators can
//   investigate and either restore the file or contact whoever deleted it.

/**
 * The modules plugin `plugin` ships (`--plugin <name>`), in the order they
 * run, as the entries their status is judged from.
 *
 * Each is keyed by its ledger filename (`qualifiedFilename`) and carries the
 * checksum of its content as it is now, the value the runner compares an
 * applied module with, so a module changed since it ran reads as modified.
 * A plugin the config does not list ships nothing, and each of its recorded
 * rows reads as applied with its module missing.
 */
export function pluginModuleEntries(
  plugins: readonly PluginDefinition[],
  plugin: string
): MigrationEntry[] {
  const definition = configuredPlugin(plugins, plugin);
  return orderedMigrations(
    definition?.contributes?.schema?.migrations ?? []
  ).map(module => ({
    name: qualifiedFilename(plugin, module.name),
    checksum: migrationChecksum(module),
    transaction: module.transaction !== false,
  }));
}

/** The plugin the configuration lists under `name` (`--plugin <name>`), if it lists one. */
function configuredPlugin(
  plugins: readonly PluginDefinition[],
  name: string
): PluginDefinition | undefined {
  return plugins.find(p => p.name === name);
}

/** An applied record whose file the folder lacks: removed on purpose when recorded so, else missing. */
function missingFileStatus(record: MigrationRecord): MigrationStatus["status"] {
  if (record.status !== "applied") return record.status;
  return record.removed === true
    ? "applied (file removed)"
    : "applied (file missing)";
}

export function buildMigrationStatuses(
  files: readonly MigrationEntry[],
  applied: MigrationRecord[]
): MigrationStatus[] {
  const stripSql = (f: string): string => f.replace(/\.sql$/i, "");
  const appliedMap = new Map(applied.map(m => [stripSql(m.filename), m]));
  const statuses: MigrationStatus[] = [];

  for (const file of files) {
    const record = appliedMap.get(stripSql(file.name));
    const marked =
      file.transaction === false ? { outsideTransaction: true as const } : {};

    if (record) {
      // An app file is modified only against a checksum the ledger records:
      // a row an earlier version wrote without one reads as matching, as
      // `nextly migrate` takes it, and its next run records one. A plugin's
      // module keeps its own rule, the recorded value compared as it is.
      const checksumMismatch = isPluginLedgerRow(record.filename)
        ? record.sha256 !== file.checksum
        : isRecordedChecksum(record.sha256) && record.sha256 !== file.checksum;
      let status: MigrationStatus["status"];
      if (record.status !== "applied") {
        status = record.status;
      } else if (checksumMismatch) {
        status = "applied (modified)";
      } else {
        status = "applied";
      }

      statuses.push({
        filename: file.name,
        status,
        appliedAt: record.appliedAt,
        durationMs: record.durationMs,
        errorJson: record.errorJson,
        checksumMismatch,
        ...marked,
      });

      appliedMap.delete(stripSql(file.name));
    } else {
      statuses.push({
        filename: file.name,
        status: "pending",
        appliedAt: null,
        durationMs: null,
        errorJson: null,
        checksumMismatch: false,
        ...marked,
      });
    }
  }

  for (const [filename, record] of appliedMap) {
    statuses.push({
      filename,
      status: missingFileStatus(record),
      appliedAt: record.appliedAt,
      durationMs: record.durationMs,
      errorJson: record.errorJson,
      checksumMismatch: false,
    });
  }

  return statuses.sort((a, b) =>
    compareStatusFilenames(a.filename, b.filename)
  );
}

/**
 * The order statuses are listed in: the app's files first, by name, then each
 * plugin's modules, grouped by plugin, in the order the runner applies them
 * (`compareModuleNames`). One comparison of whole filenames listed a plugin's
 * modules in an order of its own, so `10_more` read as after `1_init` here
 * while it runs before it.
 */
function compareStatusFilenames(a: string, b: string): number {
  const pluginA = pluginOfLedgerRow(a);
  const pluginB = pluginOfLedgerRow(b);
  if (pluginA === null || pluginB === null) {
    if (pluginA !== pluginB) return pluginA === null ? -1 : 1;
    return a.localeCompare(b);
  }
  if (pluginA !== pluginB) return pluginA.localeCompare(pluginB);
  const prefix = qualifiedFilename(pluginA, "").length;
  return compareModuleNames(a.slice(prefix), b.slice(prefix));
}

function displayStatus(
  migrations: MigrationStatus[],
  collections: CollectionPendingChange[],
  summary: MigrateStatusResult["summary"],
  context: CommandContext
): void {
  const { logger } = context;

  if (migrations.length === 0) {
    logger.newline();
    logger.info("No migrations found.");
    logger.info(
      'Run `nextly migrate:create --name="<migration-name>"` to create a migration.'
    );
  } else {
    logger.newline();

    // F11: dropped Batch column (forward-only model has no batches);
    // added Duration so operators can spot slow migrations at a glance.
    const headers = ["Migration", "Status", "Applied At", "Duration"];
    const rows: (string | number | boolean)[][] = migrations.map(m => {
      const statusDisplay = `${formatStatusForDisplay(m.status)}${
        m.outsideTransaction ? " (no transaction)" : ""
      }`;
      return [
        m.filename,
        statusDisplay,
        m.appliedAt ? formatDate(m.appliedAt) : "-",
        m.durationMs !== null ? `${m.durationMs}ms` : "-",
      ];
    });

    logger.table(headers, rows);
    for (const hint of statusHints(migrations)) logger.info(hint);
    if (context.options.verbose) logVerboseDetails(migrations, logger);

    logger.newline();
    const line = summaryLine(summary);
    if (line !== undefined) logger.info(line);
  }

  if (collections.length > 0) logPendingCollections(collections, logger);
}

/** The notes under the table that explain a status some row shows. */
function statusHints(migrations: readonly MigrationStatus[]): string[] {
  const hints: string[] = [];
  if (migrations.some(m => m.status === "unfinished")) {
    hints.push(
      "(unfinished): its last attempt recorded no outcome: the process running it stopped, or is still running. `nextly migrate` refuses one that runs outside a transaction, or any on MySQL, until it is finished by hand and recorded, or reversed and cleared with `nextly migrate:resolve --failed-cleanup <file>`."
    );
  }
  if (migrations.some(m => m.outsideTransaction && m.status === "pending")) {
    hints.push(
      "(no transaction): marked -- nextly:no-transaction (a plugin module: transaction: false), so it runs outside a transaction; if a statement fails, the statements before it stay applied."
    );
  }
  return hints;
}

/** `--verbose`: each failure's recorded error, and each edited migration. */
function logVerboseDetails(
  migrations: readonly MigrationStatus[],
  logger: CommandContext["logger"]
): void {
  const failedMigrations = migrations.filter(
    m => m.status === "failed" && m.errorJson
  );
  if (failedMigrations.length > 0) {
    logger.newline();
    logger.error("Error Details:");
    for (const m of failedMigrations) {
      // F11: render the structured error_json so operators see SQLSTATE
      // and the failing statement, not just an opaque message.
      const e = m.errorJson;
      logger.error(`  ${m.filename}: ${e?.message ?? "unknown error"}`);
      if (e?.sqlState) logger.error(`    sqlState: ${e.sqlState}`);
      if (e?.statement) logger.error(`    statement: ${e.statement}`);
    }
  }

  const modifiedMigrations = migrations.filter(m => m.checksumMismatch);
  if (modifiedMigrations.length > 0) {
    logger.newline();
    logger.warn("Modified Migrations (checksum mismatch):");
    for (const m of modifiedMigrations) {
      logger.warn(`  ${m.filename}`);
    }
  }
}

/** The summary line, naming each non-zero count, or undefined for none. */
export function summaryLine(
  summary: MigrateStatusResult["summary"]
): string | undefined {
  const parts = (
    [
      [summary.applied, "applied"],
      [summary.pending, "pending"],
      [summary.failed, "failed"],
      [summary.unfinished, "unfinished"],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  return parts.length > 0 ? `Summary: ${parts.join(", ")}` : undefined;
}

/** The collections whose schema changed with no migration for it yet. */
function logPendingCollections(
  collections: readonly CollectionPendingChange[],
  logger: CommandContext["logger"]
): void {
  logger.newline();
  logger.divider();
  logger.newline();
  logger.info("Collections with Pending Changes");
  logger.newline();

  const collHeaders = ["Collection", "Slug", "Status"];
  const collRows: (string | number | boolean)[][] = collections.map(c => [
    c.name,
    c.slug,
    c.migrationStatus,
  ]);

  logger.table(collHeaders, collRows);

  logger.newline();
  logger.info(
    `${formatCount(collections.length, "collection")} with pending schema changes.`
  );
  logger.info(
    'Run `nextly migrate:create --name="<migration-name>"` to generate migrations.'
  );
}

// F11: render the status union as a human-friendly string. Title-cased
// for table display; matches the colour intent (green = applied, yellow
// = applied (modified), red = applied (file missing) / failed). The
// underlying logger doesn't take colours here; we just title-case the text.
function formatStatusForDisplay(status: MigrationStatus["status"]): string {
  switch (status) {
    case "applied":
      return "Applied";
    case "applied (modified)":
      return "Applied (modified)";
    case "applied (file missing)":
      return "Applied (file missing)";
    case "applied (file removed)":
      return "Applied (file removed)";
    case "pending":
      return "Pending";
    case "failed":
      return "Failed";
    case "unfinished":
      return "Unfinished";
  }
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * The registry rows against the tables they name, and the declared entities
 * against the rows: the comparison `nextly migrate` makes when it finishes.
 *
 * A comparison that cannot run is reported, not raised, so the migration
 * listing above it still prints: it is the part of this command a deploy
 * script reads first. The registry services read their tables by name, so the
 * resolver a CLI run has no boot to install is installed here.
 */
async function compareRegistry(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect,
  cwd: string,
  configResult: LoadConfigResult,
  logger: CommandContext["logger"],
  /** The app's migrations, whose newest applied record the rows are compared with. */
  migrationsDir: string
): Promise<{
  registry: RegistryDisagreements | null;
  registryError?: string;
}> {
  try {
    installRegistryResolver(adapter);
    const { entities } = await resolveDeclaredSchema({
      projectRoot: cwd,
      config: configResult.config,
      deferredExtends: configResult.deferredExtends,
    });
    return {
      registry: await findRegistryDisagreements({
        adapter,
        dialect,
        declared: entities,
        logger,
        migrations: migrationsToCompare(adapter, dialect, migrationsDir),
      }),
    };
  } catch (error) {
    return { registry: null, registryError: describeError(error) };
  }
}

/** Warns about each place the registry and the tables disagree. */
function displayRegistryDisagreements(
  registry: RegistryDisagreements | null,
  registryError: string | undefined,
  context: CommandContext
): void {
  if (registryError !== undefined) {
    context.logger.warn(
      `Could not compare the registry with the tables: ${registryError}`
    );
    return;
  }
  const lines = registryDisagreementLines(registry);
  if (lines.length === 0) return;
  const { logger } = context;
  logger.newline();
  logger.divider();
  logger.newline();
  logger.info("Registry and Tables");
  logger.newline();
  for (const line of lines) logger.warn(line);
}

/**
 * The action of `nextly migrate:status`, loaded when it runs.
 */
export async function migrateStatusAction(
  cmdOptions: MigrateStatusCommandOptions,
  cmd: Command
): Promise<void> {
  const { context, options } = commandRun(cmdOptions, cmd);
  const resolvedOptions: ResolvedMigrateStatusOptions = options;
  // With --check, 2 is the verdict "out of step"; settings that name two databases leave nothing
  // to judge, so their refusal ends 1, could not tell.
  setRefusalStatus(options.check === true ? 1 : 2);

  try {
    await runMigrateStatus(resolvedOptions, context);
  } catch (error) {
    endWithError(resolvedOptions, context.logger, describeError(error), error);
  }
}
