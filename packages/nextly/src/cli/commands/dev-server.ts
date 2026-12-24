/**
 * Dev Command — Server / Schema Push Operations
 *
 * Database bootstrapping and schema push operations extracted from
 * `dev.ts`. This module owns the "server-side" work: ensuring core
 * tables exist, pushing dynamic schemas, and creating data tables for
 * singles/components.
 *
 * @module cli/commands/dev-server
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { FieldConfig } from "../../collections/fields/types/index";
import {
  getDialectTables,
  getDialectTablesForPush,
} from "../../database/index";
import { SchemaRegistry } from "../../database/schema-registry";
import {
  generateSqliteCoreTableStatements,
  sqliteCoreStatementsFor,
} from "../../database/sqlite-core-tables";
import { CollectionRegistryService } from "../../domains/collections/services/collection-registry-service";
import { clearRegistryRowCache } from "../../domains/dynamic-collections/services/collection-row-cache";
import {
  declaredSlugsOf,
  withoutRemovedFromCode,
} from "../../domains/dynamic-collections/services/removed-from-code";
import { withMigrationExcluded } from "../../domains/field-groups/migration/sync-guard";
import { recordNewSiteOrWarn } from "../../domains/field-groups/services/field-group-new-site";
import {
  type FieldGroupNaming,
  storageNamesFor,
} from "../../domains/field-groups/services/field-group-storage-names";
import { readStoredFieldGroupTables } from "../../domains/field-groups/services/field-group-stored-tables";
import { getFieldGroupRegistryAliases } from "../../domains/field-groups/storage/registry-schemas";
import {
  forgetFieldGroupStorageNames,
  resolveRegistryNameFromCatalog,
} from "../../domains/field-groups/storage/resolve-storage-names";
// F8 PR 1: per-call factory pattern (matches reload-config.ts) so the
// MySQL `databaseName` can be threaded through to drizzle-kit.pushSchema.
// The DI-bound `applyDesiredSchema` from pipeline/index.ts throws on
// MySQL because it has no caller-supplied URL. Once F8 PR 2/3 collapses
// the two paths, this can collapse back to a single import.
import {
  mainTableFields,
  storesPerLanguage,
} from "../../domains/i18n/per-language-storage";
import { busyTableBounds } from "../../domains/schema/busy-table/bounds";
import { runStatementsInTries } from "../../domains/schema/busy-table/run-on-session";
import { pluginCollectionSources } from "../../domains/schema/migrate/plugin/plugin-collection-sources";
import { createApplyDesiredSchema } from "../../domains/schema/pipeline/apply";
import { RealClassifier } from "../../domains/schema/pipeline/classifier/classifier";
import { extractDatabaseNameFromUrl } from "../../domains/schema/pipeline/database-url";
// F8 PR 2: ensureCoreTables now uses the freshPushSchema helper for
// the static-tables push. The legacy DrizzlePushService import is gone.
import { freshPushSchema } from "../../domains/schema/pipeline/fresh-push";
import { RealPreCleanupExecutor } from "../../domains/schema/pipeline/pre-cleanup/executor";
import { ClackTerminalPromptDispatcher } from "../../domains/schema/pipeline/prompt-dispatcher/clack-terminal";
import { PushSchemaPipeline } from "../../domains/schema/pipeline/pushschema-pipeline";
import { noopPreRenameExecutor } from "../../domains/schema/pipeline/pushschema-pipeline-stubs";
import {
  recordFieldsOnto,
  registryRows,
  type RegistryFieldsRow,
} from "../../domains/schema/pipeline/recorded-fields";
import {
  mergeRegisteredCollectionsSafely,
  mergeRegisteredSafely,
  withoutHandedToBuilder,
  type RegisteredCollectionRow,
} from "../../domains/schema/pipeline/registered-collections";
import { RegexRenameDetector } from "../../domains/schema/pipeline/rename-detector";
import type {
  DesiredCollection,
  DesiredSchema,
  DesiredSingle,
} from "../../domains/schema/pipeline/types";
import { DrizzleStatementExecutor } from "../../domains/schema/services/drizzle-statement-executor";
import { columnsDeclaredBy } from "../../domains/schema/services/field-column-descriptor";
import { generateRuntimeSchema } from "../../domains/schema/services/runtime-schema-generator";
// F8 PR 1: SchemaPushService dropped from this module. The env check
// (was getEnvironment().isProduction) is now an inline NODE_ENV read.
// The legacy fallback sync path is deleted (dead code post-Option E).
// addMissingColumnsForFields is extracted to utils/missing-columns.ts.
import { addMissingColumnsForFields } from "../../domains/schema/utils/missing-columns";
import {
  reconcileSingleTables,
  singleTableSources,
} from "../../domains/singles/services/reconcile-single-tables";
import { resolveSingleTableName } from "../../domains/singles/services/resolve-single-table-name";
import { describeError, immediateMessage } from "../../errors/index";
import { NextlyError } from "../../errors/nextly-error";
import { strandedDropReason } from "../../init/underscored-single-columns";
import { getProductionNotifier } from "../../runtime/notifications/index";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { CollectionSyncResultWithValidation } from "../../services/collections/collection-sync-service";
import {
  FieldGroupRegistryService,
  type SyncComponentResult,
} from "../../services/field-groups/field-group-registry-service";
import type { Logger as ServiceLogger } from "../../services/shared/types";
import {
  SingleRegistryService,
  type SyncSingleResult,
} from "../../services/singles/single-registry-service";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import type { CommandContext } from "../context";
import { exitWithError } from "../errors";
import {
  coreTablesNotCreated,
  coreTablesNotReconciled,
  databaseCatalogUnreadable,
  schemaSyncInProduction,
} from "../errors/areas/commands";
import type { CliError } from "../errors/cli-error";
import type { CLIDatabaseAdapter } from "../utils/adapter";
import type { LoadConfigResult } from "../utils/config-loader";
import { formatDuration } from "../utils/logger";

import type { ResolvedDevOptions } from "./db-sync";
import { noteEntityNotSynced, noteEntitySynced } from "./entities-not-synced";

// ============================================================================
// Core Table Creation
// ============================================================================

/**
 * Ensure core database tables exist before seeding.
 *
 * On a fresh database the auth tables (users, roles, permissions, etc.) and
 * system tables (dynamic_collections, nextly_migrations, etc.) may not exist
 * yet. For PostgreSQL/MySQL these are created by the bundled migrations. For
 * SQLite they are created via direct CREATE TABLE statements since SQLite
 * does not ship a bundled initial migration for the base schema.
 *
 * This step is only needed when `--seed` is passed, because seeding requires
 * these tables to exist.
 */
/**
 * Which field-group registry this database uses.
 *
 * Through the canonical resolver, not a `tableExists` probe on the migrated
 * name. That probe compares `sqlite_master.name` exactly, while
 * `chooseRegistryTable` applies SQLite's case-folding rules — so a database
 * holding `DYNAMIC_FIELD_GROUPS` reads as un-migrated here and as migrated by
 * every reader, and the bootstrap would create the legacy table that readers
 * then prefer. One question, one implementation.
 *
 * `null` means it could not be established. Both consumers treat that as
 * "neither": the push bundle omits the registry rather than naming the wrong
 * one, and the raw DDL retargets without creating. A CREATE is additive and no
 * safety net undoes it, so guessing is the one thing neither may do.
 */
