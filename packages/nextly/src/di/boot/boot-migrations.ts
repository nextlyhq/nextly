/**
 * Migrations at boot and the checks around them: the journal, the ledger,
 * schema versions, plugin install states, relations, stored codes and the
 * storage layout.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";

import type { SchemaRegistry } from "../../database/schema-registry";
import { resealPrincipalDigestKeyAtBoot } from "../../domains/audit/erase-principal";
import { resealQueuedMessagesAtBoot } from "../../domains/email/queued-send";
import type { MetaService } from "../../domains/meta";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import type { ConsentRefusal } from "../../domains/schema/ownership/schema-version-check";
import { listTablesAtStart } from "../../domains/schema/pipeline/diff/start-catalog-scope";
import { NextlyError } from "../../errors/nextly-error";
import {
  bootApplyEnabled,
  checkRelationsBeforePlugins,
  unchangedSinceLastStart,
} from "../../init/boot-apply";
import type { RunProdMigrationsArgs } from "../../init/prod-migrations";
import { resealPluginDigestKeys } from "../../plugins/security/keyed-digest";
import { installTagExpiryLedger } from "../../runtime/cache/ledger-wiring";
import type { Logger } from "../../services/shared";
import type { DatabaseInstance } from "../../types/database-operations";
import { container } from "../container";
import {
  declaredLaidOutEntitiesAsStored,
  readLayoutScanEntities,
} from "../layout-scan-entities";
// Looking a service up needs only the container, so it lives apart from
// this file and its every registration.
import { getService } from "../service-access";
import { runStartStepsTogether, startRegistryNow } from "../start-reads";

import type { DeferredExtends } from "./boot-config";
import type { StartStructure } from "./boot-schema";
import type { NextlyServiceConfig } from "./service-config";

/**
 * Register the migration journal, or log why it could not be, leaving the
 * pipeline on its no-op journal.
 */
