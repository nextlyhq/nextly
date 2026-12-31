/**
 * Running the migration files: the target snapshot, uniques and settings a file must hold,
 * columns already added, and discovering and parsing the files.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { refuseAnswersInAnotherLanguage } from "../../../domains/i18n/migration/answer-language";
import type { LocalizationMigrationIntent } from "../../../domains/i18n/migration/migration-intent";
import { sharedFileRecoveryAdvice } from "../../../domains/i18n/migration/plan-field-leaves-migration";
import type { BusyTableRun } from "../../../domains/schema/busy-table/run-unit";
import { boundedStopRecord } from "../../../domains/schema/busy-table/stopped-record";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import type { ExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import {
  checkCompanionFiles,
  warnOfSnapshotlessFile,
} from "../../../domains/schema/migrate/companion-drift";
import {
  assertNotPartiallyApplied,
  applyFailedError,
  reconcileFile,
  runRecordedAttempt,
  snapshotsEquivalent,
} from "../../../domains/schema/migrate/drift-reconcile";
import {
  isFieldGroupTransition,
  refuseFieldGroupTransitionOnLegacy,
} from "../../../domains/schema/migrate/field-group-history";
import type { PluginEntitySources } from "../../../domains/schema/migrate/plugin/plugin-collection-sources";
import { asServiceLogger } from "../../../domains/schema/migrate/reconcile-metadata";
import { typeChangedRowsWriter } from "../../../domains/schema/migrate/registry-writer";
import { refuseRequiredColumnsOverNulls } from "../../../domains/schema/migrate/required-column-guard";
import {
  constructsAdded,
  refuseUnitTheServerCannotHold,
} from "../../../domains/schema/migrate/server-constructs";
import {
  danglingOnAddedKeys,
  proveStatements,
} from "../../../domains/schema/migrate/snapshot-proof";
import {
  assertRunnableStatements,
  splitSqlStatements,
} from "../../../domains/schema/migrate/split-sql";
import { danglingReferences } from "../../../domains/schema/migrate/sqlite-foreign-keys";
import { readLiveSchema } from "../../../domains/schema/migrate/statement-judgement";
import {
  adoptUniqueIndexesAlreadyThere,
  type AdoptedUniqueIndex,
  refuseUniqueIndexesOverRepeats,
  withoutAdoptedIndexes,
} from "../../../domains/schema/migrate/unique-column-guard";
import {
  mergeContributions,
  narrowToContributions,
} from "../../../domains/schema/migrate-create/app-stream";
import {
  EMPTY_SNAPSHOT,
  type SnapshotFile,
} from "../../../domains/schema/migrate-create/snapshot-io";
import {
  assertNoForeignDrops,
  readLiveColumns,
  readLiveElements,
  readLiveIndexTables,
  readLiveTables,
} from "../../../domains/schema/ownership/drop-guard";
import {
  isGeneratedText,
  runFileHistories,
} from "../../../domains/schema/ownership/going-indexes";
import { judgeIndexDrops } from "../../../domains/schema/ownership/index-drop-targets";
import { withoutRecordedPluginElements } from "../../../domains/schema/ownership/recorded-drift";
import {
  readingOthersElements,
  refuseRunRemovingOthersElements,
  removedElementsSourcesOn,
} from "../../../domains/schema/ownership/removed-elements";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import type {
  ContributedElements,
  NextlySchemaSnapshot,
} from "../../../domains/schema/pipeline/diff/types";
import { snapshotComparableTables } from "../../../domains/schema/pipeline/managed-tables";
import {
  isSchemaLockLost,
  lostLockError,
} from "../../../domains/schema/pipeline/schema-lock";
import { refuseFileTypeChanges } from "../../../domains/schema/value-conversion/type-change/file-type-changes";
import { NextlyError } from "../../../errors";
import type { CommandContext } from "../../context";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import { textDigest } from "../../utils/data-loss-consent";
import type { DeclaredNames } from "../../utils/migration-discovery";

import {
  adoptedOnTablesOf,
  refuseUnrecognisedBuilderFiles,
} from "./app-history";
import { defaultLanguageOf } from "./deletions";
import { buildSqlExecutor } from "./element-owners";
import {
  discoverMigrations,
  fileRunPlan,
  loadTargetSnapshot,
  safeListTables,
  withAppliedBefore,
} from "./files-and-history";
import type { ParsedMigration } from "./options";
import {
  changeFilesFrom,
  retirementContextOf,
  withApplied,
} from "./pending-files";

/** The newest snapshot of a file before `files[at]`, or null where none before it has one. */
export async function newestSnapshotBefore(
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
    "../../../domains/i18n/migration/translated-unique-preconditions"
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
 * The UP an `adds` or a `joins` companion file should run here: the file's own, less the ADD of
 * any column its translations table already has (`withoutColumnsAlreadyThere`), and, for a
 * `joins` file, less the copy of a column a start already copied from main and recorded
 * (`readI18nSeededFromMain`) — that column is the companion's, a value the author cleared since
 * included, and the copy would bring the main value back over it. Any other file passes
 * untouched.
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
  if (localization?.kind === "enable") {
    return withoutCopyAStartFinished(adapter, localization, upSql);
  }
  if (localization?.kind !== "adds" && localization?.kind !== "joins")
    return upSql;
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
    "../../../domains/i18n/migration/field-added-to-translation"
  );
  const statements = splitSqlStatements(upSql, adapter.dialect);
  const keep = withoutColumnsAlreadyThere(statements, companionTable, live);
  if (localization.kind !== "joins") {
    return packUpStatements(keep, statements.length, upSql);
  }
  // The joins file's copy is the guarded insert of the missing default rows and the default
  // language's refresh, one statement each covering every column the change joins. The columns
  // a record names and the table holds stay out of both, so the file carries only what it still
  // owes; where nothing is owed the copy does not run at all.
  const copied = copiedColumnsOf(keep, companionTable, adapter.dialect);
  const seeded =
    copied.length === 0 ? null : await seededFromMainOf(adapter, localization);
  // A record outlives the column it names when the field went back to shared in between, so a
  // copy is left out only where the table still holds that column before this file runs.
  const owed = copied.filter(
    column => !((seeded?.has(column) ?? false) && live.has(column))
  );
  if (owed.length === copied.length) {
    return packUpStatements(keep, statements.length, upSql);
  }
  const out: string[] = [];
  let copyRebuilt = false;
  for (const statement of keep) {
    if (!isCopyOf(companionTable, adapter.dialect, statement)) {
      out.push(statement);
      continue;
    }
    if (!copyRebuilt && owed.length > 0) {
      const {
        buildDefaultLocaleRefreshStatements,
        buildMissingDefaultRowsInsert,
      } = await import("../../../domains/i18n/migration/generate-up");
      const copy = [
        buildMissingDefaultRowsInsert(
          {
            dialect: adapter.dialect,
            mainTable: localization.spec.mainTable,
            companionTable,
            defaultLocale: localization.spec.defaultLocale,
          },
          owed,
          { status: localization.spec.status === true }
        ),
        ...buildDefaultLocaleRefreshStatements(
          {
            dialect: adapter.dialect,
            mainTable: localization.spec.mainTable,
            companionTable,
            defaultLocale: localization.spec.defaultLocale,
          },
          owed
        ),
      ];
      out.push(...copy);
      copyRebuilt = true;
    }
  }
  return packUpStatements(out, statements.length, upSql);
}

