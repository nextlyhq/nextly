/**
 * The database a boot starts on: the adapter, the start structure, the
 * PostgreSQL schema, config field functions and the schema registry.
 */

import { resolve } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import type { PoolConfig } from "@nextlyhq/adapter-drizzle/types";

import type { FieldConfig } from "../../collections/fields/types";
import { loadDialectTables } from "../../database/dialect-tables";
import {
  createAdapterFromEnv,
  validateDatabaseEnv,
} from "../../database/factory";
import {
  mysqlTransactionIsolationFrom,
  showTransactionIsolationWarnings,
  type MysqlTransactionIsolation,
} from "../../database/mysql-transaction-isolation";
import type { SchemaRegistry } from "../../database/schema-registry";
import {
  resolveFieldGroupRegistryName,
  resolveKnownTableColumns,
} from "../../domains/field-groups/storage/resolve-storage-names";
import { storesPerLanguage } from "../../domains/i18n/per-language-storage";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import {
  compileAndPublishExtensionSchema,
  declaresExtensionSchema,
} from "../../domains/schema/extension/publish";
import { registerExtensionTables } from "../../domains/schema/extension/register-tables";
import {
  activePostgresSchema,
  assertAdapterPostgresSchema,
  assertInstallationInConfiguredSchema,
  resolvePostgresSchema,
  setActivePostgresSchema,
} from "../../domains/schema/services/postgres-schema";
import { isProductionStart } from "../../init/production-start";
import { env } from "../../lib/env";
import { useServerCollation } from "../../lib/system-columns";
import type { PluginDefinition } from "../../plugins/plugin-context";
import type { FieldDefinition } from "../../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { consoleLogger } from "../../services/shared";
import type { Logger } from "../../services/shared";
import { replaceFieldFunctions } from "../../shared/lib/field-level-registry";
import { DEFAULT_MIGRATIONS_DIR } from "../../shared/types/migrations-dir-default";
import { container } from "../container";
import {
  compiledForNow,
  compileForStart,
  type StartSchema,
} from "../development-start-hooks";
import { takesDevelopmentStartHold } from "../development-start-schema-lock";
import { loadDynamicTables } from "../load-dynamic-tables";
import { beginStartReads, startRegistryNow } from "../start-reads";

import type {
  NextlyServiceConfig,
  RegisterServicesOptions,
} from "./service-config";

/**
 * Layer 1.5: Compile the extension schema and publish it, with the
 * PostgreSQL schema it is published under.
 *
 * BEFORE `initializeSchemaRegistry`, which runs first-run setup on a fresh
 * database — and first-run pushes a table list, not a diff. An active schema
 * published after it would be too late: the tables would be compiled, owned,
 * and absent from the only push that database ever gets.
 *
 * It is also before every later consumer, all of which read
 * `getActiveExtensionSchema`: the push pipeline's merge, the runtime
 * registry, the migrate refusal and drop protection. None of them can
 * populate it, and until something did, the whole extension surface
 * validated correctly and created nothing.
 */
