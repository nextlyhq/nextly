/**
 * Reading what a migrate runs on: the migration files, discovered and parsed, the target
 * snapshot, the app's and plugins' applied history, the run plan of files, and the tables and
 * metadata a step reads.
 */

import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { recordedAnswerLanguage } from "../../../domains/i18n/migration/answer-language";
import {
  isLocalizationIntentRefusal,
  parseLocalizationIntent,
} from "../../../domains/i18n/migration/migration-intent";
import {
  filesWithinStep,
  stepContinuedNotice,
} from "../../../domains/i18n/migration/step-windows";
import type { BusyTableRun } from "../../../domains/schema/busy-table/run-unit";
import { removedOnPurpose } from "../../../domains/schema/events/migration-state";
import {
  SchemaEventsRepository,
  type SchemaEventRow,
} from "../../../domains/schema/events/schema-events-repository";
import { checksumOf } from "../../../domains/schema/migrate/applied-checksums";
import {
  readOldBuilderLedger,
  type OldBuilderLedger,
} from "../../../domains/schema/migrate/old-builder-ledger";
import { appliedPluginShas } from "../../../domains/schema/migrate/plugin/run-plugin-migrations";
import { readUnchanged } from "../../../domains/schema/migrate/read-unchanged";
import type { reconcileMigrationMetadata } from "../../../domains/schema/migrate/reconcile-metadata";
import { marksNoTransaction } from "../../../domains/schema/migrate/split-sql";
import { parseSqlSections } from "../../../domains/schema/migrate/sql-sections";
import { parseEntityHeaders } from "../../../domains/schema/migrate-create/format-file";
import {
  isOlderFormatSnapshot,
  parseSnapshotFile,
  type SnapshotFile,
} from "../../../domains/schema/migrate-create/snapshot-io";
import type { withMigrateLock } from "../../../domains/schema/pipeline/locks";
import { NextlyError } from "../../../errors";
import type { CommandContext } from "../../context";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import {
  migrationFilesInRunOrder,
  type DeclaredNames,
} from "../../utils/migration-discovery";

import type { AppHistoryArgs } from "./app-history";
import type { MigrateCoreDeps } from "./core-contract";
import type { MigrationSource, ParsedMigration } from "./options";

/** A run's busy-table bounds, naming `applied` as the files before each one; none without bounds. */
export function withAppliedBefore(
  busyTable: Omit<BusyTableRun, "appliedBefore"> | undefined,
  applied: readonly string[]
): BusyTableRun | undefined {
  return busyTable === undefined
    ? undefined
    : { ...busyTable, appliedBefore: () => [...applied] };
}

/**
 * The applied plugin modules the ledger records, by ledger key — none when
 * the ledger has not been created yet, which the core reconcile does on a
 * fresh database: such a database has no applied module to check.
 */
export async function appliedPluginModules(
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
 * Phase 3's arguments: the registry rows the applied migrations record, and what deleted entities
 * left, for `deps`' run, with the translations tables its judgement covered (`judgedLeftovers`).
 */
export function metadataArgsOf(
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
export function lockOptionsOf(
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
 * The app files a run applies within `step` (`appStepAfter`), in order: none when the plugins'
 * modules took the whole step. One window for every judgement of the run's app files.
 */
export function appFilesInStep(
  listed: readonly { file: ParsedMigration; applied: boolean }[],
  step: number | undefined
): ParsedMigration[] {
  if (step === 0) return [];
  const plan = fileRunPlan(listed, step);
  return listed.flatMap(({ file }) => (plan.runs.has(file) ? [file] : []));
}

/**
 * The app's migration files as the run reads them, and every attempt and
 * outcome row of the ledger, for the history checks made before a run's
 * first write. Undefined where the database has no ledger yet: nothing ran,
 * so there is nothing to check.
 */
export async function readAppHistory(args: AppHistoryArgs): Promise<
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
 * What a run with `step` does with `listed`: the files the ledger records applied (`done`), the
 * files it applies (`runs`, as `filesWithinStep` reads them, so the dry run lists the same), and
 * the file it goes on to past its step inside a move (`continuesAt`), with what it says there. A
 * step of zero or less reads as no limit here, as it always has; to `filesWithinStep` it would
 * mean no file at all.
 */
export function fileRunPlan(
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

export async function safeListTables(
  adapter: CLIDatabaseAdapter
): Promise<string[]> {
  try {
    return await (
      adapter as unknown as { listTables: () => Promise<string[]> }
    ).listTables();
  } catch {
    return [];
  }
}

export async function loadTargetSnapshot(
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

export async function discoverMigrations(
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