/** Joins the statements kept for this database back into one UP. */
function packUpStatements(
  keep: readonly string[],
  total: number,
  upSql: string
): string {
  return keep.length === total
    ? upSql
    : keep
        .map(statement => `${statement};`)
        .join("\n--> statement-breakpoint\n");
}

/**
 * The UP an `enable` file should run here: the file's own, less its copy into the translations
 * table where a start made that table and recorded its copy of the main values as finished (the
 * transition record says `seeded`). The file was written from a recorded state that had no
 * translations table, as for an entity whose only translated field sits inside a group with no
 * name, which an earlier release did not see; its copy is a plain insert of every entry's
 * default-language row, which the rows that start copied refuse, so `nextly migrate` failed on
 * them. Where the record says anything else the file runs as written: a table nothing records as
 * filled is not this file's to take over.
 */
async function withoutCopyAStartFinished(
  adapter: DrizzleAdapter,
  localization: LocalizationMigrationIntent,
  upSql: string
): Promise<string> {
  const { companionTable } = localization.spec;
  if (!(await adapter.tableExists(companionTable))) return upSql;
  const [{ resolveTransitionStore }, { readI18nTransitionState }] =
    await Promise.all([
      import("../../../domains/i18n/migration/transition-recorder"),
      import("../../../domains/i18n/migration/transition-state"),
    ]);
  const recorded = await readI18nTransitionState(
    await resolveTransitionStore(adapter),
    localization.entity,
    localization.spec.collection
  );
  if (recorded.status !== "seeded") return upSql;
  const statements = splitSqlStatements(upSql, adapter.dialect);
  const keep = statements.filter(
    statement => !isCopyOf(companionTable, adapter.dialect, statement)
  );
  return packUpStatements(keep, statements.length, upSql);
}