async function resolveRegistryTable(
  adapter: DrizzleAdapter,
  logger: CommandContext["logger"]
): Promise<string | null> {
  try {
    return await resolveRegistryNameFromCatalog(adapter);
  } catch (error) {
    logger.debug(
      `Could not resolve the field-group registry: ${describeError(error)}`
    );
    return null;
  }
}

/**
 * The field-group registry the bootstrap declares, with a new site's names: a database holding
 * neither registry starts on those its project gives an empty one (`new-database-naming`), as a
 * first start sets one up. Decided by one reading. Null where the catalog cannot be read.
 */
async function bootstrapRegistry(
  adapter: DrizzleAdapter,
  logger: CommandContext["logger"],
  newDatabaseNaming: () => Promise<FieldGroupNaming>
): Promise<{ registryTable: string; newSite?: FieldGroupNaming } | null> {
  const registryTable = await resolveRegistryTable(adapter, logger);
  if (registryTable === null) return null;
  const { absent } = await readStoredFieldGroupTables(adapter);
  if (absent !== true) return { registryTable };
  const newSite = await newDatabaseNaming();
  return { registryTable: storageNamesFor(newSite).registryTable, newSite };
}

/** The CLI's logger as a service takes one: an information line is the command's detail. */
function serviceLoggerFor(logger: CommandContext["logger"]): ServiceLogger {
  return {
    info: (m: string) => logger.debug(m),
    warn: (m: string) => logger.warn(m),
    error: (m: string) => logger.error(m),
    debug: (m: string) => logger.debug(m),
  };
}

/**
 * Create the system tables this bootstrap does not, under the right spelling.
 *
 * `SystemTableService` resolves the registry before creating it, so a database
 * whose registry has been migrated is not given a second, empty legacy one.
 * That resolution is why this is the path that creates a genuinely missing
 * registry, rather than the raw DDL replay: the replay's `CREATE TABLE` is a
 * fixed string, and a rename landing beside it would put the empty table back.
 */
async function ensureSystemTables(
  drizzleAdapter: DrizzleAdapter,
  logger: CommandContext["logger"],
  /** A new site's names, where this sets one up; otherwise the service reads the site's own. */
  fieldGroupNaming?: FieldGroupNaming
): Promise<boolean> {
  try {
    const { SystemTableService } = await import(
      "../../services/system/system-table-service"
    );
    // The result is READ. `ensureSystemTables` catches its own failures and
    // reports `{ success: false }` rather than throwing, so discarding it lets
    // a repair that did nothing be reported as one that worked.
    const result = await new SystemTableService(
      drizzleAdapter,
      serviceLoggerFor(logger)
    ).ensureSystemTables(
      fieldGroupNaming === undefined ? {} : { fieldGroupNaming }
    );
    if (!result.success) {
      logger.debug(`System table creation: ${result.error ?? "unknown error"}`);
    }
    return result.success;
  } catch (sysError) {
    logger.debug(`System table creation: ${describeError(sysError)}`);
    return false;
  }
}

/**
 * Run the SQLite core bootstrap statements against this database.
 *
 * Every statement is IF NOT EXISTS, so this both creates a fresh database and
 * tops up an existing one, and the two callers below want exactly that.
 *
 * A statement that fails because the object is already there is the benign
 * case and stays silent. Branch on the IMMEDIATE message only: a wrapped
 * failure whose cause chain happens to mention "already exists" is a different
 * error and must not be swallowed.
 *
 * Each statement waits for a busy database in tries (`runStatementsInTries`),
 * bounded by `NEXTLY_LOCK_TIMEOUT` / `NEXTLY_LOCK_TIMEOUT_TOTAL`, each try's
 * notice through the logger. One that stays busy past its tries stops the
 * setup with `NEXTLY_TABLE_BUSY`, naming the statements before it, which stay;
 * every other failure is let go as before, and the next statement runs.
 */
export async function applyCoreStatements(
  drizzleAdapter: DrizzleAdapter,
  logger: CommandContext["logger"],
  statements: string[] = generateSqliteCoreTableStatements()
): Promise<void> {
  const bounds = busyTableBounds({ env: process.env });
  const applied: string[] = [];
  for (const [index, statement] of statements.entries()) {
    try {
      // One statement a list, so a failure the setup lets go ends only that statement.
      applied.push(
        ...(await runStatementsInTries(drizzleAdapter, [statement], {
          change: "the core tables' setup",
          bounds,
          notify: line => logger.warn(line),
          appliedBefore: applied,
          name: () =>
            `statement ${String(index + 1)} of ${String(statements.length)}`,
        }))
      );
    } catch (error) {
      if (NextlyError.isCode(error, "NEXTLY_TABLE_BUSY")) throw error;
      if (!immediateMessage(error).includes("already exists")) {
        logger.debug(
          `Table creation statement failed: ${describeError(error)}`
        );
      }
    }
  }
}

