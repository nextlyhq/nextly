/**
 * Bringing Nextly's own tables up to date on a development database: the step a development start
 * and `nextly db:sync` share.
 *
 * `nextly migrate` refuses a project without migration files, so these two bring its tables what a
 * new version adds: through the reconcile that command runs, `reconcileCore`, with the development
 * setting, which drops no column or table.
 *
 * @module domains/schema/migrate/core-in-development
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { describeError } from "../../../errors/describe-error";
import { NextlyError } from "../../../errors/nextly-error";
import {
  coreElementNames,
  findCoreSchemaDrift,
  findMissingCoreTables,
  formatCoreChangeNotRecorded,
  formatCoreRowsLeft,
  formatCoreTablesLeftAlone,
  NOTHING_MISSING,
  type CoreLeftAlone,
  type MissingCore,
} from "../../../init/core-schema-drift";
import { getCoreSchema, getCoreTableNames } from "../../../schemas/core-schema";
import { SystemTableService } from "../../../services/system/system-table-service";
import {
  forgetFieldGroupStorageNames,
  isFieldGroupRegistry,
  resolveRegistryNameFromCatalog,
} from "../../field-groups/storage/resolve-storage-names";
import { busyTableBounds, type BusyTableBounds } from "../busy-table/bounds";
import { ensureSchemaEventsTable } from "../events/schema-events-ddl";
import {
  getActiveConfiguredPlugins,
  getActiveExtensionSchema,
} from "../extension/active-schema";
import type { EntityContributionSource } from "../extension/entity-contributions";
import { readKeptPluginElements } from "../ownership/recorded-plugins";
import {
  introspectLiveColumns,
  introspectLiveSnapshot,
  introspectSqliteRebuildLosses,
} from "../pipeline/diff/introspect-live";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";
import { freshPushSchema } from "../pipeline/fresh-push";

import {
  answeredWithin,
  inBoundedTransaction,
  readWithin,
} from "./bounded-database-work";
import { CHANGED_DELETE_RULES, deleteRulesBehind } from "./core-delete-rules";
import { missingKeys } from "./core-missing-keys";
import {
  columnChangesBetween,
  declaredCoreUniques,
  reconcileCore,
  riskyChangesBetween,
} from "./core-reconcile";
import {
  CORE_PUSH_STEP,
  runCoreStatementsInTries,
} from "./core-statements-in-tries";

/** What bringing the tables up to date did. */
export interface CoreUpdate {
  /** What was missing and is there now; nothing where anything is left. */
  added: MissingCore;
  /** What is still missing or unchanged afterwards, read from the database again. */
  missing: MissingCore;
  /** Why it stopped, where it did; `missing` may be empty even so. */
  failure?: unknown;
  /** Why nothing was changed, where the database's stamp kept it as it was. */
  leftAlone?: CoreLeftAlone;
}

interface UpdateArgs {
  adapter: DrizzleAdapter;
  logger: { debug(message: string): void; warn(message: string): void };
  /** The compiled extension schema, where the caller holds it; otherwise the one published. */
  contributions?: EntityContributionSource;
  bounds: BusyTableBounds;
  /** Whether a person said to change a database whatever its stamp says. */
  changeStamped?: boolean;
}

/**
 * How long a development start waits for a busy table: 20 seconds in all unless the environment
 * says otherwise, so that it gives up before another start does waiting for the schema lock.
 */
export function startBusyTableBounds(
  env: Readonly<Record<string, string | undefined>> = process.env
): BusyTableBounds {
  const total = Math.max(20, Number(env.NEXTLY_LOCK_TIMEOUT) || 0);
  return busyTableBounds({
    env: { NEXTLY_LOCK_TIMEOUT_TOTAL: String(total), ...env },
  });
}

/**
 * `reconcileCore` bounded in every wait: its push waits for a table another session holds in tries,
 * as a migration waits, and its filling in of rows, and its record in the ledger, wait one such
 * try for what is held. It passes
 * over the site's own tables without a word, and fails with the push's own error, whose cause names
 * what the database refused.
 */