export async function prepareBootSchema(
  adapter: DrizzleAdapter,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger,
  /** The names an empty database starts its field groups on, as its setup does. */
  newSiteFieldGroupNaming: "legacy" | "current" | undefined
): Promise<{
  schema: ExtensionSchema | undefined;
  /** The schema as it is now, published again if it is another (`compiledForNow`). */
  now(): Promise<ExtensionSchema | undefined>;
}> {
  // The dialect is read defensively because an adapter that cannot report one
  // is a boot that is going to fail regardless, and it must fail at the step
  // that actually needs a database rather than here. Only the CAPABILITY read
  // is guarded: a genuine compile error still throws, because a plugin whose
  // tables silently did not compile is the failure this whole layer exists to
  // prevent.
  const bootDialect = (
    adapter as {
      getCapabilities?: () => { dialect?: "postgresql" | "mysql" | "sqlite" };
    }
  ).getCapabilities?.()?.dialect;

  // Guarded by the same defensive dialect read, so an adapter that cannot
  // report one still fails at the step that needs a database rather than
  // here — which is also after the widget reset, the ordering that reset
  // relies on.
  if (bootDialect === undefined) {
    return { schema: undefined, now: () => Promise.resolve(undefined) };
  }

  publishBootPostgresSchema(adapter, bootDialect, transformedConfig, logger);
  // Before first-run setup and the development push, either of which would
  // build a second, empty installation in a schema the setting was moved to.
  if (bootDialect === "postgresql") {
    await assertInstallationInConfiguredSchema(
      adapter.getDrizzle(),
      activePostgresSchema()
    );
  }

  // Held rather than only published: first-run is reached through a dynamic
  // import, which a bundler may resolve to a second instance of the module
  // holding the active-schema map — so it read an empty map while this call
  // had just filled one. Passing the value makes the boot path independent of
  // how the two modules happen to be resolved.
  // Each field group's stored table, so a contribution to a group attaches to the table the group
  // is in: `fg_<slug>` on a site whose field-group storage was migrated. Read only where a plugin
  // or the app declares an extension schema: with none, the compile below reads no seed, and the
  // three catalog and registry reads would be waits the start makes for nothing.
  const { declaredFieldGroupStorage } = await import(
    "../../domains/field-groups/services/field-group-stored-tables"
  );
  const fieldGroups = declaresExtensionSchema({
    plugins: transformedPlugins,
    config: transformedConfig,
  })
    ? await declaredFieldGroupStorage(
        adapter,
        transformedConfig.fieldGroups,
        newSiteFieldGroupNaming
      )
    : undefined;
  const input = {
    ...(fieldGroups === undefined
      ? {}
      : {
          fieldGroupTables: fieldGroups.tables,
          fieldGroupTypeColumns: fieldGroups.typeColumns,
        }),
    dialect: bootDialect,
    // The transformed list, like everything else from Layer 0b down: a
    // plugin a `setup` transformer added declares tables too, and the
    // development push, `ctx.db`, production migrations and the CLI must all
    // see the same set.
    plugins: transformedPlugins,
    config: transformedConfig,
    // The connected server's limits, so a declared check it will not enforce
    // or an expression index it cannot build is refused at the compile,
    // before the push applies anything.
    server: adapter.getCapabilities(),
    logger,
  };
  // With a collection handed to the Schema Builder as its record has it, in development.
  const publish = async (compiled: StartSchema): Promise<StartSchema> => {
    await compileAndPublishExtensionSchema(input, () =>
      Promise.resolve(compiled.schema)
    );
    return compiled;
  };
  let compiled = await publish(await compileForStart(adapter, input));
  return {
    schema: compiled.schema,
    async now() {
      const current = await compiledForNow(adapter, input, compiled);
      if (current !== compiled) compiled = await publish(current);
      return compiled.schema;
    },
  };
}

/**
 * The PostgreSQL schema, published as soon as the dialect is known because
 * the warning depends on it: MySQL and SQLite have no schema namespace, and
 * a config shared across dialects must not have to branch. Everything
 * downstream — drizzle-kit's introspection filter above all — reads this one
 * answer, so the pipeline cannot compare a namespace the adapter is not
 * writing to.
 *
 * BEFORE `initializeSchemaRegistry` for the same reason as the extension
 * schema: first-run setup introspects to decide what to create, and
 * introspecting `public` while the adapter writes to another schema finds
 * whatever else lives in `public` — another installation's core tables, say
 * — and creates nothing in the schema this installation actually uses.
 */
function publishBootPostgresSchema(
  adapter: DrizzleAdapter,
  bootDialect: "postgresql" | "mysql" | "sqlite",
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): void {
  const postgresSchema = resolvePostgresSchema(
    transformedConfig.db?.postgres?.schema,
    bootDialect,
    message => logger.warn?.(message)
  );
  // Checked rather than reconfigured: an adapter the application passed in
  // is its own object, and one built from the environment was handed this
  // same value, so only a caller-supplied adapter can disagree.
  if (bootDialect === "postgresql") {
    assertAdapterPostgresSchema(
      postgresSchema,
      adapter.getConfiguredSchema?.()
    );
  }
  setActivePostgresSchema(postgresSchema);
}

