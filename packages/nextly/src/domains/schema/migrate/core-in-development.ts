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
  notify: (line: string) => void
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
  adapter: DrizzleAdapter
): Promise<MissingCore> {
  const { live, desired } = await readCore(adapter, introspectLiveColumns);
  return {
    tables: findMissingCoreTables(live, desired),
    columns: findCoreSchemaDrift(live, desired),
    changes: columnChangesBetween(live, desired),
  };
}

/** The core tables as the database holds them, read by `read`, and as this version declares them. */
async function readCore(
  adapter: DrizzleAdapter,
  read: typeof introspectLiveColumns
): Promise<{ live: NextlySchemaSnapshot; desired: NextlySchemaSnapshot }> {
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
}

/**
 * What keeps the core tables of this database as they are: a stamp that says staging or
 * production, or may say it, together with a change that could break a site still running an
 * earlier version on it (`riskyChangesBetween`). Then nothing is changed, the harmless part
 * included, so the tables are never left between two versions. Nothing where every change only
 * adds: a hosted development database is stamped production too, and is brought up to date.
 */
export async function coreLeftAlone(
  adapter: DrizzleAdapter
): Promise<CoreLeftAlone | undefined> {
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
  const because =
    environment === "production" || environment === "staging"
      ? `this database is stamped ${environment}`
      : stampUnreadable
        ? "this database's stamp could not be read, so it may be a live site's"
        : held === true
          ? "NEXTLY_ENV and this database's stamp don't agree, or NEXTLY_ENV isn't an environment"
          : undefined;
  if (because === undefined) return undefined;
  const { live, desired } = await readCore(adapter, introspectLiveSnapshot);
  const changes = riskyChangesBetween(live, desired);
  return changes.length > 0 ? { because, changes } : undefined;
}

/**
 * `reconcile`, passed over on a database whose core tables are left as they are (`coreLeftAlone`):
 * the start's own migrate step, which reconciles them once more. `warn` is told where the step
 * before it had nothing to say, a unique index being the one change it does not compare.
 */
export function unlessCoreLeftAlone(
  adapter: DrizzleAdapter,
  reconcile: typeof reconcileCore,
  warn: (line: string) => void
): typeof reconcileCore {
  return async deps => {
    const left = await coreLeftAlone(adapter);
    if (left === undefined) return reconcile(deps);
    const missing = await readMissingCore(adapter);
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
  const before = await readMissingCore(adapter);
  const leftAlone =
    args.changeStamped === true ? undefined : await coreLeftAlone(adapter);
  if (leftAlone !== undefined) {
    return {
      added: { tables: [], columns: [], changes: [] },
      missing: before,
      leftAlone,
    };
  }
  if (before.changes.length > 0) {
    args.logger.warn(
      `Changing Nextly's own tables: ${before.changes.join("; ")}. Your site's content tables are not touched by this step.`
    );
  }
  let failure: unknown;
  try {
    if (before.tables.some(isFieldGroupRegistry)) await putRegistryBack(args);
    await reconcile(args);
  } catch (error) {
    failure = error;
  }
  const missing = await readMissingCore(adapter);
  if (coreElementNames(missing).length > 0) {
    return {
      added: { tables: [], columns: [], changes: [] },
      missing,
      failure,
    };
  }
  // A registry is made under the name its site is on, not always the one asked for.
  const registry = await resolveRegistryNameFromCatalog(adapter);
  const tables = before.tables.map(t =>
    isFieldGroupRegistry(t) ? registry : t
  );
  return { added: { ...before, tables, changes: [] }, missing, failure };
}

/**
 * `reconcileCore` with the development setting, keeping what hooks and plugins added to the core
 * tables, a plugin the configuration no longer lists included.
 */
async function reconcile(args: UpdateArgs): Promise<void> {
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
    warn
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