export async function ensureCoreTables(
  adapter: CLIDatabaseAdapter,
  options: ResolvedDevOptions,
  context: CommandContext,
  /** The names an empty database starts its field groups on. Absent, the current names. */
  newDatabaseNaming: () => Promise<FieldGroupNaming> = () =>
    Promise.resolve("current")
): Promise<void> {
  const { logger } = context;
  const drizzleAdapter = adapter as unknown as DrizzleAdapter;
  const dialect = drizzleAdapter.getCapabilities().dialect;

  // Quick check: if the "users" table already exists, core tables are present.
  //
  // "Present" is not "current". Every statement in the SQLite bootstrap is
  // IF NOT EXISTS, and the set grows as the schema declares new tables and
  // indexes — so a database created by an earlier version has the tables this
  // check looks for and lacks whatever was added since. Returning here left
  // `nextly db:sync`, the documented recovery command, unable to supply them:
  // the only path that runs these statements was the one taken by a database
  // that did not exist yet.
  //
  // So an existing SQLite database is reconciled rather than skipped. The
  // statements are idempotent and re-running them adds only what is absent.
  // It does NOT repair a table whose COLUMNS drifted: SQLite skips a CREATE
  // TABLE wholesale once the table exists, which needs a migration rather than
  // this pass.
  // Resolved ONCE, before either path is chosen. `users` being absent does not
  // mean the database is empty — one holding a MIGRATED registry and no `users`
  // takes the fresh path below — so the push bundle needs this answer just as
  // much as the replay does.
  const registryTable = await resolveRegistryTable(drizzleAdapter, logger);

  // Only the probe is guarded. Everything the branch below does — the replay,
  // and the exclusion around the registry step — must be able to fail the
  // command: a `withMigrationExcluded` refusal means a migration owns the lock,
  // and swallowing it here would fall through and push schema at a database
  // whose registry is being renamed, which is the one thing the exclusion
  // exists to prevent.
  let usersExists = false;
  try {
    usersExists = await drizzleAdapter.tableExists("users");
  } catch {
    // The probe itself can fail on a completely empty database; that reads as
    // "no users table", which is the answer the fresh path wants anyway.
  }

  if (usersExists) {
    // `--no-auto-sync` promises to leave schema changes to migrations, and the
    // reconcile below is schema change: it replays every core CREATE and then
    // repairs system tables. Gating only the lock helper's DDL was not enough —
    // the reconcile itself is the thing the option forbids. A database run this
    // way is left exactly as the option says it will be.
    const mayChangeSchema = options.autoSync !== false;

    if (dialect === "sqlite" && mayChangeSchema) {
      // The lock first, then the replay, so a run refused on a held lock, or on a storage
      // migration in flight, has added nothing: the replay creates whatever core table or index
      // this database lacks, which is a write. The lock keeps its own table, creating it where
      // it is missing, so it does not wait on the replay for one.
      //
      // The registry step runs under the same hold: the service resolves the registry name and
      // then creates it, with awaits in between, so a migration renaming the table between
      // those two steps would put the empty legacy one back.
      const repaired = await withMigrationExcluded(
        {
          adapter: drizzleAdapter,
          logger,
          label: "core table reconcile",
          // A command-line run: a held schema lock is waited for, about a minute, and then
          // the run stops naming its holder.
          whenHeld: "wait",
          mayCreateLock: mayChangeSchema,
          // Idempotent table creation, and the documented way to stop a sync
          // is Ctrl+C — a claim stuck behind a dead process is the worse
          // outcome, which is the trade a sync already makes.
          releaseOnInterrupt: true,
        },
        async () => {
          await applyCoreStatements(
            drizzleAdapter,
            logger,
            sqliteCoreStatementsFor({
              registryTable: registryTable ?? STORAGE_FORMAT.registryTable,
              // Not this replay's to create: its CREATE TABLE is a fixed string,
              // and a rename landing beside it would restore the empty legacy
              // table. A registry that is genuinely absent is created just below,
              // through the service that resolves the spelling first.
              mayCreateRegistryTable: false,
            })
          );
          return ensureSystemTables(drizzleAdapter, logger);
        }
      );

      // Dropped as soon as the claim is: the resolver memoises per adapter for
      // the process's life, and this scope releases its lock before `db:sync`
      // takes the outer one. A migration completing in that window would leave
      // the sync reading a name resolved before it, against a table that has
      // since been renamed. Re-resolving costs one catalog query.
      forgetFieldGroupStorageNames(drizzleAdapter);

      if (!repaired) {
        exitWithError(logger, coreTablesNotReconciled());
      }
      logger.debug("Core tables reconciled");
    } else {
      logger.debug("Core tables already exist, skipping ensureCoreTables");
    }
    return;
  }

  // Refused rather than half-built. The push can create `users` and every
  // other core table while the bundle omits a registry it could not name, and
  // the next run then sees `users`, takes the branch above, and never creates
  // the missing one — a database that cannot repair itself. Aborting leaves
  // nothing to repair, and the catalog read that failed can be fixed and the
  // command re-run.
  if (registryTable === null) {
    exitWithError(logger, databaseCatalogUnreadable());
  }

  logger.newline();
  logger.info("Creating core database tables...");

  // Held around the whole bootstrap, not just the registry step. `users` being
  // absent does not prove the database is fresh — one holding a registry and no
  // `users` reaches here — and the name resolved above was sampled before this
  // point. A migration renaming the registry in between would let the push
  // recreate the spelling it had just moved away from. The exclusion in
  // `db-sync.ts` is acquired only after this function returns, so it is too
  // late to help.
  // Why the bootstrap failed, when it did: the catalog read inside the exclusion, or the push.
  // Typed by assertion: it is set inside the exclusion's callback, which narrowing cannot see.
  let pushFailure = undefined as
    | { catalog: true }
    | { push: unknown }
    | undefined;
  await withMigrationExcluded(
    {
      adapter: drizzleAdapter,
      logger,
      label: "core table bootstrap",
      // A command-line run: a held schema lock is waited for, about a minute, and then
      // the run stops naming its holder.
      whenHeld: "wait",
      mayCreateLock: options.autoSync !== false,
      releaseOnInterrupt: true,
    },
    async () => {
      // Resolved again, INSIDE the exclusion. The reading above happened before
      // the lock was held, so a migration completing in between would leave the
      // push naming the spelling that was just moved away from — and the push
      // is the one caller that creates rather than retargets. Re-reading here
      // costs one catalog query and is the only value the push may trust.
      const registry = await bootstrapRegistry(
        drizzleAdapter,
        logger,
        newDatabaseNaming
      );
      if (registry === null) {
        pushFailure = { catalog: true };
        return;
      }
      const { registryTable: pushRegistry, newSite } = registry;
      // F8 PR 2: use the freshPushSchema helper for the static-tables push.
      // No diff, no prompts, no journal — this is fresh-DB setup, not a user
      // schema change. Behavior matches the legacy DrizzlePushService.apply
      // verbatim (PG: pushSchema().apply; SQLite: manual statement loop;
      // MySQL: generateMigration path).
      try {
        const db = drizzleAdapter.getDrizzle();
        // Through the push bundle, not the raw dialect tables: naming the legacy
        // registry here creates it, and the push succeeding means the fallback
        // below never runs to correct it. `null` declares NEITHER, so the bundle
        // omits the registry rather than guessing.
        const staticSchemas = getDialectTablesForPush(dialect, {
          fieldGroupRegistryTable: pushRegistry,
        });
        const result = await freshPushSchema(dialect, db, staticSchemas);

        if (result.statementsExecuted.length > 0) {
          logger.debug(
            `[schema] Created ${result.statementsExecuted.length} tables via pushSchema`
          );
        }
        logger.success("Core tables created");
      } catch (pushError) {
        // pushSchema failed (e.g., TTY prompt needed, or drizzle-kit error).
        // Fall back to raw SQL for SQLite, or error for PG/MySQL.
        const pushMsg = describeError(pushError);
        logger.debug(`pushSchema failed: ${pushMsg}`);

        if (dialect === "sqlite") {
          logger.debug("Falling back to raw SQL table creation for SQLite...");
          await applyCoreStatements(
            drizzleAdapter,
            logger,
            sqliteCoreStatementsFor({
              registryTable: pushRegistry,
              // A database with no `users` may still legitimately need its
              // registry created; the helper declines when the resolved name is
              // the migrated one.
              mayCreateRegistryTable: true,
            })
          );

          // Also create system tables (dynamic_collections, etc.)
          await ensureSystemTables(drizzleAdapter, logger, newSite);

          logger.success("Core tables created (fallback)");
        } else {
          // Recorded, not exited. `process.exit` here terminates from inside
          // the exclusion's callback, so its `finally` never runs and the claim
          // stays live until the 120-second lease expires — refusing the very
          // `nextly migrate` this message tells the operator to run. The exit
          // happens after the exclusion has unwound.
          pushFailure = { push: pushError };
        }
      }
      // A new site's storage is settled on the names just created, as a first start records it.
      if (newSite === "current" && pushFailure === undefined) {
        await recordNewSiteOrWarn(drizzleAdapter, serviceLoggerFor(logger));
      }
    }
  );

  // Dropped here for the same reason as the reconcile branch: the SQLite
  // fallback above also calls `ensureSystemTables`, which memoises the registry
  // name on this adapter for the process's life, and this scope releases its
  // claim before `db:sync` takes the outer one. A migration completing in that
  // window would leave the sync querying a table that has since been renamed.
  forgetFieldGroupStorageNames(drizzleAdapter);

  if (pushFailure !== undefined) {
    exitWithError(
      logger,
      "push" in pushFailure
        ? coreTablesNotCreated(pushFailure.push)
        : databaseCatalogUnreadable()
    );
  }
}