/** One config entity's fields, as `replaceFieldFunctions` takes them. */
function fieldFunctionSource<
  Kind extends "collection" | "single" | "fieldGroup",
>(
  kind: Kind,
  entity: unknown
): { kind: Kind; slug: string; fields: unknown[] } {
  return {
    kind,
    slug: (entity as { slug?: string }).slug ?? "",
    fields: (entity as { fields?: unknown[] }).fields ?? [],
  };
}

/**
 * The function-bearing half of the live config, installed the same way a
 * reload installs it: one replacement built from the whole config.
 *
 * Outside the resolver gate, deliberately. That gate is about runtime
 * TABLES, and it has a supported failure path where the registry is absent;
 * registering in there meant a caller's `access` rules, hooks, validators
 * and function defaults silently did not exist whenever it took that path.
 * None of this needs a schema registry to be true.
 */
export function installConfigFieldFunctions(
  transformedConfig: NextlyServiceConfig
): void {
  replaceFieldFunctions([
    ...(transformedConfig.collections ?? []).map(entity =>
      fieldFunctionSource("collection", entity)
    ),
    ...(transformedConfig.singles ?? []).map(entity =>
      fieldFunctionSource("single", entity)
    ),
    ...(transformedConfig.fieldGroups ?? []).map(entity =>
      fieldFunctionSource("fieldGroup", entity)
    ),
  ]);
}

export async function resolveAdapter(
  providedAdapter: DrizzleAdapter | undefined,
  logger: Logger,
  /** `db.postgres.schema`, which no environment variable carries. */
  postgresSchema: string | undefined,
  options: {
    /**
     * Whether connecting may create the configured PostgreSQL schema. A
     * production start that does not migrate at start creates none: a missing
     * one is a database `nextly migrate` has not set up, and is refused so.
     */
    createsSchema: boolean;
    /** The pool settings the start asks for, over the environment's. */
    pool?: PoolConfig;
    /**
     * `db.mysql.transactionIsolation`, as the config gives it: checked here,
     * before anything connects, and handed to the adapter built from the
     * environment, which applies it on MySQL.
     */
    mysqlTransactionIsolation?: unknown;
  }
): Promise<DrizzleAdapter> {
  const isolation = mysqlTransactionIsolationFrom(
    options.mysqlTransactionIsolation
  );
  if (providedAdapter) {
    logger.info?.("Using provided database adapter");
    // An adapter handed in was not made by `createAdapter`, which loads its
    // dialect's tables, so they are loaded here before anything reads them.
    await loadDialectTables(providedAdapter.getCapabilities().dialect);
    // Its server names the collation a MySQL slug compares exactly by, as
    // an adapter `createAdapter` makes does (`useServerCollation`).
    useServerCollation(providedAdapter);
    warnOfTransactionIsolation(providedAdapter, logger, isolation, true);
    return providedAdapter;
  }

  logger.info?.("Creating database adapter from environment variables...");

  const validation = validateDatabaseEnv();
  if (!validation.valid) {
    throw new Error(
      `Database configuration error:\n${validation.errors.map(e => `  - ${e}`).join("\n")}`
    );
  }

  // Read-only for the schema alone: on PostgreSQL the connect then looks the
  // schema up rather than creating it. Only there, since the same flag opens
  // a SQLite file read-only.
  const schemaReadOnly =
    !options.createsSchema &&
    postgresSchema !== undefined &&
    env.DB_DIALECT === "postgresql";
  let adapter: DrizzleAdapter;
  try {
    adapter = await createAdapterFromEnv({
      ...(postgresSchema !== undefined
        ? {
            schema: postgresSchema,
            ...(schemaReadOnly ? { readOnly: true } : {}),
          }
        : {}),
      ...(options.pool === undefined ? {} : { pool: options.pool }),
      ...(isolation === undefined ? {} : { transactionIsolation: isolation }),
    });
  } catch (error) {
    if (schemaReadOnly && carriesSqlState(error, INVALID_SCHEMA_NAME)) {
      const { databaseNotSetUp } = await import("../../init/first-run");
      throw databaseNotSetUp(error);
    }
    throw error;
  }
  announceBuiltAdapter(adapter, logger);
  warnOfTransactionIsolation(adapter, logger, isolation, false);
  return adapter;
}

