/**
 * The steps and refusals around the core pass: first-run and retirement steps, a database
 * behind its ledger, field-group history, and migrations out of order or unresolved.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  storageNamesFor,
  type FieldGroupNaming,
} from "../../../domains/field-groups/services/field-group-storage-names";
import { resolveRegistryNameFromCatalog } from "../../../domains/field-groups/storage/resolve-storage-names";
import { sharedFileRecoveryAdvice } from "../../../domains/i18n/migration/plan-field-leaves-migration";
import {
  appliedPluginSnapshots,
  appliedSnapshotsOf,
  databaseBehindError,
  missingFromDatabase,
  type AppliedSnapshot,
  type MissingFromDatabase,
} from "../../../domains/schema/migrate/database-behind-migrations";
import { serviceLoggerOf } from "../../../domains/schema/migrate/deploy-step-deps";
import {
  isFieldGroupTransition,
  type PendingFieldGroupFile,
  refuseMovedStorageBehindLegacyHistory,
  refuseTypeColumnsHistoryDoesNotRecord,
  underDatabaseFieldGroupNames,
} from "../../../domains/schema/migrate/field-group-history";
import {
  firstRunOf,
  refuseMigrationsWithoutMetadata,
  snapshotMetadataOf,
  type AppMigrationStanding,
  type FirstRun,
} from "../../../domains/schema/migrate/first-run";
import { newDatabaseFieldGroupNaming } from "../../../domains/schema/migrate/new-database-naming";
import {
  deletionEventsOfRetiredDocuments,
  type reconcileMigrationMetadata,
  settleRetiredDocumentEvents,
} from "../../../domains/schema/migrate/reconcile-metadata";
import {
  readRegistryRecord,
  type RegistryRecord,
} from "../../../domains/schema/migrate/registry-record";
import { readLiveSchema } from "../../../domains/schema/migrate/statement-judgement";
import { refuseUnresolvedAttempts } from "../../../domains/schema/migrate/unresolved-attempt";
import { coreTableNames } from "../../../domains/schema/migrate-create/app-stream";
import type { EntitySettingsRecord } from "../../../domains/schema/migrate-create/entity-settings";
import {
  snapshotFieldGroupNaming,
  snapshotRecordsFieldGroups,
  type SnapshotFile,
} from "../../../domains/schema/migrate-create/snapshot-io";
import { liveColumnNames } from "../../../domains/schema/pipeline/diff/introspect-live";
import type { CommandContext } from "../../context";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import type { DeclaredNames } from "../../utils/migration-discovery";

import type { MigrateCoreDeps } from "./core-contract";
import {
  appliedPluginModules,
  loadTargetSnapshot,
  readAppHistory,
} from "./files-and-history";
import { findPendingFiles, listMigrationFiles } from "./pending-files";
import { assertPluginHistoriesHold } from "./plugin-phase";

/** The steps of a run that finish retirements earlier runs left, from its Phase 3 arguments. */
export function retirementSteps(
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
export function firstRunSteps(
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
export async function refuseDatabaseBehindLedger(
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
export async function phaseOneFieldGroupRegistry(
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
export async function recordNewDatabaseNaming(
  deps: MigrateCoreDeps,
  newSiteNaming: FieldGroupNaming | undefined
): Promise<void> {
  if (newSiteNaming !== "current") return;
  const { recordNewSiteOnCurrentNames } = await import(
    "../../../domains/field-groups/services/field-group-new-site"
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
export async function refuseFieldGroupHistoryBehindStorage(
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
export async function storedRegistryRecord(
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
export async function refuseMigrationsOutOfOrder(
  deps: MigrateCoreDeps
): Promise<{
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