/**
 * The refusal of `db:sync` in production, or undefined anywhere else. The one decision of it: the
 * command asks it before it opens the database, promote and demote before they read anything, the
 * push below as its own guard, and the dry runs to name what a real run does.
 *
 * Only `NODE_ENV=production` counts. With it unset, or set to anything else, a sync runs.
 */
export function productionSyncRefusal(): CliError | undefined {
  return process.env.NODE_ENV === "production"
    ? schemaSyncInProduction()
    : undefined;
}

/**
 * The schema a sync pushes: every collection and Single the configuration declares, merged with
 * what the Schema Builder registered (collections, Singles and components), leaving out what was
 * removed from code. Also the schema registry holding each declared table's runtime schema, for
 * the rest of the run to address them.
 *
 * The one builder of it: the real sync pushes this schema, and its dry run previews the push of
 * this same schema. Reads the registry and changes nothing.
 */
export async function desiredSchemaForSync(
  config: LoadConfigResult["config"],
  drizzleAdapter: DrizzleAdapter,
  logger: CommandContext["logger"],
  {
    registriesPresent = true,
    recordedCollections = [],
  }: {
    /**
     * False for a database whose core tables a sync has yet to create: its registries will hold
     * nothing, so nothing registered is merged in.
     */
    registriesPresent?: boolean;
    /**
     * The collections' registry rows as they were before the collection sync replaced them: what
     * each field was, which on SQLite is all that tells a relationship switched between one
     * related entry and many. Absent, nothing is switched there, as before.
     */
    recordedCollections?: readonly RegistryFieldsRow[];
  } = {}
): Promise<{
  desired: DesiredSchema;
  desiredCollections: Record<string, DesiredCollection>;
  schemaRegistry: SchemaRegistry;
}> {
  const dialect = drizzleAdapter.getCapabilities().dialect;

  // Build a SchemaRegistry with static + dynamic tables. Even though the
  // pipeline runs its own diff/apply, the SchemaRegistry is still needed
  // here to wire `setTableResolver` so adapter CRUD on dynamic tables
  // works for the rest of this CLI invocation (seed scripts, etc.).
  const schemaRegistry = new SchemaRegistry(dialect);
  // Both spellings of the field-group registry: the schema registry keys a
  // table by the physical name its Drizzle object carries, so a database whose
  // storage migration has run has no handle for its registry otherwise.
  schemaRegistry.registerStaticSchemas({
    ...getDialectTables(dialect),
    ...getFieldGroupRegistryAliases(dialect),
  });

  // F8 PR 1: collections flow through the F2 applyDesiredSchema pipeline
  // (rename detection + classifier + pre-cleanup + pushSchema, all inside
  // a transaction on PG/SQLite). Build the desired-collections bucket
  // alongside the runtime-schema registration for the resolver.
  const desiredCollections: Record<string, DesiredCollection> = {};
  const registryLogger: ServiceLogger = {
    info: (msg: string) => logger.debug(msg),
    warn: (msg: string) => logger.warn(msg),
    error: (msg: string) => logger.error(msg),
    debug: (msg: string) => logger.debug(msg),
  };
  const registry = new CollectionRegistryService(
    drizzleAdapter,
    registryLogger
  );
  // The registry's collections, read once: this filter and the merge below must see the same rows,
  // or a read that failed only for the merge would leave a handed-over collection out of both.
  const registeredCollections: Promise<RegisteredCollectionRow[]> =
    registriesPresent ? registry.getAllCollections() : Promise.resolve([]);
  // A collection a demote handed to the Schema Builder, while its entry is still in the
  // configuration, is built from the Builder's registry row (merged in below), not from that entry.
  // A registry that cannot be read leaves every entry in: the merge below reports it and falls back
  // to the configuration alone, as before.
  const configured = withoutHandedToBuilder(
    config.collections,
    await registeredCollections.catch(() => []),
    pluginCollectionSources(config.plugins ?? [])
  );
  for (const collection of configured) {
    const baseTableName =
      collection.dbName ?? collection.slug.replace(/-/g, "_");
    const tableName = baseTableName.startsWith("dc_")
      ? baseTableName
      : `dc_${baseTableName}`;

    const fields = (collection.fields ?? []) as FieldDefinition[];
    // Why: forward `defineCollection({ status: true })` so the diff
    // pipeline injects the `status` system column on first sync. Without
    // this propagation, code-first collections that opt into the built-in
    // Draft/Published lifecycle silently come up with no status column —
    // matches the same forwarding init/reload-config.ts already does
    // for the HMR path.
    const hasStatus = collection.status === true;
    desiredCollections[collection.slug] = {
      slug: collection.slug,
      tableName,
      fields: fields as DesiredCollection["fields"],
      status: hasStatus,
      // The compound indexes the collection declares. Left out, the sync
      // never creates one, and plans a drop of one a migration created.
      ...(collection.indexes !== undefined
        ? { indexes: collection.indexes }
        : {}),
    };

    // Register in the live SchemaRegistry so subsequent adapter queries in
    // the same CLI run can resolve the dynamic tables via Drizzle.
    if (fields.length > 0) {
      const { table } = generateRuntimeSchema(tableName, fields, dialect, {
        status: hasStatus,
      });
      schemaRegistry.registerDynamicSchema(tableName, table);
    }
  }

  // Build the desired-singles bucket the same way collections are built.
  // Without this, the pipeline never introspects single_* tables and
  // treats them as "not managed" — renames become drop+add and new fields
  // never propagate on the next sync run.
  const { resolveSingleTableName } = await import(
    "../../domains/singles/services/resolve-single-table-name"
  );
  const desiredSingles: Record<string, DesiredSingle> = {};
  for (const single of config.singles ?? []) {
    if (!single.slug) continue;
    const singleTableName = resolveSingleTableName({
      slug: single.slug,
      dbName: single.dbName,
    });
    const singleFields = (single.fields ?? []) as FieldDefinition[];
    // Why: same status forwarding as collections above. Singles that
    // opt into the built-in Draft/Published lifecycle via
    // `defineSingle({ status: true })` need the flag to flow through
    // first-sync table creation, not just HMR.
    const singleHasStatus = single.status === true;
    desiredSingles[single.slug] = {
      slug: single.slug,
      tableName: singleTableName,
      fields: singleFields as DesiredSingle["fields"],
      status: singleHasStatus,
    };
    if (singleFields.length > 0) {
      const { table } = generateRuntimeSchema(
        singleTableName,
        singleFields,
        dialect,
        { status: singleHasStatus }
      );
      schemaRegistry.registerDynamicSchema(singleTableName, table);
    }
  }

  // The loop above sees only `nextly.config.ts`. Collections created in the
  // Schema Builder exist solely in the registry, and on SQLite/MySQL the diff
  // introspects the whole database, so leaving them out proposes dropping
  // every one of them. Same helper the HMR path uses.
  // Singles and components created in the Schema Builder are registry-only
  // too, and the same whole-database introspection applies to their
  // `single_*` and `comp_*` tables, so omitting them proposes the same
  // orphan drops the collections merge above prevents.
  const singleRegistry = new SingleRegistryService(
    drizzleAdapter,
    registryLogger
  );
  const componentRegistry = new FieldGroupRegistryService(
    drizzleAdapter,
    registryLogger
  );

  // A collection or Single removed from code is left out of the push
  // altogether. Merged in, its stored fields became desired schema: a dropped
  // table was created again, and a table that had drifted from its row was
  // altered to match it. Left out, the push never names it, and the drop
  // guard keeps drizzle-kit from dropping a table outside the desired schema.
  const declaredCollections = declaredSlugsOf(config.collections);
  const declaredSingles = declaredSlugsOf(config.singles);
  const desired: DesiredSchema = {
    collections: await mergeRegisteredCollectionsSafely(
      desiredCollections,
      async () =>
        withoutRemovedFromCode(
          "collection",
          await registeredCollections,
          declaredCollections
        ),
      logger
    ),
    singles: await mergeRegisteredSafely(
      desiredSingles,
      async () =>
        registriesPresent
          ? withoutRemovedFromCode(
              "single",
              await singleRegistry.getAllSingles(),
              declaredSingles
            )
          : [],
      (row, base) => ({ ...base, status: row.status === true }),
      logger
    ),
    components: await mergeRegisteredSafely(
      {},
      async () =>
        registriesPresent ? componentRegistry.getAllComponents() : [],
      (_row, base) => base,
      logger
    ),
  };
  // What each field was before this sync. The Singles' rows are read now: their sync runs after
  // this apply.
  recordFieldsOnto(desired.collections, recordedCollections);
  recordFieldsOnto(
    desired.singles,
    await registryRows(() => singleRegistry.getAllSingles(), {
      kind: "singles",
      tableExists: name => drizzleAdapter.tableExists(name),
    })
  );

  return { desired, desiredCollections, schemaRegistry };
}