/**
 * Logs the capabilities of the adapter a start built from the environment.
 * Its own function, so the start's choice of adapter reads apart from what
 * it prints about the result.
 */
function announceBuiltAdapter(adapter: DrizzleAdapter, logger: Logger): void {
  const capabilities = adapter.getCapabilities();
  logger.info?.(`Database adapter initialized: ${capabilities.dialect}`);
  logger.info?.(`  - JSONB support: ${capabilities.supportsJsonb ? "✓" : "✗"}`);
  logger.info?.(
    `  - RETURNING support: ${capabilities.supportsReturning ? "✓" : "✗"}`
  );
  logger.info?.(
    `  - Full-text search: ${capabilities.supportsFts ? "✓" : "✗"}`
  );
}

/**
 * Prints, as warnings, what the adapter reports it could not keep about the
 * level its transactions open at, as the adapter wrote it, and where
 * `db.mysql.transactionIsolation` was given but could not apply
 * (`showTransactionIsolationWarnings`). Printed here for each adapter a
 * start uses, provided or built: the adapter reports its warning and logs
 * none of it itself, and one built from the environment, which has no logger,
 * still has it shown. A CLI command prints the same for its own adapter
 * (`createForTarget`), and a start handed that adapter prints none of it
 * again.
 */
function warnOfTransactionIsolation(
  adapter: DrizzleAdapter,
  logger: Logger,
  configured: MysqlTransactionIsolation | undefined,
  provided: boolean
): void {
  showTransactionIsolationWarnings(adapter, configured, provided, warning => {
    logger.warn?.(warning);
  });
}

/** What a start may do to the database's structure. */
export interface StartStructure {
  /** A start in production (`isProductionStart`), not a command's registration. */
  productionStart: boolean;
  /**
   * A production start that runs the migrations at start: `nextly migrate`'s
   * step, which never runs in `next build` (`bootMigrationsEnabled` reads the
   * same setting).
   */
  migratesAtStart: boolean;
  /**
   * Whether this start may create or change structure: any start but a
   * production one, and a production one only through the migrations at start.
   */
  mayDefine: boolean;
  /**
   * A plan-only start (`RegistrationMode`): served as a production start is,
   * with no migrations at start and no schema or review-state write.
   */
  planOnly: boolean;
  /** Whether this start holds the schema lock around its schema writes. */
  takesHold: boolean;
}

/**
 * A production start serves the structure `nextly migrate` made and defines
 * none: no table, column, translation table or PostgreSQL schema. Where the
 * app runs migrations at start, that step is `nextly migrate`'s and may, as the
 * command does; the rest of the start defines none either.
 */
export function startStructureOf(
  config: NextlyServiceConfig,
  options: RegisterServicesOptions
): StartStructure {
  const planOnly = options.mode === "plan-only";
  // A plan-only start serves the stored schema as a production start does.
  const productionStart =
    planOnly || (options.start === true && isProductionStart());
  const migratesAtStart =
    !planOnly &&
    productionStart &&
    config.db?.runMigrationsOnBoot === true &&
    !isNextBuildPhase();
  return {
    productionStart,
    migratesAtStart,
    mayDefine: !productionStart || migratesAtStart,
    planOnly,
    takesHold: !planOnly && takesDevelopmentStartHold(),
  };
}

