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

import { NextlyError } from "../../../errors/nextly-error";
import {
  coreElementNames,
  findCoreSchemaDrift,
  findMissingCoreTables,
  formatCoreRowsLeft,
  formatCoreTablesLeftAlone,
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
import { runUnitInTries } from "../busy-table/run-unit";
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
} from "../pipeline/diff/introspect-live";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";
import { freshPushSchema } from "../pipeline/fresh-push";

import {
  columnChangesBetween,
  reconcileCore,
  riskyChangesBetween,
} from "./core-reconcile";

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
 * as a migration waits, and its filling in of rows waits one such try for each row held. It passes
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
    const applyCore: typeof deps.applyCore = async (...push) => {
      try {
        return await freshPushSchema(...push, {
          refuseUnplannable: true,
          ignoreSiteTables: true,
          runStatements: (statements, passOver) =>
            runUnitInTries(
              adapter,
              statements,
              { source: "Nextly's own tables", transaction: true },
              () => Promise.resolve(),
              { bounds, notify, appliedBefore: () => [], passOver, resume }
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
        ...(because === undefined
          ? {}
          : {
              leaveRows: found => sayRowsLeft(adapter, because, found, notify),
            }),
        // SQLite's connection bounds each wait itself.
        ...(adapter.dialect === "sqlite"
          ? {}
          : {
              inDataTransaction: work =>
                adapter.withTransactionBounds(
                  { lockWaitMs: bounds.tryMs },
                  () => adapter.transaction(tx => work(tx.getDrizzle()))
                ),
            }),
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
 * Compare the core tables with what this version declares: each table and column by name, and each
 * column's type and whether it is required. One catalog read, so every development start can.
 */
export async function readMissingCore(
  adapter: DrizzleAdapter,
  /** How long the reading may take, in milliseconds; without one, as long as it takes. */
  deadlineMs?: number
): Promise<MissingCore> {
  const { live, desired } = await readCore(
    adapter,
    introspectLiveColumns,
    deadlineMs
  );
  return {
    tables: findMissingCoreTables(live, desired),
    columns: findCoreSchemaDrift(live, desired),
    changes: columnChangesBetween(live, desired),
  };
}

/** The core tables as the database holds them, read by `read`, and as this version declares them. */
async function readCore(
  adapter: DrizzleAdapter,
  read: typeof introspectLiveColumns,
  deadlineMs?: number
): Promise<{ live: NextlySchemaSnapshot; desired: NextlySchemaSnapshot }> {
  const reading = (async () => {
    const options = {
      fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
    };
    return {
      desired: getCoreSchema(adapter.dialect, options),
      live: await read(
        adapter.getDrizzle(),
        adapter.dialect,
        getCoreTableNames(options)
      ),
    };
  })();
  return deadlineMs === undefined ? reading : before(deadlineMs, reading);
}

/**
 * `reading`'s answer, or a failure once `ms` have passed: a catalog another session keeps locked
 * is not waited for without end. It only reads, so one that answers late changes nothing.
 */
async function before<T>(ms: number, reading: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new NextlyError({
            code: "NEXTLY_TABLE_BUSY",
            publicMessage: `The database did not say what its tables hold within ${Math.round(ms / 1000)} seconds. Another session may hold one of them.`,
          })
        ),
      ms
    );
  });
  try {
    return await Promise.race([reading, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why a site running an earlier version may be on this database: its stamp says staging or
 * production, or may say it. `undefined` where its stamp says local, or it has none.
 */
async function keptByItsStamp(
  adapter: DrizzleAdapter
): Promise<string | undefined> {
  const { readThisDatabaseEnvironment } = await import(
    "../../environments/this-database"
  );
  const quiet = () => undefined;
  const { environment, held, stampUnreadable } =
    await readThisDatabaseEnvironment(adapter, {
      debug: quiet,
      info: quiet,
      warn: quiet,
      error: quiet,
    });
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
 * What keeps the core tables of such a database as they are: a change that could break a site
 * still running an earlier version on it (`riskyChangesBetween`). Then nothing is changed, the
 * harmless part included, so the tables are never left between two versions. Nothing where every
 * change only adds: a hosted development database is stamped production too, and is brought up to
 * date, its rows left as that earlier version reads them (`sayRowsLeft`).
 */
export async function coreLeftAlone(
  adapter: DrizzleAdapter,
  because: string,
  deadlineMs?: number
): Promise<CoreLeftAlone | undefined> {
  const { live, desired } = await readCore(
    adapter,
    introspectLiveSnapshot,
    deadlineMs
  );
  const changes = riskyChangesBetween(live, desired);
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
    const because = await keptByItsStamp(adapter);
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
    args.changeStamped === true ? undefined : await keptByItsStamp(adapter);
  const leftAlone =
    because === undefined
      ? undefined
      : await coreLeftAlone(adapter, because, totalMs);
  if (leftAlone !== undefined) {
    return {
      added: { tables: [], columns: [], changes: [] },
      missing: earlier,
      leftAlone,
    };
  }
  if (earlier.changes.length > 0) {
    args.logger.warn(
      `Changing Nextly's own tables: ${earlier.changes.join("; ")}. Your site's content tables are not touched by this step.`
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
      added: { tables: [], columns: [], changes: [] },
      missing,
      failure,
    };
  }
  // A registry is made under the name its site is on, not always the one asked for.
  const registry = await resolveRegistryNameFromCatalog(adapter);
  const tables = earlier.tables.map(t =>
    isFieldGroupRegistry(t) ? registry : t
  );
  return { added: { ...earlier, tables, changes: [] }, missing, failure };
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
        : await readKeptPluginElements(db, dialect, configured),
    logger: { info: debug, warn: debug },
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