export function boundedReconcileCore(
  adapter: DrizzleAdapter,
  bounds: BusyTableBounds,
  notify: (line: string) => void,
  /** What keeps the rows as they are (`keptByItsStamp`); absent, they are filled in. */
  because?: string
): typeof reconcileCore {
  return async deps => {
    let refused: unknown;
    // The steps that stand, so that a push stopped on a busy table names them.
    const done: string[] = [];
    const applyCore: typeof deps.applyCore = async (...push) => {
      try {
        return await freshPushSchema(...push, {
          refuseUnplannable: true,
          ignoreSiteTables: true,
          inPlanRead: read =>
            readWithin(adapter, bounds.totalMs, "what its tables hold", read),
          runStatements: (statements, passOver) =>
            runCoreStatementsInTries(
              adapter,
              statements,
              { bounds, notify, passOver, resume },
              { name: CORE_PUSH_STEP, after: [...done] }
            ),
        });
      } catch (error) {
        refused = error;
        throw error;
      }
    };
    try {
      return await reconcileCore({
        ...deps,
        applyCore,
        runAsUnit: async (statements, step) => {
          await runCoreStatementsInTries(
            adapter,
            statements,
            { bounds, notify, resume },
            step
          );
          done.push(step.name);
        },
        ...(because === undefined
          ? {}
          : {
              leaveRows: found => sayRowsLeft(adapter, because, found, notify),
            }),
        inCatalogRead: read =>
          readWithin(adapter, bounds.totalMs, "what its tables hold", read),
        inDataTransaction: work =>
          inBoundedTransaction(adapter, bounds.tryMs, work),
        ledger: {
          write: record => inBoundedTransaction(adapter, bounds.tryMs, record),
          notRecorded: error =>
            notify(
              formatCoreChangeNotRecorded(
                describeError(error, { context: false })
              )
            ),
        },
      });
    } catch (error) {
      // Its other refusals are in its own words.
      throw NextlyError.isCode(error, "NEXTLY_MIGRATION_APPLY_FAILED")
        ? (refused ?? error)
        : error;
    }
  };
}

/** What to do where the push stopped between two statements, which MySQL keeps. */
const resume =
  "Restart the dev server or run `nextly db:sync` again once the holder ends or the holding session is ended: it finishes what is left.";

/**
 * Compare the core tables with what this version declares: each table and column by name, each
 * column's type and whether it is required, and the keys whose delete rule changed, by their rule
 * and by whether they are there. Two short catalog reads, so every development start can.
 */
export async function readMissingCore(
  adapter: DrizzleAdapter,
  /** How long the reading may take, in milliseconds; without one, as long as it takes. */
  deadlineMs?: number
): Promise<MissingCore> {
  let withKeys: NextlySchemaSnapshot = { tables: [] };
  const { live, desired } = await readCore(
    adapter,
    async (db, dialect, tableNames) => {
      // The columns alone say nothing of a key; read whole for these tables only.
      withKeys = await introspectLiveSnapshot(
        db,
        dialect,
        CHANGED_DELETE_RULES.map(({ table }) => table)
      );
      return introspectLiveColumns(db, dialect, tableNames);
    },
    deadlineMs
  );
  return {
    tables: findMissingCoreTables(live, desired),
    columns: findCoreSchemaDrift(live, desired),
    changes: columnChangesBetween(live, desired),
    rules: deleteRulesBehind(withKeys, desired, adapter.dialect),
    keys: missingKeys(withKeys, adapter.dialect).map(
      ({ table, column }) => `${table}.${column} (its foreign key to users)`
    ),
  };
}

/** The core tables as the database holds them, read by `read`, and as this version declares them. */
async function readCore(
  adapter: DrizzleAdapter,
  read: typeof introspectLiveColumns,
  deadlineMs?: number
): Promise<{
  live: NextlySchemaSnapshot;
  desired: NextlySchemaSnapshot;
  fieldGroupRegistryTable: string;
}> {
  const what = "what its tables hold";
  const naming = resolveRegistryNameFromCatalog(adapter);
  const options = {
    fieldGroupRegistryTable: await (deadlineMs === undefined
      ? naming
      : answeredWithin(deadlineMs, what, naming)),
  };
  const live = (db: unknown) =>
    read(db, adapter.dialect, getCoreTableNames(options));
  return {
    ...options,
    desired: getCoreSchema(adapter.dialect, options),
    live: await (deadlineMs === undefined
      ? live(adapter.getDrizzle())
      : readWithin(adapter, deadlineMs, what, live)),
  };
}