/**
 * Against a database with no Nextly tables, a production start creates
 * nothing and refuses, naming `nextly migrate` (`assertDatabaseSetUp`): one
 * without migrations at start before anything reads the database, one with
 * them once they have run, which set such a database up unless they failed. In
 * `next build` the build's own refusal answers, naming the build
 * (`refuseUnmigratedDatabaseInBuildPhase`).
 */
export async function refuseDatabaseNotSetUp(
  adapter: DrizzleAdapter,
  structure: StartStructure,
  /** Asked at both points; it answers at the one that applies to this start. */
  at: "before migrations at start" | "after migrations at start"
): Promise<void> {
  if (!structure.productionStart || isNextBuildPhase()) return;
  if ((at === "after migrations at start") !== structure.migratesAtStart) {
    return;
  }
  const { assertDatabaseSetUp } = await import("../../init/first-run");
  await assertDatabaseSetUp(adapter);
}

/** PostgreSQL's code for a schema that does not exist. */
const INVALID_SCHEMA_NAME = "3F000";

/** Whether `error`, or an error it wraps, carries the SQLSTATE `code`. */
function carriesSqlState(error: unknown, code: string): boolean {
  for (let at: unknown = error, hops = 0; hops < 4; hops++) {
    if (typeof at !== "object" || at === null) return false;
    if (Reflect.get(at, "code") === code) return true;
    at = Reflect.get(at, "cause");
  }
  return false;
}

/**
 * Creates the SchemaRegistry with the static system tables and makes it the
 * adapter's table resolver, touching no database.
 *
 * Separate from {@link initializeSchemaRegistry} because the schema lock
 * writes its rows through the resolver: the development start takes the lock
 * after this and before that, so every schema write of the start runs inside
 * it. `undefined` when the registry could not be set up, as
 * `initializeSchemaRegistry` then returns too.
 */
export async function createSchemaRegistry(
  adapter: DrizzleAdapter
): Promise<SchemaRegistry | undefined> {
  try {
    const { SchemaRegistry } = await import("../../database/schema-registry");
    const { getDialectTables } = await import("../../database/index");
    const { getFieldGroupRegistryAliases } = await import(
      "../../domains/field-groups/storage/registry-schemas"
    );
    const dialect = adapter.getCapabilities().dialect;
    const registry = new SchemaRegistry(dialect);

    container.registerSingleton("schemaRegistry", () => registry);

    // Step 1: Register static system tables. The field-group registry is
    // declared under both of its names so a database whose storage migration
    // has run is addressable — the schema registry keys a table by the
    // physical name its Drizzle object carries, so the renamed table has no
    // handle otherwise. Kept out of the push bundle above deliberately.
    registry.registerStaticSchemas({
      ...getDialectTables(dialect),
      ...getFieldGroupRegistryAliases(dialect),
    });
    adapter.setTableResolver(registry);
    return registry;
  } catch {
    // SchemaRegistry setup failed entirely — adapter falls back to
    // executeQuery for basic operations.
    return undefined;
  }
}

/**
 * Whether `adapter`'s database holds no Nextly table (`databaseIsEmpty`), asked once by a start:
 * undefined where the probe could not be made, which first-run setup then makes again and
 * reports.
 */
export async function databaseEmptyAtStart(
  adapter: DrizzleAdapter
): Promise<boolean | undefined> {
  const { databaseIsEmpty } = await import(
    "../../domains/schema/migrate/new-database-naming"
  );
  return databaseIsEmpty(adapter).catch(() => undefined);
}

/**
 * The names an empty database starts its field groups on (`new-database-naming`), or undefined
 * for one already set up, given what the start's probe found (`databaseEmptyAtStart`). A probe
 * that failed refuses nothing: first-run setup makes the same probe and reports it, and takes the
 * history's names where it answers there.
 */
