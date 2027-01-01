/**
 * The core pass of a migrate (`migrateCore`).
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { container } from "../../../di/container";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { reconcileCore } from "../../../domains/schema/migrate/core-reconcile";
import type { Deletion } from "../../../domains/schema/migrate/data-loss-consent";
import {
  configurationRowsMessage,
  declaredRowCount,
  pointCarriesMetadata,
  type AppMigrationStanding,
} from "../../../domains/schema/migrate/first-run";
import { withOldBuilderMarks } from "../../../domains/schema/migrate/old-builder-ledger";
import { orphanScopeOf } from "../../../domains/schema/migrate/permission-orphans";
import { assertPluginListsSound } from "../../../domains/schema/migrate/plugin/plugin-history";
import { reconcileMigrationMetadata } from "../../../domains/schema/migrate/reconcile-metadata";
import {
  storeRegistryRecord,
  takeOwnedPermissions,
  takeRegistryBaseline,
  type RegistryRecord,
} from "../../../domains/schema/migrate/registry-record";
import {
  endsTheRun,
  isStoppedAtPoint,
  reachStopPoint,
  withStopPoints,
} from "../../../domains/schema/migrate/stop-points";
import type { EntitySettingsRecord } from "../../../domains/schema/migrate-create/entity-settings";
import { withMigrateLock } from "../../../domains/schema/pipeline/locks";
import { assertSchemaLockHeld } from "../../../domains/schema/pipeline/schema-lock";
import {
  newestAppliedAppMigration,
  writeRegistryRows,
} from "../../../domains/schema/schema-version";
import { NextlyError } from "../../../errors";
import type { SupportedDialect } from "../../utils/adapter";
import { CORE_UPGRADE_LABEL } from "../upgrade-steps/core-upgrade-consent";

import {
  assertAppliedFilesPresent,
  assertAppliedFilesUnchanged,
  markOldBuilderFiles,
  nameOldBuilderFiles,
  refuseForkedAppHistory,
  refuseUnrecognisedBuilderFiles,
} from "./app-history";
import type { MigrateCoreDeps, MigrateCoreResult } from "./core-contract";
import {
  firstRunSteps,
  phaseOneFieldGroupRegistry,
  recordNewDatabaseNaming,
  refuseDatabaseBehindLedger,
  refuseFieldGroupHistoryBehindStorage,
  refuseMigrationsOutOfOrder,
  refuseUnresolvedAppAttempts,
  retirementSteps,
  storedRegistryRecord,
} from "./core-steps";
import {
  judgeCoreDeletionsAgreed,
  judgeFileDeletions,
  keptPluginElementsOf,
  tellDeletionsDone,
} from "./deletions";
import {
  recordAppTableOwners,
  recordOwnersAfter,
  refuseEntityOwnerHandoffs,
  syncElementOwners,
} from "./element-owners";
import { runFileMigrations } from "./file-migrations";
import type { AppliedAppMigration } from "./file-migrations";
import { lockOptionsOf, metadataArgsOf } from "./files-and-history";
import {
  assertPluginHistoriesHold,
  assertPluginPrefixesHold,
  assertPluginTablesAreMigratable,
  markLeftoverPermissions,
  recordRemovedPlugins,
  refuseUnwrittenChangesOnceRetired,
} from "./plugin-phase";
import {
  addDocumentColumnsFor,
  beforeEachFile,
  letGoOfEarlierInlineUniquesAfterFiles,
  makeOneToOnesUniqueAfterFiles,
  runMigrationStreams,
} from "./streams";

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
  // What this run is to delete itself, each with the unit it is listed under: judged under the
  // lock, so what another run deleted while this one waited for it is not among them.
  const toDelete = new Map<Deletion, string>();
  // The translations tables deleted entities left that the judgement under the lock covered, for
  // the metadata pass to drop (`judgeLeftoverTranslations`).
  let judgedLeftovers: readonly string[] = [];
  // Whether the core reconcile finished, which what it deletes is told by at the run's end.
  let coreUpgraded = false;

  const reconcile = deps.reconcileCoreFn ?? reconcileCore;
  const runFiles = deps.runFileMigrationsFn ?? runFileMigrations;
  const reconcileMetadata =
    deps.reconcileMetadataFn ?? reconcileMigrationMetadata;
  const withLock = deps.withLock ?? withMigrateLock;
  // What the run deleted is read before the lock is let go, however the run ended (a file that
  // failed may follow others that deleted): after it, another run's deletions would read as its own.
  const lock = (
    adapter: DrizzleAdapter,
    dialect: SupportedDialect,
    run: () => Promise<void>,
    options: Parameters<typeof withMigrateLock>[3]
  ) =>
    withLock(
      adapter,
      dialect,
      async () => {
        try {
          await run();
        } finally {
          await tellDeletionsDone(deps, toDelete, coreUpgraded);
        }
      },
      options
    );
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
      const {
        files: judgedFiles,
        leftovers,
        judged,
      } = await judgeFileDeletions(deps, agreedDeletions);
      judgedLeftovers = leftovers;
      for (const [deletion, unit] of judged) toDelete.set(deletion, unit);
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
              judgeDeletions: async (deletions: readonly Deletion[]) => {
                await judgeCoreDeletionsAgreed(
                  deps,
                  deletions,
                  agreedDeletions
                );
                for (const deletion of deletions) {
                  toDelete.set(deletion, CORE_UPGRADE_LABEL);
                }
              },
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
                  "../../../domains/schema/pipeline/classifier/count-helpers"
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
      coreUpgraded = true;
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
