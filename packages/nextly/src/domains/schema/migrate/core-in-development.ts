/**
 * Bringing Nextly's own tables up to date on a development database: the step a development start
 * and `nextly db:sync` share.
 *
 * A production database gets the columns and tables a new version adds from `nextly migrate`, and
 * so does a development one whose project has migration files. A project without any has no run of
 * its own to bring them, so these two do: through `reconcileCore`, the reconcile `nextly migrate`
 * runs, with the development setting, which adds what is missing and drops no column or table.
 *
 * @module domains/schema/migrate/core-in-development
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { NextlyError } from "../../../errors/nextly-error";
import {
  coreIsComplete,
  findCoreSchemaDrift,
  findMissingCoreTables,
  type MissingCore,
} from "../../../init/core-schema-drift";
import { getCoreSchema, getCoreTableNames } from "../../../schemas/core-schema";
import { SystemTableService } from "../../../services/system/system-table-service";
import {
  forgetFieldGroupStorageNames,
  isFieldGroupRegistry,
  resolveRegistryNameFromCatalog,
} from "../../field-groups/storage/resolve-storage-names";
import { busyTableBounds } from "../busy-table/bounds";
import { runUnitInTries } from "../busy-table/run-unit";
import { ensureSchemaEventsTable } from "../events/schema-events-ddl";
import {
  getActiveConfiguredPlugins,
  getActiveExtensionSchema,
} from "../extension/active-schema";
import type { EntityContributionSource } from "../extension/entity-contributions";
import { readKeptPluginElements } from "../ownership/recorded-plugins";
import { introspectLiveColumns } from "../pipeline/diff/introspect-live";
import { freshPushSchema } from "../pipeline/fresh-push";

import { columnChangesBetween, reconcileCore } from "./core-reconcile";

/** What bringing the tables up to date did. */
export interface CoreUpdate {
  /** What was missing and is there now; nothing where anything is left. */
  added: MissingCore;
  /** What is still missing or unchanged afterwards, read from the database again. */
  missing: MissingCore;
  /** Why it stopped, where it did; `missing` may be empty even so. */
  failure?: unknown;
}

interface UpdateArgs {
  adapter: DrizzleAdapter;
  logger: { debug(message: string): void; warn(message: string): void };
  /** The compiled extension schema, where the caller holds it; otherwise the one published. */
  contributions?: EntityContributionSource;
}

/**
 * Compare the core tables with what this version declares: each table and column by name, and each
 * column's type and whether it is required, as the reconcile judges them. One catalog read of
 * columns: cheap enough for every development start.
 */
export async function readMissingCore(
  adapter: DrizzleAdapter
): Promise<MissingCore> {
  const options = {
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
  };
  const desired = getCoreSchema(adapter.dialect, options);
  const live = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    getCoreTableNames(options)
  );
  return {
    tables: findMissingCoreTables(live, desired),
    columns: findCoreSchemaDrift(live, desired),
    changes: await columnChangesBetween(
      { db: adapter.getDrizzle(), dialect: adapter.dialect },
      live,
      desired
    ),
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
  let failure: unknown;
  try {
    if (before.tables.some(isFieldGroupRegistry)) await putRegistryBack(args);
    await reconcile(args);
  } catch (error) {
    failure = error;
  }
  const missing = await readMissingCore(adapter);
  if (!coreIsComplete(missing)) {
    return { added: NOTHING, missing, failure };
  }
  // A registry is made under the name its site is on, not always the one asked for.
  const registry = await resolveRegistryNameFromCatalog(adapter);
  const tables = before.tables.map(t =>
    isFieldGroupRegistry(t) ? registry : t
  );
  return { added: { ...before, tables, changes: [] }, missing, failure };
}

const NOTHING: MissingCore = { tables: [], columns: [], changes: [] };

/**
 * `reconcileCore` with the development setting, keeping what hooks and plugins added to the core
 * tables, a plugin the configuration no longer lists included.
 */
async function reconcile(args: UpdateArgs): Promise<void> {
  const { adapter, logger } = args;
  const db = adapter.getDrizzle();
  const { dialect } = adapter;
  const debug = (message: string) => logger.debug(message);
  const warn = (message: string) => logger.warn(message);
  const configured = getActiveConfiguredPlugins();
  const bounds = busyTableBounds({ env: process.env });
  // The push's own error, whose cause names what the database refused: the reconcile reports the
  // statement that failed.
  let refused: unknown;
  try {
    await reconcileCore({
      db,
      dialect,
      fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
      contributions:
        args.contributions ?? getActiveExtensionSchema(dialect) ?? undefined,
      keptElements:
        configured === undefined
          ? []
          : await readKeptPluginElements(db, dialect, configured),
      // What it keeps of an earlier or a newer version, and the rows it fills in, are detail here;
      // a change to a column is not.
      logger: { info: debug, warn: debug },
      announce: warn,
      allowDestructive: true,
      ensureLedger: () => ensureSchemaEventsTable(adapter),
      applyCore: async (...push) => {
        try {
          return await freshPushSchema(...push, {
            refuseUnplannable: true,
            ignoreSiteTables: true,
            // A table another session holds is waited for in tries, as a migration waits.
            runStatements: (statements, passOver) =>
              runUnitInTries(
                adapter,
                statements,
                { source: "Nextly's own tables", transaction: true },
                () => Promise.resolve(),
                { bounds, notify: warn, appliedBefore: () => [], passOver }
              ),
          });
        } catch (error) {
          refused = error;
          throw error;
        }
      },
    });
  } catch (error) {
    // Its other refusals are in its own words.
    throw NextlyError.isCode(error, "NEXTLY_MIGRATION_APPLY_FAILED")
      ? (refused ?? error)
      : error;
  }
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