export async function newSiteNamingAtStart(
  empty: boolean | undefined,
  projectRoot: string,
  config: { db?: { migrationsDir?: string } }
): Promise<"legacy" | "current" | undefined> {
  if (empty === false) return undefined;
  const { emptyDatabaseFieldGroupNaming } = await import(
    "../../domains/schema/migrate/new-database-naming"
  );
  const naming = emptyDatabaseFieldGroupNaming(
    resolve(projectRoot, config.db?.migrationsDir ?? DEFAULT_MIGRATIONS_DIR)
  );
  return empty === true ? naming : naming.catch(() => undefined);
}

/**
 * Completes the SchemaRegistry {@link createSchemaRegistry} set up with the
 * dynamic collections/singles/components, so that Drizzle CRUD queries work
 * for every table in every adapter context (CLI + API routes), running
 * first-run setup on a new database first.
 *
 * Static tables come from compile-time Drizzle schema definitions.
 * Dynamic tables come from the `dynamic_collections`, `dynamic_singles`,
 * and `dynamic_components` DB tables and are generated at runtime.
 */
export async function initializeSchemaRegistry(
  adapter: DrizzleAdapter,
  registry: SchemaRegistry | undefined,
  extensionSchema: ExtensionSchema | undefined,
  /** What the configuration declares, so an entity removed from code is told apart. */
  declared: Pick<NextlyServiceConfig, "collections" | "singles">,
  options: {
    /**
     * Told, where given, whether every definition registered: every registry
     * read and every row loaded (`loadDynamicTables`' failures), the field
     * group registry found, and every field group's discriminator read. Only
     * a complete load may be recorded as the one the start served
     * (`definitionsLoaded`); a partial one is left for the first follow to
     * load again.
     */
    completeness?: { complete: boolean };
    /**
     * Whether a translated entity's missing translation table is created. A
     * production start creates none: the entity is registered as it is, and
     * its reads and writes say the table is not ready.
     */
    createMissingCompanions: boolean;
    /**
     * The names a new database's field-group storage starts on, where this
     * start sets one up (`ensureFirstRunSetup`). Absent, the current names.
     */
    newSiteFieldGroupNaming?: "legacy" | "current";
    /**
     * Whether this start adds what an existing database lacks of Nextly's own
     * tables (`ensureFirstRunSetup`). Absent, it adds nothing.
     */
    updateCoreTables?: boolean;
  }
): Promise<SchemaRegistry | undefined> {
  if (registry === undefined) return undefined;
  // Every load below that falls short says so, for `options.completeness`.
  const incomplete = (): void => {
    if (options.completeness) options.completeness.complete = false;
  };
  const noteLoad = (loaded: { failures: readonly unknown[] }): void => {
    if (loaded.failures.length > 0) incomplete();
  };
  try {
    const { declaredSlugsOf } = await import(
      "../../domains/dynamic-collections/services/removed-from-code"
    );
    const dialect = adapter.getCapabilities().dialect;

    // Step 1.5 (F8 PR 6): first-run static-table push. Probes for
    // `nextly_migration_journal` and, if missing, creates the static
    // schema via freshPushSchema. Must run BEFORE Step 2's
    // loadDynamicTables — that step queries `dynamic_collections`
    // which doesn't exist on a brand-new DB. Failure-safe (logs but
    // doesn't throw); see init/first-run.ts.
    try {
      const { ensureFirstRunSetup, firstStartSchemaLock } = await import(
        "../../init/first-run"
      );
      // initializeSchemaRegistry doesn't have resolvedLogger in scope;
      // console is the right fallback because first-run is a one-time
      // user-visible event and the boot logger wiring isn't done yet.
      const firstRun = await ensureFirstRunSetup({
        adapter,
        extensionSchema,
        logger: consoleLogger,
        // Several processes may start on the same new database at once.
        holdSchemaLock: firstStartSchemaLock(adapter, consoleLogger),
        // The configuration's Singles, plugins' folded in, whose tables the
        // start's check compares for a column an earlier release named with a
        // leading underscore.
        declaredSingles: declared.singles,
        updateCoreTables: options.updateCoreTables === true,
        ...(options.newSiteFieldGroupNaming === undefined
          ? {}
          : { newSiteFieldGroupNaming: options.newSiteFieldGroupNaming }),
      });
      // A start that set a new database up changed what the start's shared
      // reads found: they are read again.
      if (firstRun.ranSetup && startRegistryNow() !== undefined) {
        beginStartReads(adapter);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      consoleLogger.warn(
        `[registerServices] First-run setup helper crashed: ${msg}. Continuing.`
      );
    }

    // Step 2: Dynamic collections. Main table and, for a localized one, its
    // `_locales` companion — one registration through the shared registrar, so
    // singles below and the boot-time reload cannot register a different half.
    noteLoad(
      await loadDynamicTables(
        adapter,
        "dynamic_collections",
        async (tableName, fields, hasStatus, localized, builderOwned) => {
          const { registerDynamicEntitySchema } = await import(
            "../../domains/schema/services/register-dynamic-entity"
          );
          await registerDynamicEntitySchema({
            adapter,
            registry,
            dialect,
            kind: "collection",
            tableName,
            fields: fields as FieldDefinition[],
            status: hasStatus === true,
            localized,
            builderOwned,
            createMissingCompanion: options.createMissingCompanions,
          });
        },
        // A collection removed from code is registered only while its tables
        // stand, so this boot does not create its dropped translation table.
        // A production start takes the rows from its one reading of them.
        {
          declaredSlugs: declaredSlugsOf(declared.collections),
          registry: startRegistryNow(),
        }
      )
    );

    // Step 3: Dynamic singles — the same registration as collections above,
    // asked about a different owner.
    noteLoad(
      await loadDynamicTables(
        adapter,
        "dynamic_singles",
        async (tableName, fields, hasStatus, localized, builderOwned) => {
          const { registerDynamicEntitySchema } = await import(
            "../../domains/schema/services/register-dynamic-entity"
          );
          await registerDynamicEntitySchema({
            adapter,
            registry,
            dialect,
            kind: "single",
            tableName,
            fields: fields as FieldDefinition[],
            status: hasStatus === true,
            localized,
            builderOwned,
            createMissingCompanion: options.createMissingCompanions,
          });
        },
        // The same rule for a Single removed from code.
        {
          declaredSlugs: declaredSlugsOf(declared.singles),
          registry: startRegistryNow(),
        }
      )
    );

    // Step 3.5: Plugin and app extension tables. Without this they reached
    // the registry only on an HMR reload, so after a plain boot no extension
    // table was part of the relations config and `ctx.db.query.<table>` was
    // undefined. The reload re-registers through the same function.
    registerExtensionTables(registry, extensionSchema);

    // Step 4: Dynamic components (comp_* tables). Components have no status
    // column, but a localized component omits its translatable columns from the
    // main comp_ table and registers/creates its companion `comp_<slug>_locales`.
    // 🔴 Resolved, not assumed. `loadDynamicTables` swallows a failed read as
    // the fresh-database case, so addressing a renamed registry by its legacy
    // name does not raise — it registers nothing, and every field-group table
    // is unaddressable until someone notices reads returning empty.
    // Collected first, registered second. `introspectLiveSnapshot` issues
    // separate column and index catalog queries — plus the identifier-case
    // query on MySQL — so resolving inside the per-row callback would cost two
    // or three metadata round trips PER field group at every boot. One pass
    // over the rows makes it one batch for the whole set, which is what
    // `registerComponentSchemas` already does.
    const loadedFieldGroups: Array<{
      tableName: string;
      fields: FieldConfig[];
      localized: boolean;
      /** Ownership as the registry reported it; `undefined` where it is too old to say. */
      builderOwned: boolean | undefined;
    }> = [];
    // Resolved inside the same best-effort boundary as the load it feeds. An
    // `await` in the argument position rejects BEFORE `loadDynamicTables`
    // enters its own `try`, so a transient catalog failure would escape to
    // `initializeSchemaRegistry`'s outer catch — which returns `undefined` and
    // skips config-table registration entirely, discarding a registry that was
    // otherwise fine.
    const fieldGroupRegistry = await resolveFieldGroupRegistryName(
      adapter
    ).catch(() => undefined);
    if (fieldGroupRegistry === undefined) incomplete();
    noteLoad(
      await loadDynamicTables(
        adapter,
        fieldGroupRegistry ?? STORAGE_FORMAT.registryTable,
        (tableName, fields, _hasStatus, localized, builderOwned) => {
          loadedFieldGroups.push({
            tableName,
            fields: fields as FieldConfig[],
            localized,
            builderOwned,
          });
          return Promise.resolve();
        },
        { registry: startRegistryNow() }
      )
    );
    // Resolved per table even though it is one query: the migration renames the
    // registry last, and a table an author named itself keeps its own name
    // while its column still moves, so the two generations can be mixed across
    // the very set being registered here.
    // Never rejects, so this cannot reach `initializeSchemaRegistry`'s outer
    // catch — which returns `undefined` and skips config-table registration
    // entirely, discarding a boot that was otherwise fine over one metadata
    // probe. A table it could not speak for is absent from the map.
    // With each table's columns, read by the same catalog listing, so a field inside a group with
    // no name whose column the table lacks yet is left out of its runtime table
    // (`RuntimeSchemaOptions.heldColumns`).
    const fieldGroupTableColumns = await resolveKnownTableColumns(
      adapter,
      loadedFieldGroups.map(entry => entry.tableName)
    );
    for (const {
      tableName,
      fields,
      localized,
      builderOwned,
    } of loadedFieldGroups) {
      const held = fieldGroupTableColumns.get(tableName);
      const typeColumn = held?.typeColumn;
      if (typeColumn === undefined) {
        // 🔴 Left unregistered rather than registered on a guess.
        //
        // Both outcomes break this group's reads and writes until the next
        // boot, so the choice is only in how. A guessed discriminator fails
        // inside SQL, naming a column nobody wrote, and a dynamic-zone write
        // would be aiming at that column; an absent registration fails as an
        // unknown table, which says what actually happened. The same policy
        // `loadDynamicTables` already applies to a row it cannot turn into a
        // schema.
        consoleLogger.warn(
          `[Nextly schema] Could not read the discriminator column of ` +
            `'${tableName}'; leaving it unregistered rather than addressing ` +
            `it by a name that was not verified. Field-group reads and writes ` +
            `for it will fail until the next start.`
        );
        incomplete();
        continue;
      }
      const { FieldGroupSchemaService } = await import(
        "../../services/field-groups/field-group-schema-service"
      );
      const compSchemaService = new FieldGroupSchemaService(dialect);
      // Where the component's translatable columns live, for its table and its companion alike.
      const perLanguage = storesPerLanguage({ localized });
      const runtimeTable = compSchemaService.generateRuntimeSchema(
        tableName,
        fields,
        { localized: perLanguage, typeColumn, heldColumns: held?.columns }
      );
      registry.registerDynamicSchema(tableName, runtimeTable);
      if (perLanguage) {
        if (options.createMissingCompanions) {
          // The one making of a field group's translation table, which the
          // reload after the migrations at start asks of too.
          const { ensureFieldGroupCompanion } = await import(
            "../../init/field-group-companions"
          );
          await ensureFieldGroupCompanion(adapter, {
            tableName,
            fields,
            builderOwned,
            dialect,
          });
        }
        const { buildCompanionRuntimeTable } = await import(
          "../../domains/i18n/runtime/companion-registration"
        );
        const companion = buildCompanionRuntimeTable({
          slug: tableName,
          tableName,
          fields: fields as { name: string; type: string }[],
          dialect,
          localized: true,
          status: false,
        });
        if (companion) {
          registry.registerDynamicSchema(
            companion.companionTableName,
            companion.table
          );
        }
      }
    }

    return registry;
  } catch {
    // SchemaRegistry setup failed entirely — adapter falls back to
    // executeQuery for basic operations.
    return undefined;
  }
}
