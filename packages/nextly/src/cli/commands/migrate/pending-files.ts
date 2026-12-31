/**
 * Which migration files are pending or ahead, how a run plans them, and the refusals a file
 * the server cannot hold, or an unsettled retirement, meets.
 */

import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import type { ServerConstructCapabilities } from "../../../domains/schema/extension/build-extension-schema";
import { readCoveredEntities } from "../../../domains/schema/migrate/entity-coverage";
import { tablesLeftDropped } from "../../../domains/schema/migrate/file-deletions";
import {
  sidesOfFiles,
  type SidesOf,
} from "../../../domains/schema/migrate/line-states";
import { pluginModuleStatements } from "../../../domains/schema/migrate/plugin/plugin-migration";
import {
  pendingPluginModules,
  type PluginMigrationSet,
} from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import {
  keptDespiteItsDrop,
  unheldWhileDropped,
} from "../../../domains/schema/migrate/reconcile-metadata";
import type { RetirementContext } from "../../../domains/schema/migrate/retired-documents";
import {
  droppedRegisteredEntities,
  fileRetirements,
  type Retirements,
  unsettledRetirement,
} from "../../../domains/schema/migrate/retired-entities";
import {
  constructsAdded,
  refuseUnitTheServerCannotHold,
} from "../../../domains/schema/migrate/server-constructs";
import { splitSqlStatements } from "../../../domains/schema/migrate/split-sql";
import {
  EMPTY_SNAPSHOT,
  snapshotFieldGroupNaming,
  type SnapshotFile,
} from "../../../domains/schema/migrate-create/snapshot-io";
import { tablesDroppedIn } from "../../../domains/schema/ownership/drop-guard";
import type { refuseFileTypeChanges } from "../../../domains/schema/value-conversion/type-change/file-type-changes";
import { NextlyError } from "../../../errors";
import type { CommandContext } from "../../context";
import { CliError } from "../../errors";
import { runPersonRef } from "../../local-owner/setup-only";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import type { DeclaredNames } from "../../utils/migration-discovery";

import {
  appFilesInStep,
  appliedPluginModules,
  discoverMigrations,
  loadTargetSnapshot,
} from "./files-and-history";
import type { ParsedMigration } from "./options";
import { appStepAfter } from "./streams";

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
export async function listMigrationFiles(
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
export async function withApplied(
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

/** Load a migration's paired target snapshot, or null if absent. */
/**
 * Refuse, in a dry run as the run would, a pending app file that adds what the
 * server cannot hold: each file judged on what its snapshot adds over the one
 * before it — an applied file's, or a pending file's ahead of it — and on its
 * statements (`server-constructs.ts`).
 */
export async function refusePendingFilesTheServerCannotHold(args: {
  files: readonly { file: ParsedMigration; done: boolean }[];
  pending: ReadonlySet<ParsedMigration>;
  sidesOf: SidesOf;
  dialect: SupportedDialect;
  server: ServerConstructCapabilities;
}): Promise<void> {
  for (const { file } of args.files) {
    if (!args.pending.has(file)) continue;
    const { before, target } = await args.sidesOf(file.name);
    refuseUnitTheServerCannotHold({
      source: `${file.name}.sql`,
      dialect: args.dialect,
      server: args.server,
      statements: splitSqlStatements(file.upSql, args.dialect, file),
      added: target
        ? constructsAdded(
            (before?.snapshot ?? EMPTY_SNAPSHOT).tables,
            target.snapshot.tables,
            target.contributions ?? {}
          )
        : [],
    });
  }
}

/**
 * The schema each app file of a run finds and leaves (`sidesOfFiles`), for every check that
 * compares the two. `files` are every app file in run order, and `done` those the database has.
 */
export function fileSidesOf(
  files: readonly ParsedMigration[],
  done: (file: ParsedMigration) => boolean,
  metaDir: string
): Promise<SidesOf> {
  return sidesOfFiles({
    files,
    applied: new Set(files.filter(done).map(file => file.name)),
    metaDir,
    snapshotOf: name => loadTargetSnapshot(metaDir, name),
  });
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
export async function changeFilesFrom(
  files: readonly ParsedMigration[],
  at: number,
  sidesOf: SidesOf,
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
    const { target } = await sidesOf(files[end].name);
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
export async function retirementContextOf(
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
export async function refuseUnsettledRetirements(
  files: readonly ParsedMigration[],
  runs: ReadonlySet<ParsedMigration>,
  sidesOf: SidesOf,
  dialect: SupportedDialect
): Promise<void> {
  for (const file of files) {
    if (!runs.has(file)) continue;
    const { before, target } = await sidesOf(file.name);
    const judged = retirementsOfFile(file, before, target, dialect);
    const refusal = unsettledRetirement(`${file.name}.sql`, judged);
    if (refusal !== undefined) throw refusal;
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
