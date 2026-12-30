/**
 * The migrate command's run (`runMigrate`): announcing it, taking the plugins' steps, moving
 * earlier records, and provisioning the user-field tables.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  appliedFilesOf,
  databaseUpgradeRun,
} from "../../../domains/audit/system-run";
import { registerComponentSchemas } from "../../../domains/field-groups/services/register-field-group-schemas";
import { siteDefaultLanguage } from "../../../domains/i18n/migration/transition-recorder";
import { appDatabaseIdentity } from "../../../domains/schema/builder-save/saved-database";
import {
  recheckBeforeFiles,
  settleAfterMigrate,
  settleBeforeMigrate,
} from "../../../domains/schema/builder-save/settle-at-migrate";
import { busyTableBounds } from "../../../domains/schema/busy-table/bounds";
import { detectLegacyBookkeeping } from "../../../domains/schema/events/legacy-detection";
import { ensureSchemaEventsTable } from "../../../domains/schema/events/schema-events-ddl";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { compileExtensionSchema } from "../../../domains/schema/extension/publish";
import { canPrompt } from "../../../domains/schema/migrate/can-prompt";
import { seedAccessOnCommandConnection } from "../../../domains/schema/migrate/command-access";
import {
  deployStepDeps,
  recordedBeforeTheRun,
  serviceLoggerOf,
} from "../../../domains/schema/migrate/deploy-step-deps";
import {
  isNewDatabaseHistoryUnreadable,
  newDatabaseFieldGroupNaming,
} from "../../../domains/schema/migrate/new-database-naming";
import { withOldBuilderMarks } from "../../../domains/schema/migrate/old-builder-ledger";
import { pluginMigrationArgs } from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import { refuseUnwrittenChanges } from "../../../domains/schema/migrate/refuse-unwritten-changes";
import {
  findRegistryDisagreements,
  migrationsToCompare,
  registryDisagreementLines,
} from "../../../domains/schema/migrate/registry-consistency";
import { resolveDeclaredSchema } from "../../../domains/schema/migrate/resolved-schema";
import { provisionUserFieldStorage } from "../../../domains/users/services/provision-user-field-storage";
import { UserExtSchemaService } from "../../../domains/users/services/user-ext-schema-service";
import { UserFieldDefinitionService } from "../../../domains/users/services/user-field-definition-service";
import { type NextlyError, describeError } from "../../../errors";
import { configWatchAllowed } from "../../../runtime/hmr-listener";
import type { UserConfig } from "../../../users/config/types";
import { busyTableNotices } from "../../busy-table-options";
import type { CommandContext } from "../../context";
import { reportDryRun } from "../../dry-run";
import { exitWithError } from "../../errors";
import {
  openCommandAdapter,
  getDialectDisplayName,
  type CLIDatabaseAdapter,
  type SupportedDialect,
} from "../../utils/adapter";
import { databaseEnvOrThrow } from "../../utils/command-prerequisites";
import { loadConfig } from "../../utils/config-loader";
import { formatDuration, formatCount, type Logger } from "../../utils/logger";
import { installRegistryResolver } from "../../utils/registry-resolver";
import {
  plainTextPasswordCleanup,
  plainTextPasswordNotice,
} from "../clear-plaintext-passwords";
import { type OnMigrateEnding, runPluginsOnMigrate } from "../migrate-hooks";
import {
  appliedBeforeDataSteps,
  EARLIER_RECORDS_MOVED,
  storedDataOfRun,
} from "../stored-data-of-run";
import { upgradeSiteOf } from "../upgrade-steps/localisation-site";

import { migrateCore } from "./core";
import { commandLineConsent } from "./deletions";
import type { MigrateCommandOptions, ResolvedMigrateOptions } from "./options";
import { reportPartsOff } from "./parts-off";
import {
  migrateExitCode,
  migrationsAhead,
  migrationsStillPending,
} from "./pending-files";
import { maybeForceUnlock, previewMigrate } from "./preview";
import { reportMetadataOutcome } from "./streams";
import { MIGRATE_UNFINISHED_EXIT } from "./unfinished-exit";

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
 * of which plugins are installed. Answers how the run ends: as any run, with
 * a hook's failure, or with plugins' work cut short.
 */
async function pluginsOnMigrateStep(args: {
  configResult: Awaited<ReturnType<typeof loadConfig>>;
  adapter: DrizzleAdapter;
  db: ReturnType<DrizzleAdapter["getDrizzle"]>;
  dialect: SupportedDialect;
  logger: CommandContext["logger"];
  applied: number;
}): Promise<OnMigrateEnding> {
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
        "../../../domains/schema/ownership/schema-owners-repository"
      );
      const { readPluginLifecycle } = await import(
        "../../../domains/schema/ownership/plugin-lifecycle-state"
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
    await import("../legacy-bookkeeping");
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
      "../../../domains/field-groups/services/field-group-stored-tables"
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
    // done, and how their hooks end the command: as any run, with a failure,
    // or with their work cut short.
    let appliedThisRun = 0;
    let hooksEnding: OnMigrateEnding = { kind: "done" };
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
            (metadata.rowsSetBack?.length ?? 0) > 0 ||
            metadata.rowsNotWritten.length > 0 ||
            (metadata.leftoversLeft?.length ?? 0) > 0
            ? "No migration files to apply."
            : "Nothing to migrate. Database is up to date."
          : `${formatCount(ran, "migration")} applied.`
      );
      await reportPartsOff(
        configResult.config.plugins ?? [],
        () => new SchemaEventsRepository(db, dialect).listFileApplies(),
        logger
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
        const { ensureLocalizedCompanions } = await import("../dev-build");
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
          "../follow-workflows"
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
        hooksEnding = await upgrade.within(() =>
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
    const hooksFailed =
      hooksEnding.kind === "failed" ? hooksEnding.error : null;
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
      "../../../domains/environments/at-migrate"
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

    // Nothing failed and the schema is applied, but plugins' after-migrate
    // work was cut short, as the hooks' step said: the run ends with its own
    // code, so a deploy script reading the code stops here, and running it
    // again finishes the work. Left for the run to end with, as a command's
    // other codes without an error are.
    if (hooksEnding.kind === "unfinished") {
      process.exitCode = MIGRATE_UNFINISHED_EXIT;
    }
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
