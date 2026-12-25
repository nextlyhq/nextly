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

import { describeError } from "../../../errors/describe-error";
import { NextlyError } from "../../../errors/nextly-error";
import {
  coreElementNames,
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
import { ensureSchemaEventsTable } from "../events/schema-events-ddl";
import {
  getActiveConfiguredPlugins,
  getActiveExtensionSchema,
} from "../extension/active-schema";
import type { EntityContributionSource } from "../extension/entity-contributions";
import { readKeptPluginElements } from "../ownership/recorded-plugins";
import { introspectLiveColumns } from "../pipeline/diff/introspect-live";

import {
  columnChangesBetween,
  pushCore,
  reconcileCore,
} from "./core-reconcile";

/** What bringing the tables up to date did. */
export interface CoreUpdate {
  added: MissingCore;
  /** What is still missing afterwards, read from the database again. */
  missing: MissingCore;
  /** Why it stopped, where it did; `missing` may be empty even so. */
  failure?: unknown;
}

interface UpdateLogger {
  debug(message: string): void;
  warn(message: string): void;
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
 * Bring the core tables up to date, and answer what that added and what is still missing. Run
 * holding the schema lock. A failure is answered rather than thrown, since a start goes on serving
 * and a sync says what is missing.
 *
 * `contributions` is the compiled extension schema, where the caller holds it; otherwise the one
 * published. With the plugins the configuration lists, published beside it, it tells what hooks and
 * plugins added to the core tables, which is kept.
 */
export async function updateCoreTables(args: {
  adapter: DrizzleAdapter;
  logger: UpdateLogger;
  contributions?: EntityContributionSource;
}): Promise<CoreUpdate> {
  const { adapter, logger } = args;
  const before = await readMissingCore(adapter);
  let failure: unknown;
  try {
    await reconcile(args, before);
  } catch (error) {
    failure = error;
  }
  const missing = await readMissingCore(adapter);
  if (failure !== undefined) {
    logger.debug(`Core tables' update stopped: ${describeError(failure)}`);
  }
  const added = withoutThose(before, missing);
  // A registry that was missing is made under the name its site is on, which is not always the
  // one the comparison asked for.
  if (added.tables.some(isFieldGroupRegistry)) {
    const made = await resolveRegistryNameFromCatalog(adapter);
    added.tables = added.tables.map(table =>
      isFieldGroupRegistry(table) ? made : table
    );
  }
  return { added, missing, failure };
}

async function reconcile(
  args: Parameters<typeof updateCoreTables>[0],
  before: MissingCore
): Promise<void> {
  const { adapter, logger } = args;
  const db = adapter.getDrizzle();
  const { dialect } = adapter;
  if (before.tables.some(isFieldGroupRegistry)) await putRegistryBack(args);
  const configured = getActiveConfiguredPlugins();
  const fieldGroupRegistryTable = await resolveRegistryNameFromCatalog(adapter);
  const keptElements =
    configured === undefined
      ? []
      : await readKeptPluginElements(db, dialect, configured);
  // The push's own error, whose cause names what the database refused: the reconcile reports the
  // statement that failed.
  let refused: unknown;
  try {
    await reconcileCore({
      db,
      dialect,
      fieldGroupRegistryTable,
      contributions:
        args.contributions ?? getActiveExtensionSchema(dialect) ?? undefined,
      keptElements,
      logger: {
        info: message => logger.debug(message),
        // What it keeps of an earlier or a newer version is said when it changes something, not
        // at every sync of a database it leaves as it is.
        warn: message =>
          coreIsComplete(before) ? logger.debug(message) : logger.warn(message),
      },
      allowDestructive: true,
      ensureLedger: () => ensureSchemaEventsTable(adapter),
      applyCore: async (...push) => {
        try {
          return await pushCore(...push, { ignoreSiteTables: true });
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
async function putRegistryBack(
  args: Pick<Parameters<typeof updateCoreTables>[0], "adapter" | "logger">
): Promise<void> {
  const debug = (message: string) => args.logger.debug(message);
  const made = await new SystemTableService(args.adapter, {
    debug,
    info: debug,
    warn: debug,
    error: debug,
  }).ensureSystemTables();
  // It remembers the name it resolved for the connection's life, from before the table was there.
  forgetFieldGroupStorageNames(args.adapter);
  if (made.success) return;
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_APPLY_FAILED",
    publicMessage: `The field-group registry could not be created: ${made.error ?? "no reason was given"}`,
  });
}

/** `all` without what `rest` still names. */
function withoutThose(all: MissingCore, rest: MissingCore): MissingCore {
  const still = new Set(coreElementNames(rest));
  return {
    tables: all.tables.filter(table => !still.has(table)),
    columns: all.columns.flatMap(({ table, missingColumns }) => {
      const gone = missingColumns.filter(
        column => !still.has(`${table}.${column}`)
      );
      return gone.length === 0 ? [] : [{ table, missingColumns: gone }];
    }),
    changes: [],
  };
}