/**
 * Why a site running an earlier version may be on this database: its stamp says staging or
 * production, or may say it. `undefined` where its stamp says local, or it has none. Fails where
 * the database does not answer in time: a stamp that was not read is never taken for none.
 */
async function keptByItsStamp(
  adapter: DrizzleAdapter,
  deadlineMs: number
): Promise<string | undefined> {
  const { readThisDatabaseEnvironment } = await import(
    "../../environments/this-database"
  );
  const quiet = () => undefined;
  const { environment, held, stampUnreadable } =
    await readThisDatabaseEnvironment(
      adapter,
      { debug: quiet, info: quiet, warn: quiet, error: quiet },
      read =>
        readWithin(
          adapter,
          deadlineMs,
          "which environment it is stamped with",
          read
        )
    );
  if (environment === "production" || environment === "staging") {
    return `this database is stamped ${environment}`;
  }
  if (stampUnreadable) {
    return "this database's stamp could not be read, so it may be a live site's";
  }
  return held === true
    ? "NEXTLY_ENV and this database's stamp don't agree, or NEXTLY_ENV isn't an environment"
    : undefined;
}

/**
 * The live tables with everything unique on them. The snapshot leaves out the indexes SQLite makes
 * itself for a UNIQUE in a table's own statement; a column those cover is unique already.
 */
async function introspectWithEveryUnique(
  ...[db, dialect, tableNames]: Parameters<typeof introspectLiveSnapshot>
): Promise<NextlySchemaSnapshot> {
  const live = await introspectLiveSnapshot(db, dialect, tableNames);
  if (dialect !== "sqlite") return live;
  const held = await introspectSqliteRebuildLosses(
    db,
    live.tables.map(table => table.name)
  );
  return {
    ...live,
    tables: live.tables.map(table => ({
      ...table,
      indexes: [
        ...(table.indexes ?? []),
        ...(held.get(table.name.toLowerCase())?.unique ?? []).map(columns => ({
          name: `unique (${columns.join(", ")})`,
          columns,
          unique: true,
        })),
      ],
    })),
  };
}

/**
 * What keeps the core tables of such a database as they are: a change that could break a site
 * still running an earlier version on it (`riskyChangesBetween`), or hold it up, as changing a
 * delete rule does its media (`deleteRulesBehind`). Then nothing is changed, the
 * harmless part included, so the tables are never left between two versions. Nothing where every
 * change only adds: a hosted development database is stamped production too, and is brought up to
 * date, its rows left as that earlier version reads them (`sayRowsLeft`).
 */
export async function coreLeftAlone(
  adapter: DrizzleAdapter,
  because: string,
  deadlineMs?: number
): Promise<CoreLeftAlone | undefined> {
  const { live, desired, fieldGroupRegistryTable } = await readCore(
    adapter,
    introspectWithEveryUnique,
    deadlineMs
  );
  const changes = [
    ...riskyChangesBetween(
      live,
      desired,
      declaredCoreUniques(adapter.dialect, { fieldGroupRegistryTable })
    ),
    // Changing a key holds up a live site's reads and writes of media, unlike a column added.
    ...deleteRulesBehind(live, desired, adapter.dialect),
  ];
  return changes.length > 0 ? { because, changes } : undefined;
}

/** The databases this process has said it left rows on, so a start says it once. */
const rowsSaid = new WeakSet<DrizzleAdapter>();

/** Say once what rows were left as they are, and why, naming none of them. */
function sayRowsLeft(
  adapter: DrizzleAdapter,
  because: string,
  found: readonly string[],
  warn: (line: string) => void
): void {
  if (found.length === 0 || rowsSaid.has(adapter)) return;
  rowsSaid.add(adapter);
  warn(formatCoreRowsLeft(because, found));
}

/**
 * The core reconcile of a development start's own migrate step (`boundedReconcileCore`), which
 * runs after `updateCoreTables` and asks the same rule: passed over where the tables are left as
 * they are (`coreLeftAlone`), and leaving the rows where the stamp keeps them. `warn` is told what
 * that step had no word for, a unique index being the one change it does not compare.
 */