// ============================================================================
// Collection Schema Auto-Sync (Push Mode)
// ============================================================================

/**
 * Perform auto-sync of schema changes to database
 *
 * This implements the "push mode" synchronization where schema changes
 * are applied directly to the database without creating migration files.
 *
 * Only runs in development mode (NODE_ENV !== 'production').
 */
export async function performAutoSync(
  config: LoadConfigResult["config"],
  adapter: CLIDatabaseAdapter,
  syncResult: CollectionSyncResultWithValidation,
  options: ResolvedDevOptions,
  context: CommandContext,
  /**
   * The collections' registry rows as they were before the collection sync replaced them, for
   * the push to read what each field was (see `desiredSchemaForSync`).
   */
  recordedCollections: readonly RegistryFieldsRow[] = []
): Promise<void> {
  const { logger } = context;

  // F8 PR 1: --force is no longer load-bearing. Pre-pipeline, --force
  // routed through SchemaPushService.syncSchema and controlled drop+
  // recreate behavior. The new pipeline owns destructive-op handling
  // via the Classifier + PromptDispatcher: ambiguous renames trigger
  // confirmations, real drops require explicit prompts. The flag is
  // kept on the CLI surface for backward compatibility but emits a
  // deprecation warning so users know it has no effect today.
  if (options.force) {
    logger.warn(
      "[schema] --force has no effect with the new pipeline. " +
        "Destructive ops are handled by interactive prompts; non-interactive " +
        "runs use NEXTLY_ACCEPT_DATA_LOSS=1 instead."
    );
  }

  // Production guard: never auto-apply schema in production. The command refuses before it
  // opens the database, so this is reached only by a caller that skipped that check, and it
  // refuses the same way rather than push.
  const refusal = productionSyncRefusal();
  if (refusal !== undefined) exitWithError(logger, refusal);

  const start = Date.now();
  const drizzleAdapter = adapter as unknown as DrizzleAdapter;
  const dialect = drizzleAdapter.getCapabilities().dialect;

  const { desired, desiredCollections, schemaRegistry } =
    await desiredSchemaForSync(config, drizzleAdapter, logger, {
      recordedCollections,
    });

  // Per-call factory so MySQL `databaseName` flows into PushSchemaPipeline.
  // Mirrors the pattern in init/reload-config.ts. The DI-bound entry point
  // in pipeline/index.ts can't auto-extract `databaseName` from the
  // connection URL, so MySQL boots crash there with a "MySQL requires
  // databaseName" error. This local factory closes the gap until F8 PR 2/3
  // collapses the two paths.
  const db = drizzleAdapter.getDrizzle();
  const databaseName =
    dialect === "mysql"
      ? extractDatabaseNameFromUrl(schemaDatabaseUrl(process.env)?.url)
      : undefined;

  // F8 PR 5: construct the journal inline — db-sync runs in CLI
  // context where DI is not yet initialized. The service writes
  // directly to nextly_migration_journal once that table exists
  // (created earlier by ensureCoreTables).
  const { DrizzleMigrationJournal } = await import(
    "../../domains/schema/journal/migration-journal"
  );
  const cliMigrationJournal = new DrizzleMigrationJournal({
    db,
    dialect,
    logger: {
      debug: msg => logger.debug(msg),
      info: msg => logger.info(msg),
      warn: msg => logger.warn(msg),
      error: msg => logger.error(msg),
    },
  });

  const apply = createApplyDesiredSchema({
    applyPipeline: (desiredArg, sourceArg, channelArg) => {
      const pipeline = new PushSchemaPipeline({
        executor: new DrizzleStatementExecutor(dialect, db),
        renameDetector: new RegexRenameDetector(),
        classifier: new RealClassifier(),
        // A drop of a Single's column an earlier release made under the wrong name is named as
        // such in the listing and the refusal, as the development push names it.
        promptDispatcher: new ClackTerminalPromptDispatcher(undefined, {
          dropReason: strandedDropReason(config.singles, dialect),
        }),
        preRenameExecutor: noopPreRenameExecutor,
        preCleanupExecutor: new RealPreCleanupExecutor(),
        migrationJournal: cliMigrationJournal,
        // F10 PR 3: db-sync CLI applies print a terminal box + write
        // the NDJSON line. Same singleton across CLI invocations.
        notifier: getProductionNotifier(),
        // The adapter `db` belongs to: a SQLite push runs in its transaction.
        adapter: drizzleAdapter,
      });
      return pipeline.apply({
        desired: desiredArg,
        db,
        dialect,
        source: sourceArg,
        promptChannel: channelArg,
        databaseName,
        // A field the config makes translated keeps its value as this language's.
        defaultLocale: config.localization?.defaultLocale ?? "en",
        // A refused type change ends with the step that tries it again: this command.
        nextStep: "run db:sync again",
      });
    },
    // db-sync runs before any UI version-conflict-relevant state — these
    // can be no-op resolvers (matches reload-config.ts).
    readSchemaVersionForSlug: () => Promise.resolve(null),
    readNewSchemaVersionsForSlugs: () => Promise.resolve({}),
  });

  let result: Awaited<ReturnType<typeof apply>>;
  try {
    // 'code' is correct for db-sync flows: this is a config-driven apply,
    // same family as a code-first HMR cycle. The pipeline's terminal
    // PromptDispatcher is reached only when there's a real ambiguity
    // (drop+add pairs flagged as rename candidates) — db-sync runs in a
    // TTY so that's safe.
    result = await apply(desired, "code", { promptChannel: "terminal" });
  } catch (error) {
    // Catastrophic failures (DB connection lost, etc.) reach here. The
    // pipeline's typed errors come back as { success: false } — those are
    // handled below.
    const msg = describeError(error);
    logger.error(`Auto-sync failed: ${msg}`);
    throw error;
  }

  if (!result.success) {
    logger.error(
      `Auto-sync failed (${result.error.code}): ${result.error.message}`
    );
    throw new Error(`Schema apply failed: ${result.error.message}`);
  }

  if (result.statementsExecuted > 0) {
    logger.info(
      `[schema] Applied ${result.statementsExecuted} schema change(s) via pipeline`
    );
  } else {
    logger.debug("[schema] Database schema is in sync");
  }

  // Set table resolver so adapter CRUD uses Drizzle query API
  drizzleAdapter.setTableResolver(schemaRegistry);

  // Update dynamic_collections.migration_status for every collection whose
  // physical table now exists. Mirrors pre-pipeline behavior so admin UI
  // reads stay consistent.
  //
  // F8 PR 1: use the already-computed tableName from desiredCollections
  // so collections with a custom `dbName` resolve correctly. The pre-
  // pipeline code recomputed `dc_<slug>` here unconditionally, which
  // ignored `dbName` overrides. Now we honor them.
  for (const collection of config.collections) {
    // An entry the desired schema left out is a collection a demote handed to the Schema Builder
    // (`withoutHandedToBuilder`): its record is the Builder's, and the entry names no table of it.
    if (desiredCollections[collection.slug] === undefined) continue;
    try {
      const tableName =
        desiredCollections[collection.slug]?.tableName ??
        `dc_${collection.slug.replace(/-/g, "_")}`;
      const tableExists = await drizzleAdapter.tableExists(tableName);
      if (tableExists) {
        await drizzleAdapter.update(
          "dynamic_collections",
          {
            migration_status: "applied",
            updated_at: new Date().toISOString(),
          },
          { and: [{ column: "slug", op: "=", value: collection.slug }] }
        );
        // Written past the registry services: the cached rows are cleared.
        clearRegistryRowCache();
      }
    } catch {
      // Ignore errors updating migration status — non-critical metadata.
    }
  }

  logger.success(
    `Schema synced via pipeline in ${formatDuration(Date.now() - start)}`
  );
}