/**
 * The file's copy statements are the ones this generator writes for the companion: the guarded
 * insert of the missing default rows, and the refresh of the standing ones.
 */
function isCopyOf(
  companionTable: string,
  dialect: SupportedDialect,
  statement: string
): boolean {
  const quoted = quoteIdentifier(companionTable, dialect);
  return (
    statement.startsWith(`INSERT INTO ${quoted} `) ||
    statement.startsWith(`UPDATE ${quoted} SET `)
  );
}

/**
 * The columns a `joins` file copies, read off its refresh statement's assignments. None where the
 * file carries no refresh, in which case the file runs as it is written.
 */
function copiedColumnsOf(
  statements: readonly string[],
  companionTable: string,
  dialect: SupportedDialect
): string[] {
  const quoted = quoteIdentifier(companionTable, dialect);
  const refresh = statements.find(statement =>
    statement.startsWith(`UPDATE ${quoted} SET `)
  );
  if (refresh === undefined) return [];
  const marker = quoteIdentifier("_", dialect) === `"_"` ? '"' : "`";
  const copied: string[] = [];
  const assignments = new RegExp(
    `${marker}([^${marker}]+)${marker}\\s*=\\s*\\(SELECT`,
    "g"
  );
  for (const match of refresh.matchAll(assignments)) {
    const column = match[1];
    if (column !== undefined) copied.push(column);
  }
  return copied;
}

/** The dialect's quoting around one identifier, as this generator writes it. */
function quoteIdentifier(name: string, dialect: SupportedDialect): string {
  return dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
}

/** The columns a start's copy recorded for the file's entity (`readI18nSeededFromMain`). */
async function seededFromMainOf(
  adapter: DrizzleAdapter,
  localization: LocalizationMigrationIntent
): Promise<ReadonlySet<string>> {
  const [{ resolveTransitionStore }, { readI18nSeededFromMain }] =
    await Promise.all([
      import("../../../domains/i18n/migration/transition-recorder"),
      import("../../../domains/i18n/migration/transition-state"),
    ]);
  return new Set(
    await readI18nSeededFromMain(
      await resolveTransitionStore(adapter),
      localization.entity,
      localization.spec.collection
    )
  );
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
    "../../../domains/i18n/migration/leaving-constraint-preconditions"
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
  } = await import(
    "../../../domains/schema/ownership/schema-owners-repository"
  );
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
  // What the history says of each file: on SQLite it decides whether the file drops a going index
  // first, and on every database which indexes it drops by a name the history does not record.
  const histories = await runFileHistories(
    all,
    plan.runs,
    name => loadTargetSnapshot(metaDir, name),
    dialect,
    m => splitSqlStatements(m.upSql, dialect, m)
  );
  await refuseRunRemovingOthersElements({
    files: all
      .filter(m => plan.runs.has(m))
      .map(m => ({
        name: m.name,
        statements: splitSqlStatements(m.upSql, dialect, m),
        history: histories.get(m),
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

  // Each of those drops reaches only the index it was written for, on this database: every file is
  // looked up before the first runs, and what goes is named (`index-drop-targets.ts`).
  for (const m of all.filter(each => plan.runs.has(each))) {
    const entity = `Migration ${m.name}.sql`;
    const drops = histories.get(m)?.drops ?? [];
    const judged = await readingOthersElements(entity, () =>
      judgeIndexDrops({ db, dialect, entity, drops })
    );
    if (judged.refusal !== undefined) throw judged.refusal;
    for (const notice of judged.notices) logger.warn(`${entity} ${notice}.`);
  }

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
        const indexDrops = histories.get(m)?.drops;
        return executeSql(sqlText, { ...unit, retirements, indexDrops }, after);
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
                  "../../../domains/schema/pipeline/classifier/count-helpers"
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