export function startReconcileCore(
  adapter: DrizzleAdapter,
  bounds: BusyTableBounds,
  warn: (line: string) => void
): typeof reconcileCore {
  return async deps => {
    const because = await keptByItsStamp(adapter, bounds.totalMs);
    const reconcile = boundedReconcileCore(adapter, bounds, warn, because);
    const left =
      because === undefined
        ? undefined
        : await coreLeftAlone(adapter, because, bounds.totalMs);
    if (left === undefined) return reconcile(deps);
    const missing = await readMissingCore(adapter, bounds.totalMs);
    if (coreElementNames(missing).length === 0) {
      warn(formatCoreTablesLeftAlone(left, missing));
    }
    // The migrations after it are recorded there.
    await deps.ensureLedger?.();
    return { changed: false };
  };
}

/**
 * Bring the core tables up to date, and answer what that added and what is left. Run holding the
 * schema lock. A failure is answered rather than thrown, since a start goes on serving and a sync
 * says what is left.
 */
export async function updateCoreTables(args: UpdateArgs): Promise<CoreUpdate> {
  const { adapter } = args;
  const { totalMs } = args.bounds;
  const earlier = await readMissingCore(adapter, totalMs);
  const because =
    args.changeStamped === true
      ? undefined
      : await keptByItsStamp(adapter, totalMs);
  const leftAlone =
    because === undefined
      ? undefined
      : await coreLeftAlone(adapter, because, totalMs);
  if (leftAlone !== undefined) {
    return {
      added: NOTHING_MISSING,
      missing: earlier,
      leftAlone,
    };
  }
  const changing = [...earlier.changes, ...earlier.rules, ...earlier.keys];
  if (changing.length > 0) {
    args.logger.warn(
      `Changing Nextly's own tables: ${changing.join("; ")}. Your site's content tables are not touched by this step.`
    );
  }
  let failure: unknown;
  try {
    if (earlier.tables.some(isFieldGroupRegistry)) await putRegistryBack(args);
    await reconcile(args, because);
  } catch (error) {
    failure = error;
  }
  const missing = await readMissingCore(adapter, totalMs);
  if (coreElementNames(missing).length > 0) {
    return {
      added: NOTHING_MISSING,
      missing,
      failure,
    };
  }
  // A registry is made under the name its site is on, not always the one asked for.
  const registry = await resolveRegistryNameFromCatalog(adapter);
  const tables = earlier.tables.map(t =>
    isFieldGroupRegistry(t) ? registry : t
  );
  const { columns } = earlier;
  return { added: { ...NOTHING_MISSING, tables, columns }, missing, failure };
}

/**
 * `reconcileCore` with the development setting, keeping what hooks and plugins added to the core
 * tables, a plugin the configuration no longer lists included.
 */
async function reconcile(
  args: UpdateArgs,
  because: string | undefined
): Promise<void> {
  const { adapter, bounds } = args;
  const db = adapter.getDrizzle();
  const { dialect } = adapter;
  // What it keeps of another version, and the rows it fills in, are detail here.
  const debug = (message: string) => args.logger.debug(message);
  const warn = (message: string) => args.logger.warn(message);
  const configured = getActiveConfiguredPlugins();
  await boundedReconcileCore(
    adapter,
    bounds,
    warn,
    because
  )({
    db,
    dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
    contributions:
      args.contributions ?? getActiveExtensionSchema(dialect) ?? undefined,
    keptElements:
      configured === undefined
        ? []
        : await readWithin(
            adapter,
            bounds.totalMs,
            "which plugin added what to them",
            within => readKeptPluginElements(within, dialect, configured)
          ),
    // Its rows changed, or a key it could not put back, is said all the same.
    logger: { info: debug, warn: debug, say: warn },
    allowDestructive: true,
    ensureLedger: () => ensureSchemaEventsTable(adapter),
  });
}

/**
 * Create the field-group registry a database lacks, under the names its field groups are on, which
 * the reconcile cannot tell from a catalog holding neither: a legacy registry made beside storage
 * on the current names would be the one every reader takes.
 */
async function putRegistryBack({ adapter, logger }: UpdateArgs): Promise<void> {
  const debug = (message: string) => logger.debug(message);
  const made = await new SystemTableService(adapter, {
    debug,
    info: debug,
    warn: debug,
    error: debug,
  }).ensureSystemTables();
  // It remembers the name it resolved for the connection's life, from before the table was there.
  forgetFieldGroupStorageNames(adapter);
  if (made.success) return;
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_APPLY_FAILED",
    publicMessage: `The field-group registry could not be created: ${made.error ?? "no reason was given"}`,
  });
}