// ============================================================================
// Singles Auto-Sync (Table Creation)
// ============================================================================

/**
 * Run a generated migration's statements one at a time, each without its comment lines: the
 * generator separates them with `--> statement-breakpoint`. One place for the Single and component
 * syncs and the Single reconcile, which each ran their own copy.
 */
async function executeMigrationStatements(
  adapter: DrizzleAdapter,
  migrationSQL: string
): Promise<void> {
  for (const statement of migrationSQL.split("--> statement-breakpoint")) {
    const clean = statement
      .split("\n")
      .filter(line => !line.trim().startsWith("--"))
      .join("\n")
      .trim();
    if (clean) await adapter.executeQuery(clean);
  }
}

/**
 * Register a newly-DDL'd Single table with the live schema resolver.
 *
 * Why: the adapter's `TableResolver` is built once at boot from the current
 * contents of `dynamic_singles`. If DDL creates a new physical table after
 * that snapshot (auto-sync on first run, reconcile on later boots, UI-create
 * from the admin panel), the resolver still doesn't know about it and any
 * subsequent query fails with "Table '...' not found in schema registry.
 * Ensure setTableResolver() has been called during boot."
 *
 * Mirrors the pattern in `single-dispatcher.ts` (UI-create path), which
 * calls `resolver.registerDynamicSchema(tableName, runtimeTable)` right
 * after successful DDL. Keeping the logic in one helper avoids drift
 * between the three places that create single tables: sync, reconcile, and
 * UI-create.
 *
 * Non-fatal: if the resolver isn't available (e.g. DI not yet wired), we
 * log and continue. The next boot will rebuild the resolver from the
 * registry row that was just written, so the table becomes visible then.
 */
export function registerSingleTableInResolver(
  adapter: DrizzleAdapter,
  tableName: string,
  fields: FieldDefinition[],
  logger: CommandContext["logger"],
  // Whether its translatable values live in its per-language table, as the CREATE just laid it
  // out: the registered table then names none of them, so the next query asks for no column the
  // main table lacks.
  localized: boolean
): void {
  try {
    const dialect = adapter.getCapabilities().dialect;
    const { table } = generateRuntimeSchema(tableName, fields, dialect, {
      localized,
    });
    const resolver = (
      adapter as unknown as {
        tableResolver?: {
          registerDynamicSchema?: (name: string, t: unknown) => void;
        };
      }
    ).tableResolver;
    if (resolver && typeof resolver.registerDynamicSchema === "function") {
      resolver.registerDynamicSchema(tableName, table);
      logger.debug(`Registered runtime schema for ${tableName}`);
    }
  } catch (err) {
    // Deliberately swallow: subsequent queries in this boot may fail but
    // the next restart rebuilds the resolver from the registry rows.
    logger.debug(
      `Could not register runtime schema for ${tableName}: ${describeError(err)}`
    );
  }
}

/**
 * `changed`, with every slug the configuration still declares whose registry row an earlier run
 * recorded `failed` (`recordedFailed`, read filtered on that status), each once. A failed entity whose
 * configuration did not change since is otherwise never visited again, so its missing column would
 * never be added and its status never cleared. One this run's registry sync refused is left out:
 * its row was not written, so nothing is built against it.
 */
function withRecordedFailed(
  changed: readonly string[],
  recordedFailed: ReadonlyArray<{ slug: string }>,
  declared: ReadonlyArray<{ slug: string }>,
  refused: ReadonlyArray<{ slug: string }>
): string[] {
  const declaredSlugs = new Set(declared.map(entity => entity.slug));
  const refusedSlugs = new Set(refused.map(entity => entity.slug));
  const failed = recordedFailed
    .map(row => row.slug)
    .filter(slug => declaredSlugs.has(slug) && !refusedSlugs.has(slug));
  return [...new Set([...changed, ...failed])];
}

/**
 * Perform auto-sync for Singles: create data tables and update migration status
 */