export async function registerMigrationJournal(
  adapter: DrizzleAdapter,
  logger: Logger
): Promise<void> {
  try {
    const dialect = adapter.getCapabilities().dialect;
    const { DrizzleMigrationJournal } = await import(
      "../../domains/schema/journal/migration-journal"
    );
    const journal = new DrizzleMigrationJournal({
      db: adapter.getDrizzle(),
      dialect,
      logger,
    });
    container.registerSingleton("migrationJournal", () => journal);
  } catch (err) {
    // Journal init failure is non-fatal — pipeline falls back to noop.
    logger.warn?.(
      `[registerServices] Failed to register MigrationJournal: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Record which plugins take part in keeping public addresses unique, against
 * the set the last start ran with: written only when it changed, from the
 * meta rows this start has read already. A lifecycle command's boot starts
 * only the plugin it installs or uninstalls, so it records nothing.
 */
export async function recordBootParticipation(
  adapter: DrizzleAdapter,
  metaService: MetaService,
  storedMeta: () => Promise<Record<string, unknown>>,
  logger: Logger
): Promise<void> {
  const { isLifecycleCommandBoot } = await import(
    "../../domains/schema/ownership/plugin-lifecycle-state"
  );
  if (isLifecycleCommandBoot()) return;
  const { PARTICIPATION_META_KEY, recordStartParticipation } = await import(
    "../../domains/public-addresses/participation"
  );
  await recordStartParticipation(
    adapter,
    metaService,
    (await storedMeta())[PARTICIPATION_META_KEY],
    logger
  );
}

/**
 * In `next build`, refuse a database with no Nextly tables.
 *
 * The build sets up nothing: a database with no Nextly tables is one the
 * deploy has not migrated, and the build refuses, naming the command, rather
 * than creating the schema in a database other deployments may share. Before
 * any schema work, so nothing reads or writes first.
 */
export async function refuseUnmigratedDatabaseInBuildPhase(
  adapter: DrizzleAdapter
): Promise<void> {
  if (!isNextBuildPhase()) return;
  const { refuseUnmigratedDatabaseInBuild } = await import(
    "../../init/first-run"
  );
  await refuseUnmigratedDatabaseInBuild(adapter);
}

/**
 * Seal again, under the current secret, the keys sealed under one since
 * rotated: the key naming deleted plugin-defined people, held queued messages
 * and every plugin digest key stored, a removed plugin's included. The retired
 * secret can then go once the app has started with both, a message outlives
 * any number of rotations, and a digest stored beside a plugin's records
 * matches for as long as they are kept.
 *
 * Not in `next build`: no plugin needs these to start, the first start after
 * the build still has the retired secret to open them, and the build writes
 * nothing but a plugin's own settings seal.
 */
export async function resealKeysUnderCurrentSecret(
  adapter: DrizzleAdapter,
  secrets: string[],
  /** The meta rows, read once for every key kept there. */
  storedMeta: () => Promise<Record<string, unknown>>
): Promise<void> {
  if (isNextBuildPhase()) return;
  const metaService = getService("metaService");
  // Three independent sets of rows, resealed together; the locked transaction
  // of the principal key only when it needs resealing.
  await runStartStepsTogether(adapter.getCapabilities().dialect, [
    () => resealPrincipalDigestKeyAtBoot(adapter, secrets, storedMeta),
    () => resealQueuedMessagesAtBoot(adapter, secrets),
    () =>
      resealPluginDigestKeys(
        {
          getAll: storedMeta,
          compareAndSet: metaService.compareAndSet.bind(metaService),
        },
        secrets
      ),
  ]);
}

/**
 * Run `work` with this start's registrations (its adapter and its schema
 * registry) set aside, as `nextly migrate` runs with none. The run lends the
 * services a write reaches, bound to its own transaction where it opens one,
 * and a lent service never replaces a registration already there: with the
 * start's adapter in the container, a first run's permissions and grants
 * would go through the pool, outside the transaction that writes the registry
 * rows and the record, and wait behind its locks. Put back afterwards,
 * whatever `work` did, so a refusal still releases the adapter.
 */
export async function withStartRegistrationsSetAside<T>(
  work: () => Promise<T>
): Promise<T> {
  const setAside = container.detach();
  try {
    return await work();
  } finally {
    container.restore(setAside);
  }
}

/** Where in a start the cache tag expiry ledger is published. */
type LedgerPublication =
  | "before the schema reads"
  | "after migrations at start";

/**
 * Where this start publishes the ledger: after the migrations at start where
 * the app opts into them, as they record their own expiries; before the
 * schema reads otherwise, as nothing before the registry is read can expire a
 * tag then.
 */
export function ledgerPublicationOf(
  structure: StartStructure,
  config: NextlyServiceConfig
): LedgerPublication {
  return structure.migratesAtStart || config.db?.runMigrationsOnBoot === true
    ? "after migrations at start"
    : "before the schema reads";
}

/** Publishes `adapter`'s ledger when `at` is where this start publishes it. */
export function publishLedgerIfAt(
  at: LedgerPublication,
  publication: LedgerPublication,
  adapter: DrizzleAdapter
): void {
  if (at === publication) installTagExpiryLedger(adapter);
}

/**
 * The migrations at start: pending migrations, BEFORE the start reads the
 * registry and before any plugin initialises.
 *
 * Pending migrations apply before `initializePlugins`, so a plugin's `init`
 * and `onReady` never query a table, or a core column, that no migration has
 * created yet; and before the registry is loaded, so the start registers what
 * they wrote and has nothing to load again.
 *
 * When `runMigrationsOnBoot` is off (the default) this is a no-op, and the
 * CLI remains the recommended path.
 */
export async function runBootMigrations(
  config: NextlyServiceConfig,
  transformedConfig: NextlyServiceConfig,
  deferredExtends: DeferredExtends,
  deps: Pick<
    RunProdMigrationsArgs,
    "adapter" | "tableRegistry" | "logger" | "onDataLossRefusal"
  >
): Promise<boolean> {
  // `next build` runs no migration, whatever the setting: the build may point
  // at a database other deployments share, and the deploy's own `nextly
  // migrate`, or the first start with migrations at start, migrates it.
  if (isNextBuildPhase()) return false;
  const { runProdMigrationsIfEnabled } = await import(
    "../../init/prod-migrations"
  );
  if (!config.db) return false;
  // The raw `db` block with the schema this boot actually runs; see
  // `bootMigrationsArgs` for why the two come from different configs. Answers whether the
  // migrations applied, so the start can do the deploy step's other work as well.
  return await runProdMigrationsIfEnabled(
    bootMigrationsArgs(config.db, transformedConfig, deferredExtends, deps)
  );
}

/**
 * Layer 6.6: the database's schema version against the build's, in
 * production only.
 *
 * One read of the stored version (`reportSchemaVersionAtStart`), and a
 * warning where the database is behind the build, naming `nextly migrate`,
 * or a note where it is ahead. Nothing is written and nothing refused: the
 * app serves whichever way they stand. A development start reaches its schema
 * through the Builder and the code-first sync as they change, and compares
 * nothing here.
 */
export async function reportStartSchemaVersion(
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger
): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  const [
    { reportSchemaVersionAtStart },
    { buildSchemaVersion },
    { latestStoredSchemaVersion },
  ] = await Promise.all([
    import("../../domains/schema/schema-version"),
    import("../../domains/schema/build-schema-version"),
    import("../../domains/schema/stored-schema-seq"),
  ]);
  await reportSchemaVersionAtStart({
    db: adapterDrizzleDb,
    dialect: adapter.dialect,
    build: buildSchemaVersion(),
    // The start read the version just before it loaded its definitions, and read it again where
    // boot migrations stored a new one; that newest reading is compared, not a second read of the
    // same row. A change this process marked since it is not in it, so then the row is read here.
    stored: latestStoredSchemaVersion(adapter),
    logger: {
      warn: message => logger.warn(message),
      info: message => logger.info(message),
    },
  });
}

/**
 * Layer 6.75: schemaVersion gate, BEFORE any plugin initialises.
 *
 * A plugin whose code expects a schema the database has not applied would
 * fail its first query, far from any mention of migrations — so the boot
 * refuses here, naming the command that fixes it. Production refuses;
 * development logs, because dev push reconciles the schema on every reload
 * and a behind state there resolves itself moments later. On a database this
 * start set up, nothing is judged in development: no plugin can have applied a
 * module yet, and the schema apply that follows applies them all.
 */
export async function assertBootPluginSchemaVersions(
  transformedConfig: NextlyServiceConfig,
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger,
  consentRefusal: ConsentRefusal | undefined,
  /** Whether this start found the database empty and set it up itself (`init/new-database-at-start`). */
  newDatabase: boolean
): Promise<void> {
  const plugins = transformedConfig.plugins ?? [];
  if (plugins.length === 0) return;
  const { SchemaEventsRepository } = await import(
    "../../domains/schema/events/schema-events-repository"
  );
  const { assertPluginSchemaVersionsUsable } = await import(
    "../../domains/schema/ownership/schema-version-check"
  );
  const { isLifecycleCommandBoot } = await import(
    "../../domains/schema/ownership/plugin-lifecycle-state"
  );
  // A lifecycle command's boot runs a plugin's hook while its uninstall is
  // leaving the version it declares, so the version is not judged there.
  if (isLifecycleCommandBoot()) return;
  // Read from the migration ledger, which every install that has run a
  // migration has: a plugin whose modules only change data owns no table
  // and so has no owner row to carry its version.
  await assertPluginSchemaVersionsUsable({
    plugins: plugins.map(plugin => ({
      name: plugin.name,
      schemaVersion: plugin.schemaVersion,
      migrations: plugin.contributes?.schema?.migrations ?? [],
    })),
    readLedger: () =>
      new SchemaEventsRepository(
        adapterDrizzleDb,
        adapter.dialect
      ).listFileApplies(),
    ledgerExists: () => adapter.tableExists("nextly_schema_events"),
    production: process.env.NODE_ENV === "production",
    // On a database this start set up, its development schema apply, which
    // runs after this, applies every plugin's modules: none can be behind of
    // anything before it has.
    modulesApplyAfterThisCheck: newDatabase && bootApplyEnabled(),
    warn: m => logger.warn?.(m),
    // Where this start's migrations were refused for the data-loss consent,
    // a plugin behind is behind for that, and its refusal says so.
    ...(consentRefusal === undefined ? {} : { consentRefusal }),
  });
}

/**
 * Layer 6.4: install state, BEFORE the Builder reconcile, the code-first sync,
 * boot migrations and any plugin initialises.
 *
 * A configured plugin `nextly plugins install` has not recorded is refused in
 * production, and warned about in a development start that applies no schema
 * of its own (one that does needs no install to run); one uninstalled, or whose
 * uninstall stopped part way, is refused everywhere
 * (`plugin-install-gate.ts`). Before the migrations, so a boot that refuses
 * a plugin never applies its modules first, and a half-uninstalled plugin's
 * rolled-back modules are not applied again under it. A plugin whose schema
 * prefix differs from the one its recorded tables were created under is
 * refused here too, everywhere (`plugin-prefix-check.ts`).
 *
 * Skipped in the boot a lifecycle command makes to run a plugin's hook, which
 * runs mid-install or mid-uninstall by design.
 */
export async function assertBootPluginInstallStates(
  transformedConfig: NextlyServiceConfig,
  adapter: DrizzleAdapter,
  adapterDrizzleDb: DatabaseInstance,
  logger: Logger,
  bootExtensionSchema: ExtensionSchema | undefined,
  /**
   * Which of its two places in the start asks. It judges once: inside the
   * development start's schema-lock hold where that hold is taken, so it reads
   * the plugins' states after any install or uninstall holding the lock has
   * finished; before the hold otherwise, which is wherever the migrations at
   * start can run, so it judges before them.
   */
  where: "before the hold" | "inside the hold",
  /** Whether this start takes the development hold (`StartStructure.takesHold`). */
  takesHold: boolean
): Promise<void> {
  if ((where === "inside the hold") !== takesHold) return;
  const plugins = transformedConfig.plugins ?? [];
  if (plugins.length === 0) return;
  const [
    { SchemaEventsRepository },
    { SchemaOwnersRepository, schemaOwnersTableExists },
    { assertBootPluginsInstalled },
    { isLifecycleCommandBoot },
  ] = await Promise.all([
    import("../../domains/schema/events/schema-events-repository"),
    import("../../domains/schema/ownership/schema-owners-repository"),
    import("../../domains/schema/ownership/plugin-install-gate"),
    import("../../domains/schema/ownership/plugin-lifecycle-state"),
  ]);
  if (isLifecycleCommandBoot()) return;
  await assertBootPluginsInstalled({
    plugins,
    readLifecycleEvents: () =>
      new SchemaEventsRepository(
        adapterDrizzleDb,
        adapter.dialect
      ).listPluginLifecycle(),
    ledgerExists: () => adapter.tableExists("nextly_schema_events"),
    readOwners: () =>
      new SchemaOwnersRepository(adapterDrizzleDb, adapter.dialect).read(),
    registryExists: () => schemaOwnersTableExists(adapter),
    production: process.env.NODE_ENV === "production",
    // A development start whose schema apply is on creates the plugins'
    // tables and applies their modules itself, so it names no install to run.
    schemaAppliedAtStart: bootApplyEnabled(),
    warn: m => logger.warn?.(m),
  });
  // A plugin whose prefix moved since its tables were created, refused here
  // for the same reason: before the migrations and the development push,
  // either of which would create its tables again under the new names.
  const { assertPluginPrefixesKeptIn } = await import(
    "../../domains/schema/ownership/plugin-prefix-check"
  );
  await assertPluginPrefixesKeptIn({
    prefixes: bootExtensionSchema?.pluginPrefixes,
    db: adapterDrizzleDb,
    dialect: adapter.dialect,
    adapter,
  });
}

/**
 * Layer 6.9: Extension tables (development), BEFORE plugins init.
 *
 * The development counterpart of the migrations before it. On an existing
 * database a newly added or upgraded plugin's tables have nothing to
 * reconcile them until the development push, which runs only after
 * registration returns — after the plugin's `init()`. Missing tables are
 * created, and existing ones gain the columns, indexes and constraints that
 * need no decision; anything that does stays with the push. Gated by
 * `bootApplyEnabled`, the same predicate as that push, so this applies
 * only what it would, earlier; production reaches the same shapes through
 * migrations instead.
 *
 * After the schema-version gate, so a production boot that refuses a plugin
 * whose schema is behind changes nothing first.
 */
export async function prepareExtensionTablesForInit(
  adapter: DrizzleAdapter,
  logger: Logger,
  bootExtensionSchema: ExtensionSchema | undefined,
  structure: Pick<StartStructure, "planOnly">
): Promise<void> {
  // A plan-only start creates no table, a plugin's extension tables included.
  if (structure.planOnly || !bootApplyEnabled()) return;
  const { isLifecycleCommandBoot } = await import(
    "../../domains/schema/ownership/plugin-lifecycle-state"
  );
  // Not in a lifecycle command's boot: a resumed uninstall would otherwise
  // recreate the extension tables it has already removed.
  if (isLifecycleCommandBoot()) return;
  const { prepareExtensionTablesBeforeInit } = await import(
    "../../init/first-run"
  );
  await prepareExtensionTablesBeforeInit({
    adapter,
    logger: {
      info: m => logger.info?.(m),
      warn: m => logger.warn?.(m),
      error: m => logger.error?.(m),
    },
    extensionSchema: bootExtensionSchema,
  });
}

/**
 * Layer 6.95: extension tables' foreign keys to code-first tables, before any
 * plugin initialises.
 *
 * First-run creates the extension tables before any code-first table exists,
 * and the apply that creates the code-first tables adds these keys. Asked
 * after every step that could still add one — that apply, boot migrations, and
 * in development the reconcile just above — and before anything uses the
 * tables, so a key that is still missing stops the boot rather than letting
 * the table accept rows pointing at nothing. See
 * `assertForeignKeysToCodeFirstTables` for what is asked, and why on every
 * boot.
 */
export async function checkForeignKeysToCodeFirstTables(
  adapter: DrizzleAdapter,
  bootExtensionSchema: ExtensionSchema | undefined
): Promise<void> {
  if (bootExtensionSchema === undefined) return;
  const { assertForeignKeysToCodeFirstTables } = await import(
    "../../init/first-run"
  );
  await assertForeignKeysToCodeFirstTables({
    adapter,
    specs: bootExtensionSchema.specs,
    codeFirstTables: bootExtensionSchema.codeFirstTables,
  });
}

/**
 * Layer 6.96: every relation a declared table names resolves, before any
 * plugin initialises.
 *
 * The registry otherwise assembles relations on the first `db.query`, so a
 * relation naming a table or column that does not exist surfaced there, as an
 * internal error that took every relational query down with it. By now every
 * table is registered: Builder-made ones on the registry's first load,
 * extension tables and field groups beside them, code-first ones by their
 * sync, and what boot migrations created by their reload. So a relation to a
 * Builder-made collection resolves, and a misspelled one stops the boot,
 * naming each.
 *
 * When the development boot apply runs, it is reported instead: a Builder-made
 * table arriving through a migration is registered only by that apply, after
 * this returns, and the apply asks again (`runBootTimeApplyIfDev`). The
 * relations that resolve are kept either way, so a plugin's `init` can query
 * them. See `checkRelationsBeforePlugins`.
 */
export function assertBootRelationsResolve(
  schemaRegistry: SchemaRegistry | undefined,
  logger: Logger
): void {
  checkRelationsBeforePlugins(schemaRegistry, {
    refuse: !bootApplyEnabled(),
    warn: message => logger.warn?.(message),
  });
}

/**
 * What boot-time migrations are handed: the RAW run settings and the EFFECTIVE
 * schema.
 *
 * - Whether to migrate on boot, where the migration files are and how long the
 *   lock may be held come from the untransformed `db` block: whether a process
 *   migrates on boot is a deployment decision, not one a plugin's `setup`
 *   transformer makes.
 * - Everything compiled and applied comes from the configuration the rest of
 *   this boot runs: the `db` block's schema hooks as the transformers left
 *   them (the same block `compileAndPublishExtensionSchema` compiled at boot),
 *   the plugin list after `setup` transformers (re-resolved), the collections,
 *   singles and field groups after plugin contributions were folded in, and
 *   the extends deferred to Builder entities. The schema-version gate that
 *   follows reads the same transformed list, and `nextly migrate` applies the
 *   same set: the CLI's config loader runs the same transformers and fold.
 * - The access, the translation tables and the user fields are written for
 *   that same configuration, whole (`served`), as the container's `config`
 *   service will hold it: the migrations run before it is registered.
 */
function bootMigrationsArgs(
  rawDb: NonNullable<NextlyServiceConfig["db"]>,
  effective: NextlyServiceConfig,
  deferredExtends: readonly unknown[],
  deps: Pick<
    RunProdMigrationsArgs,
    "adapter" | "tableRegistry" | "logger" | "onDataLossRefusal"
  >
): RunProdMigrationsArgs {
  return {
    config: {
      db: {
        ...(effective.db ?? rawDb),
        runMigrationsOnBoot: rawDb.runMigrationsOnBoot,
        migrationsDir: rawDb.migrationsDir,
        migrateLockTtlSeconds: rawDb.migrateLockTtlSeconds,
      },
      collections: effective.collections ?? [],
      singles: effective.singles ?? [],
      fieldGroups: effective.fieldGroups ?? [],
      plugins: effective.plugins ?? [],
    },
    served: effective,
    deferredExtends,
    ...deps,
  };
}

/**
 * Of `entities`, those the layout refusal could find laid out the other way, for it to read.
 *
 * On SQLite each table's columns take a statement of their own to read, where PostgreSQL and MySQL
 * read every table's at once. With the setting off, the refusal can only find an entity whose
 * per-language table exists, so on SQLite the entities are first narrowed to those, from one
 * listing of the tables: a start then sends the same number of statements however many entities
 * the site has. With the setting on, any entity's main table may still hold the columns, so every
 * entity is read.
 */
async function entitiesTheLayoutCanRefuse<T extends { tableName: string }>(
  adapter: DrizzleAdapter,
  entities: T[],
  perLanguage: boolean
): Promise<T[]> {
  if (perLanguage || adapter.getCapabilities().dialect !== "sqlite") {
    return entities;
  }
  // SQLite compares table names without regard to case.
  const tables = new Set(
    (await listTablesAtStart(adapter)).map(name => name.toLowerCase())
  );
  return entities.filter(entity =>
    tables.has(`${entity.tableName}_locales`.toLowerCase())
  );
}

/**
 * For each configured code the configuration writes the earlier way, a warning naming the code it
 * is read as; and a refusal while the database still stores rows under an older spelling of a
 * configured language, since the site would read that language under the standard code and find
 * nothing. `nextly migrate` moves them. The older spellings are found from the rows as well as the
 * configuration, so a configuration already corrected to the standard code is still refused.
 *
 * The scan reads every translation table, so a start that finds nothing records it in `nextly_meta`
 * for the languages it was configured with (`OLDER_CODES_CHECKED_KEY`), and a later start with the
 * same languages does not scan again. Recording is an optimisation: a database it cannot be written
 * to is scanned at each start instead.
 */
export async function refuseOlderCodesStillStored(
  adapter: DrizzleAdapter,
  config: NextlyServiceConfig,
  logger: Logger
): Promise<void> {
  const olderCodes = config.localization?.olderCodes ?? [];
  for (const { from, to } of olderCodes) {
    logger.warn(
      `localization names the language "${from}", which is read as "${to}". Write "${to}" in the ` +
        `configuration: the older spelling is accepted for one release.`
    );
  }
  const codes = (config.localization?.locales ?? []).map(locale =>
    typeof locale === "string" ? locale : locale.code
  );
  const {
    OLDER_CODES_CHECKED_KEY,
    olderCodesCheckedFor,
    olderSpellingsOf,
    storedOlderSpellings,
    tablesHoldingCode,
  } = await import("../../domains/i18n/older-codes");
  // An older spelling is the underscore form of a configured code with a part after its language
  // (`olderSpellingsOf`, which the scan matches stored codes against). Where no configured code
  // has one, and the configuration names no older spelling, no row can be under one: nothing is
  // scanned for and nothing recorded, so the start reads and writes no `nextly_meta` row for it.
  if (olderCodes.length === 0 && olderSpellingsOf(codes).size === 0) return;
  const { MetaService } = await import(
    "../../domains/meta/services/meta-service"
  );
  const meta = new MetaService(adapter, logger);
  const checked = olderCodesCheckedFor(codes);
  const recorded = await meta
    .get<string>(OLDER_CODES_CHECKED_KEY)
    .catch(() => null);
  if (olderCodes.length === 0 && recorded === checked) return;
  const declared = await declaredLaidOutEntitiesAsStored(
    adapter,
    config,
    startRegistryNow()
  );
  const entities = [
    ...declared,
    ...(await readLayoutScanEntities(
      adapter,
      new Set(declared.map(entity => entity.tableName)),
      startRegistryNow()
    )),
  ];
  const translationTables: string[] = [];
  for (const entity of entities) {
    const table = `${entity.tableName}_locales`;
    if (await adapter.tableExists(table)) translationTables.push(table);
  }
  const spellings = new Map(olderCodes.map(({ from, to }) => [from, to]));
  for (const { from, to } of await storedOlderSpellings(
    adapter,
    translationTables,
    codes
  )) {
    spellings.set(from, to);
  }
  for (const [from, to] of spellings) {
    const holding = await tablesHoldingCode(adapter, translationTables, from);
    if (holding.length === 0) continue;
    throw new NextlyError({
      code: "NEXTLY_LANGUAGE_CODES_NOT_UPGRADED",
      publicMessage:
        `This database still stores content under the language code "${from}", which the site now ` +
        `reads as "${to}". Run \`nextly migrate\` to move it, then restart.`,
      logContext: { from, to, tables: holding },
    });
  }
  await meta.set(OLDER_CODES_CHECKED_KEY, checked).catch((error: unknown) => {
    logger.debug(
      `Could not record that no older language code is stored: ${String(error)}`
    );
  });
}

/**
 * Refuses the boot of a site keeping every translatable field per language over a database whose
 * main tables still hold the translatable columns of an entity: one its configuration declares, or
 * one the Schema Builder made, read from the registries (`readLayoutScanEntities`).
 */
export async function refuseMixedStorageInConfig(
  adapter: DrizzleAdapter,
  config: NextlyServiceConfig,
  // Which layout the setting chooses: a database laid out in the other is refused.
  perLanguage: boolean
): Promise<void> {
  const { refuseMixedStorage } = await import(
    "../../domains/i18n/per-language-storage-layout"
  );
  // Each declared field group under its stored table, so it is matched with its own registry row
  // and the undeclared-languages check reads its real translation table.
  const entities = await declaredLaidOutEntitiesAsStored(
    adapter,
    config,
    startRegistryNow()
  );
  const declaredTables = new Set(entities.map(entity => entity.tableName));
  // At a development start, an entity whose declaration a start already brought in line under the
  // same settings is not read again: nothing about its layout can have changed since.
  const judged = entities.filter(
    entity =>
      !unchangedSinceLastStart(
        entity.kind === "component" ? "fieldGroup" : entity.kind,
        entity.slug
      )
  );
  // The Schema Builder's entities, by their registered tables; one the configuration also declares
  // is judged as the configuration describes it.
  const builderEntities = await readLayoutScanEntities(
    adapter,
    declaredTables,
    startRegistryNow()
  );
  judged.push(...builderEntities);
  await refuseMixedStorage(
    adapter,
    await entitiesTheLayoutCanRefuse(adapter, judged, perLanguage),
    perLanguage
  );
  // With no languages declared in the configuration or in Settings, the site would serve the
  // implicit language alone: refused where its per-language tables hold others, so translations
  // never read as gone after a `localization` block is removed.
  if (perLanguage && config.localization === undefined) {
    const [
      { refuseUndeclaredLanguages },
      { IMPLICIT_LANGUAGE, localizationFromStoredLanguages },
      { storedLanguageReader },
    ] = await Promise.all([
      import("../../domains/i18n/per-language-storage-layout"),
      import("../../domains/i18n/config/stored-languages"),
      import("../../domains/i18n/stored-language-reader"),
    ]);
    const stored = localizationFromStoredLanguages(
      await storedLanguageReader(adapter).rows()
    );
    if (stored === undefined) {
      // Every entity the site holds, the Schema Builder's too: a translation kept by one known
      // only from its registry row reads as gone as surely as one the configuration declares.
      await refuseUndeclaredLanguages(
        adapter,
        [...entities, ...builderEntities],
        IMPLICIT_LANGUAGE.code
      );
    }
  }
}