export async function performSinglesAutoSync(
  config: LoadConfigResult["config"],
  adapter: CLIDatabaseAdapter,
  singleRegistry: SingleRegistryService,
  syncResult: SyncSingleResult,
  _options: ResolvedDevOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;

  // Singles that need their table brought up to date: created or updated, and any the configuration
  // still declares that an earlier run recorded failed, so a refused column is tried again.
  const singlesToSync = withRecordedFailed(
    [...syncResult.created, ...syncResult.updated],
    await singleRegistry.getAllSingles({ migrationStatus: "failed" }),
    config.singles,
    syncResult.errors
  );

  if (singlesToSync.length === 0) {
    return;
  }

  logger.newline();
  logger.info(`Auto-syncing ${singlesToSync.length} single table(s)...`);

  // Import the schema service for generating migration SQL. The dialect comes
  // from the adapter that will run the DDL: the service's own default reads
  // DB_DIALECT, which is optional and falls back to "postgresql".
  const { DynamicCollectionSchemaService } = await import(
    "../../domains/dynamic-collections/services/dynamic-collection-schema-service"
  );
  const schemaService = new DynamicCollectionSchemaService(
    undefined,
    adapter.dialect
  );

  const synced: string[] = [];
  const errors: Array<{ slug: string; error: string }> = [];

  // Cast adapter once for table existence checks
  const drizzleAdapter = adapter as unknown as DrizzleAdapter;

  const serviceLogger: ServiceLogger = {
    info: (msg: string) => logger.debug(msg),
    warn: (msg: string) => logger.warn(msg),
    error: (msg: string) => logger.error(msg),
    debug: (msg: string) => logger.debug(msg),
  };

  for (const slug of singlesToSync) {
    // Get the Single config to get fields - needed for tableName in catch block
    const singleConfig = config.singles.find(s => s.slug === slug);
    if (!singleConfig) {
      errors.push({ slug, error: "Single config not found" });
      noteEntityNotSynced("single", slug, "its configuration was not found");
      continue;
    }

    // Route through the canonical resolver so DDL and the dynamic_singles
    // registry row always agree on the physical table name, regardless of
    // whether the single config specifies dbName explicitly.
    // Defined outside the try block so it's accessible in catch for verification.
    const tableName = resolveSingleTableName({
      slug,
      dbName: singleConfig.dbName,
    });

    try {
      const tableAlreadyExists = await drizzleAdapter.tableExists(tableName);

      if (tableAlreadyExists) {
        // Table exists — add missing columns via the extracted util
        // (F8 PR 1; was SchemaPushService.addMissingColumnsForFields).
        // Behavior preserved: NOT NULL is silently stripped on every
        // added column to avoid violating constraints on existing rows.

        // Ensure system columns (title, slug) exist — they may be missing
        // on tables created before the fix that added them to the schema.
        // Singles always need title/slug for createDefaultDocument().
        // Matched on the COLUMN each field becomes, as `defineSingle` and the generators do. An
        // author writing `Title` already owns the `title` column, so adding the system field
        // beside it asks for that column twice.
        const systemFields = [];
        const declaredColumns = columnsDeclaredBy(
          singleConfig.fields as Array<{ name?: string; type?: string }>
        );
        if (!declaredColumns.has("title")) {
          systemFields.push({ name: "title", type: "text" });
        }
        if (!declaredColumns.has("slug")) {
          systemFields.push({ name: "slug", type: "text" });
        }

        const addedColumns = await addMissingColumnsForFields(
          drizzleAdapter,
          serviceLogger,
          tableName,
          [
            ...systemFields,
            ...mainTableFields(singleConfig, singleConfig.fields),
          ] as unknown as FieldConfig[],
          { timestamps: true, builtBy: "collection" }
        );

        if (addedColumns.length > 0) {
          logger.info(
            `Added columns to ${tableName}: ${addedColumns.join(", ")}`
          );
        }

        await singleRegistry.updateMigrationStatus(slug, "applied");
        synced.push(slug);
        noteEntitySynced("single", slug);
      } else {
        // Table doesn't exist — create it
        const migrationSQL = schemaService.generateMigrationSQL(
          tableName,
          singleConfig.fields as unknown as FieldDefinition[],
          // Translatable columns stay off a main table whose values live in its companion.
          { isSingle: true, localized: storesPerLanguage(singleConfig) }
        );

        await executeMigrationStatements(drizzleAdapter, migrationSQL);

        const tableActuallyExists = await drizzleAdapter.tableExists(tableName);

        if (tableActuallyExists) {
          // Register in the live resolver so subsequent queries in the
          // same boot can reach the table without a restart.
          registerSingleTableInResolver(
            drizzleAdapter,
            tableName,
            singleConfig.fields as unknown as FieldDefinition[],
            logger,
            storesPerLanguage(singleConfig)
          );
          await singleRegistry.updateMigrationStatus(slug, "applied");
          synced.push(slug);
          noteEntitySynced("single", slug);
          logger.debug(`Created table and set status to 'applied' for ${slug}`);
        } else {
          await singleRegistry.updateMigrationStatus(slug, "failed");
          const missing = `Table creation SQL executed but table '${tableName}' does not exist`;
          errors.push({ slug, error: missing });
          noteEntityNotSynced("single", slug, missing);
        }
      }
    } catch (error) {
      const errorMsg = describeError(error);
      try {
        await singleRegistry.updateMigrationStatus(slug, "failed");
      } catch {
        // Ignore status update error
      }
      errors.push({ slug, error: errorMsg });
      // For the run's closing error, which ends it with exit code 1 once everything else has run.
      noteEntityNotSynced("single", slug, error);
    }
  }

  // Display results
  if (synced.length > 0) {
    logger.success(
      `Synced ${synced.length} single table(s): ${synced.join(", ")}`
    );
  }

  if (errors.length > 0) {
    logger.warn(`${errors.length} single auto-sync error(s):`);
    for (const err of errors) {
      logger.item(`${err.slug}: ${err.error}`, 1);
    }
  }
}

// ============================================================================
// Singles Reconcile (Startup Safety Net)
// ============================================================================

/**
 * Reconcile single tables against the registry.
 *
 * Ensures "registry row implies physical table exists" holds on every dev
 * startup. Runs unconditionally after `performSinglesAutoSync`, which only
 * iterates over newly created/updated singles. This catches the gaps:
 *
 * 1. DB reset while registry metadata was preserved (table rows dropped).
 * 2. Manually dropped tables.
 * 3. Aborted migrations that committed the registry row but failed DDL.
 * 4. Visual-Schema-Builder-created singles whose tables are missing on
 *    restart (code-first sync never sees them).
 *
 * The create path mirrors `performSinglesAutoSync`: build migration SQL
 * via `DynamicCollectionSchemaService`, execute statements one at a time,
 * verify the table now exists, update migration status.
 */
export async function performSinglesReconcile(
  config: LoadConfigResult["config"],
  adapter: CLIDatabaseAdapter,
  singleRegistry: SingleRegistryService,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  const drizzleAdapter = adapter as unknown as DrizzleAdapter;

  // Load the schema service lazily so the import cost is paid only when
  // we have work to do.
  const { DynamicCollectionSchemaService } = await import(
    "../../domains/dynamic-collections/services/dynamic-collection-schema-service"
  );
  // Same as the auto-sync above: the adapter names the dialect, not DB_DIALECT.
  const schemaService = new DynamicCollectionSchemaService(
    undefined,
    adapter.dialect
  );

  const reconciledSlugs: string[] = [];

  await reconcileSingleTables({
    // A code-first Single the configuration no longer declares is left out,
    // so `db:sync` does not build its dropped table again either.
    ...singleTableSources(
      singleRegistry,
      () => drizzleAdapter.listTables(),
      declaredSlugsOf(config.singles)
    ),
    createTable: async single => {
      // Prefer code-first config (source of truth) but fall back to the
      // registry's stored fields for UI-created singles.
      const codeFirstConfig = config.singles?.find(s => s.slug === single.slug);
      let fields: FieldDefinition[];
      // Whether its translatable columns stay off the main table, from the same source as its fields.
      let localized: boolean;
      if (codeFirstConfig) {
        fields = codeFirstConfig.fields as unknown as FieldDefinition[];
        localized = storesPerLanguage(codeFirstConfig);
      } else {
        const record = await singleRegistry.getSingleBySlug(single.slug);
        if (!record) {
          throw new Error(
            `Cannot reconcile "${single.slug}": registry row disappeared between list and fetch`
          );
        }
        fields = record.fields as unknown as FieldDefinition[];
        localized = storesPerLanguage(record);
      }

      const migrationSQL = schemaService.generateMigrationSQL(
        single.tableName,
        fields,
        { isSingle: true, localized }
      );

      await executeMigrationStatements(drizzleAdapter, migrationSQL);

      const tableExists = await drizzleAdapter.tableExists(single.tableName);
      if (tableExists) {
        // Register in the live resolver so the very next query in this
        // boot (e.g. the user's nextly.seed.ts calling updateSingle) can
        // resolve the table without waiting for a restart.
        registerSingleTableInResolver(
          drizzleAdapter,
          single.tableName,
          fields,
          logger,
          localized
        );
        await singleRegistry.updateMigrationStatus(single.slug, "applied");
        reconciledSlugs.push(single.slug);
        logger.info(
          `Reconciled missing single table: ${single.slug} -> ${single.tableName}`
        );
      } else {
        await singleRegistry.updateMigrationStatus(single.slug, "failed");
        throw new Error(
          `Reconcile ran DDL for "${single.slug}" but table "${single.tableName}" still missing`
        );
      }
    },
  });

  if (reconciledSlugs.length > 0) {
    logger.success(
      `Reconciled ${reconciledSlugs.length} missing single table(s): ${reconciledSlugs.join(", ")}`
    );
  }
}

// ============================================================================
// Components Auto-Sync (Table Creation)
// ============================================================================

/**
 * Perform auto-sync for Components: create data tables and update migration status
 */
export async function performComponentsAutoSync(
  config: LoadConfigResult["config"],
  adapter: CLIDatabaseAdapter,
  componentRegistry: FieldGroupRegistryService,
  syncResult: SyncComponentResult,
  _options: ResolvedDevOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;

  // Field groups that need their table brought up to date: created or updated, and any the
  // configuration still declares that an earlier run recorded failed.
  const componentsToSync = withRecordedFailed(
    [...syncResult.created, ...syncResult.updated],
    await componentRegistry.getAllComponents({ migrationStatus: "failed" }),
    config.fieldGroups,
    syncResult.errors
  );

  if (componentsToSync.length === 0) {
    return;
  }

  logger.newline();
  logger.info(`Auto-syncing ${componentsToSync.length} component table(s)...`);

  // Import the component schema service for generating migration SQL
  const { FieldGroupSchemaService } = await import(
    "../../services/field-groups/field-group-schema-service"
  );
  const dialect = (adapter as unknown as DrizzleAdapter).getCapabilities()
    .dialect;
  const schemaService = new FieldGroupSchemaService(dialect);

  const synced: string[] = [];
  const errors: Array<{ slug: string; error: string }> = [];

  // Cast adapter once for table existence checks
  const drizzleAdapter = adapter as unknown as DrizzleAdapter;

  const serviceLogger: ServiceLogger = {
    info: (msg: string) => logger.debug(msg),
    warn: (msg: string) => logger.warn(msg),
    error: (msg: string) => logger.error(msg),
    debug: (msg: string) => logger.debug(msg),
  };

  for (const slug of componentsToSync) {
    // Get the Component config to get fields
    const componentConfig = config.fieldGroups.find(c => c.slug === slug);
    if (!componentConfig) {
      errors.push({ slug, error: "Component config not found" });
      noteEntityNotSynced(
        "field group",
        slug,
        "its configuration was not found"
      );
      continue;
    }

    // The table the group's registry row names after the sync: its own storage, on whichever
    // naming the site is. Derived again from the slug, it would be the legacy name on a site
    // whose storage moved to the current names.
    const tableName = syncResult.tableNames[slug];
    if (tableName === undefined) {
      errors.push({
        slug,
        error: "Component table name not recorded by the sync",
      });
      noteEntityNotSynced(
        "field group",
        slug,
        "its table name was not recorded by the sync"
      );
      continue;
    }

    try {
      const tableAlreadyExists = await drizzleAdapter.tableExists(tableName);

      if (tableAlreadyExists) {
        // Table exists — add missing columns via the extracted util
        // (F8 PR 1; was SchemaPushService.addMissingColumnsForFields).
        const addedColumns = await addMissingColumnsForFields(
          drizzleAdapter,
          serviceLogger,
          tableName,
          mainTableFields(componentConfig, componentConfig.fields),
          { timestamps: true, builtBy: "fieldGroup" }
        );

        if (addedColumns.length > 0) {
          logger.info(
            `Added columns to ${tableName}: ${addedColumns.join(", ")}`
          );
        }

        await componentRegistry.updateMigrationStatus(slug, "applied");
        synced.push(slug);
        noteEntitySynced("field group", slug);
      } else {
        // Table doesn't exist — create it
        const migrationSQL = schemaService.generateMigrationSQL(
          tableName,
          componentConfig.fields,
          // Translatable columns stay off a main table whose values live in its companion.
          { localized: storesPerLanguage(componentConfig) }
        );

        await executeMigrationStatements(drizzleAdapter, migrationSQL);

        const tableActuallyExists = await drizzleAdapter.tableExists(tableName);

        if (tableActuallyExists) {
          await componentRegistry.updateMigrationStatus(slug, "applied");
          synced.push(slug);
          noteEntitySynced("field group", slug);
          logger.debug(`Created table and set status to 'applied' for ${slug}`);
        } else {
          await componentRegistry.updateMigrationStatus(slug, "failed");
          const missing = `Table creation SQL executed but table '${tableName}' does not exist`;
          errors.push({ slug, error: missing });
          noteEntityNotSynced("field group", slug, missing);
        }
      }
    } catch (error) {
      const errorMsg = describeError(error);
      try {
        await componentRegistry.updateMigrationStatus(slug, "failed");
      } catch {
        // Ignore status update error
      }
      errors.push({ slug, error: errorMsg });
      // For the run's closing error, which ends it with exit code 1 once everything else has run.
      noteEntityNotSynced("field group", slug, error);
    }
  }

  // Display results
  if (synced.length > 0) {
    logger.success(
      `Synced ${synced.length} component table(s): ${synced.join(", ")}`
    );
  }

  if (errors.length > 0) {
    logger.warn(`${errors.length} component auto-sync error(s):`);
    for (const err of errors) {
      logger.item(`${err.slug}: ${err.error}`, 1);
    }
  }
}
