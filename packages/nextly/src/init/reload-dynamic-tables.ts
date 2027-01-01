/**
 * Re-read the tables a migration registered, so they become queryable.
 *
 * `registerServices` builds the runtime schema registry from
 * `dynamic_collections` / `dynamic_singles` BEFORE either boot path applies
 * migrations, so a migration that registers an entity leaves this process
 * holding a registry that predates it. Such a collection is addressable in the
 * workspace metadata and drawn on a dashboard card while every query against it
 * fails — which is worse than not registering it, because the reader can see it.
 *
 * 🔴 Shared by BOTH boot paths rather than living on the dev one. The dev path
 * has reloaded since it was written; production has never reloaded at all, and
 * the two are the same lifecycle — apply, register, reload — reached from
 * different entry points. Two implementations of it would agree on the day the
 * second was written.
 *
 * @module init/reload-dynamic-tables
 */

// A TYPE-only import, so naming the loader's parameter costs nothing at
// runtime: the specifier is erased, and the loader itself is still imported
// dynamically below to keep it off the boot path until a reload actually runs.
import type { SchemaRegistry } from "../database/schema-registry";
import type {
  DynamicTableLoadResult,
  loadDynamicTables,
} from "../di/load-dynamic-tables";
import type { NextlyServiceConfig } from "../di/register";
import { clearRegistryRowCache } from "../domains/dynamic-collections/services/collection-row-cache";
import { declaredSlugsOf } from "../domains/dynamic-collections/services/removed-from-code";
import { consoleLogger } from "../shared/types";

import { isProductionStart } from "./production-start";

/**
 * The in-flight reload and the one queued behind it.
 *
 * 🔴 One trailing run rather than handing a late caller the run already going.
 * A caller arriving mid-reload is a boot path that has just committed rows the
 * running pass may have read the tables too early to see — so returning the
 * in-flight promise would leave that caller's own entities missing until a
 * restart, which is the defect this module exists to close. Whoever arrives
 * during a run wants the state after the last of them, and one trailing run
 * delivers that however many arrive.
 *
 * On `globalThis` for the reason the config reload's queue is: a Next.js dev
 * server holds several module registries, and a guard scoped to this module
 * would be several guards.
 */
const globalForReload = globalThis as unknown as {
  __nextly_registryReloadInFlight?: Promise<boolean>;
  __nextly_registryReloadQueued?: Promise<boolean>;
  /** Whether the queued run creates missing translation tables: any of its callers asked. */
  __nextly_registryReloadQueuedCreates?: boolean;
};

/** How a reload treats what the registry rows describe and the database lacks. */
export interface ReloadOptions {
  /**
   * Whether a translated entity's missing translation table is created.
   * Defaults to whether this process may define structure: not in production
   * (`isProductionStart`), where a reload serves the tables `nextly migrate`
   * made, and an entity without its translation table answers that it is not
   * ready. The migrations at start reload nothing: they run before the start
   * reads the registry, and make translation tables as `nextly migrate` does.
   */
  createMissingCompanions?: boolean;
}

/**
 * Reload the registries, answering whether every entity registered: false
 * where the reload was incomplete or could not run. It never throws, so a
 * caller that must not act on a failed reload (the schema version a server
 * copy serves, which is advanced only once its definitions loaded) asks this.
 */
export function reloadDynamicTables(
  label: string,
  options: ReloadOptions = {}
): Promise<boolean> {
  const creates = options.createMissingCompanions ?? !isProductionStart();
  // Checked before the running one: the queued run clears itself inside its own
  // continuation, a microtask later than the running one's cleanup, so a caller
  // landing between the two would otherwise start a second concurrent run
  // alongside the queued one.
  const queued = globalForReload.__nextly_registryReloadQueued;
  if (queued) {
    // The one run answers every caller that joined it, so it creates what any
    // of them would have.
    if (creates) globalForReload.__nextly_registryReloadQueuedCreates = true;
    return queued;
  }

  const running = globalForReload.__nextly_registryReloadInFlight;
  if (running) {
    globalForReload.__nextly_registryReloadQueuedCreates = creates;
    globalForReload.__nextly_registryReloadQueued = running
      // A failed reload must not swallow the rows that landed during it: the
      // tables are read either way, and this caller sees its own outcome.
      .catch(() => false)
      .then(() => {
        const queuedCreates =
          globalForReload.__nextly_registryReloadQueuedCreates === true;
        delete globalForReload.__nextly_registryReloadQueued;
        delete globalForReload.__nextly_registryReloadQueuedCreates;
        return startReload(label, queuedCreates);
      });
    return globalForReload.__nextly_registryReloadQueued;
  }

  return startReload(label, creates);
}

function startReload(label: string, creates: boolean): Promise<boolean> {
  const started = runReload(label, creates).finally(() => {
    delete globalForReload.__nextly_registryReloadInFlight;
  });
  globalForReload.__nextly_registryReloadInFlight = started;
  return started;
}

/** What a registry reload needs from the container, once both are present. */
interface ReloadDeps {
  adapter: Parameters<typeof loadDynamicTables>[0];
  /**
   * The registry itself, not a bound method off it.
   *
   * The container hands both services back untyped, so they are narrowed ONCE
   * where they are read; carrying the registry whole lets the field-group path
   * register into the same object rather than being handed a second view of it.
   */
  registry: SchemaRegistry;
  dialect: "postgresql" | "mysql" | "sqlite";
  /**
   * The slugs the running configuration declares, by kind, so an entity
   * removed from code is registered only while its tables stand (see
   * `DynamicTableLoadOptions`). Absent when the container holds no
   * configuration, in which case every row registers as before.
   */
  declared?: { collections: Set<string>; singles: Set<string> };
  /** The running configuration, registered over the rows as the start registers it. */
  config?: NextlyServiceConfig;
  /** See `ReloadOptions.createMissingCompanions`. */
  createMissingCompanions: boolean;
}

/**
 * Never throws.
 *
 * 🔴 A failed reload degrades rather than refusing, which is the opposite of
 * how this boot treats a migration it could not establish — and the asymmetry
 * is deliberate. An unverified migration means the process does not know what
 * schema it is serving, so it must not serve. A stale registry means it knows
 * exactly what it is serving and is missing the entities this migration added:
 * every collection that existed before still answers. Refusing to start would
 * turn a bounded, restart-recoverable gap into a total outage.
 *
 * It must also never throw for a mechanical reason: `runProdMigrationsIfEnabled`
 * calls this before `allowBootMigrations()`, and an exception escaping here
 * would leave that gate closed — hanging every consumer waiting on it.
 */
async function runReload(label: string, creates: boolean): Promise<boolean> {
  // A reload follows a change to the registry made outside the registry
  // services (a migration, a schema apply), so the cached rows go first. In
  // production the translation-table verdicts are worked out again below and
  // replace the old ones at once, before it answers (`resolveReadinessAgain`).
  clearRegistryRowCache();
  try {
    const deps = await resolveDeps(label, creates);
    if (!deps) return false;

    // Both entity registries, one pass each, through one loader. They differ
    // only in the table read; spelling the body twice is how the two drift.
    let registered = 0;
    const failures: string[] = [];
    for (const table of ["dynamic_collections", "dynamic_singles"] as const) {
      const outcome = await loadInto(deps, table);
      registered += outcome.registered;
      for (const failure of outcome.failures) {
        /*
         * 🔴 A ROW failure counts as much as a read failure. The loader skips a
         * row whose stored `fields` will not parse or whose schema will not
         * generate -- right, because one corrupt row must not cost every other
         * dynamic table its registration -- and the count merely comes back
         * lower. Read off the count alone, one unregisterable collection looks
         * exactly like a database holding one fewer, so the boot logged a
         * completed reload and opened the gate while that entity stayed
         * unqueryable: the defect this module exists to close, one level down
         * from where it was first fixed.
         */
        const where = failure.tableName
          ? `${table}.${failure.tableName}`
          : table;
        const why =
          failure.error instanceof Error
            ? failure.error.message
            : String(failure.error);
        failures.push(`${where}: ${why}`);
      }
    }

    /*
     * 🔴 Field groups go through `registerComponentSchemas`, not a third turn
     * of the loop above. A migration generated from a UI manifest writes
     * `dynamic_components` rows alongside the collection and single ones, and
     * a `comp_` table that is not in the registry is unaddressable exactly as a
     * collection would be. The registration is more than a runtime schema —
     * it resolves the storage rename's type column per table and registers the
     * `_locales` companion for a localized group — and that logic already
     * exists here. Restating the parts of it this module happens to need is
     * how the two would come to disagree.
     */
    const components = await registerComponents(deps, label, failures);
    await registerConfigEntities(deps, label);
    // A field group's registration makes no table, so where this reload may
    // define structure, its missing translation tables are made here, as a
    // collection's and a Single's are by their registration above.
    if (deps.createMissingCompanions) {
      await provisionFieldGroupCompanions(deps, failures);
    }
    await resolveReadinessAgain(label, failures);

    if (failures.length > 0) {
      consoleLogger.warn(
        `${label} Schema registry reload INCOMPLETE (${failures.join("; ")}). ` +
          `Entities this boot registered may not be queryable until a restart.`
      );
      return false;
    }

    consoleLogger.info(
      `${label} Schema registry reloaded: ${registered} entities, ` +
        `${components} field groups.`
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    consoleLogger.warn(
      `${label} Schema registry reload failed: ${msg}. ` +
        `Entities this boot registered are not queryable until a restart.`
    );
    return false;
  }
}

/**
 * In production, every translated entity's translation table worked out again, from one listing
 * of the tables, its verdict replacing the old one at once (`replaceCompanionReadiness`): the
 * change the reload follows may have made or dropped one, which a production process otherwise
 * remembers until it learns of a schema change. Until then the old verdicts answer, so a write
 * inside a transaction already under way, which reads only a remembered verdict
 * (`cachedCompanionReadiness`), is not left with none. The registries it lists are read once
 * each, into the cache their next lookups read anyway. Nothing in development, where a verdict
 * is trusted for its time limit only.
 *
 * Never throws: a failure is logged, the old verdicts stay, and it is recorded in `failures`. Left
 * as they were, those verdicts would hide a table the change made until the next schema change, so
 * the reload is incomplete, and is run again as any incomplete one is.
 */
async function resolveReadinessAgain(
  label: string,
  failures: string[]
): Promise<void> {
  if (!isProductionStart()) return;
  const [
    { getService },
    { resolveEveryCompanionReadiness },
    { replaceCompanionReadiness },
  ] = await Promise.all([
    import("../di/service-access"),
    import("./warm-companion-readiness"),
    import("../domains/i18n/runtime/companion-readiness"),
  ]);
  const resolved = await resolveEveryCompanionReadiness({
    adapter: getService("adapter"),
    registries: {
      collections: getService("collectionRegistryService"),
      singles: getService("singleRegistryService"),
      fieldGroups: getService("fieldGroupRegistryService"),
    },
    logger: {
      warn: (message, meta) => consoleLogger.warn(`${label} ${message}`, meta),
    },
    when: "after a schema reload",
    resolve: replaceCompanionReadiness,
  });
  if (!resolved) failures.push("the translation tables' readiness");
}

/** The console logger, each line led by the reload's `label`. */
function labelledLogger(label: string) {
  return {
    debug: (m: string) => consoleLogger.debug(`${label} ${m}`),
    info: (m: string) => consoleLogger.info(`${label} ${m}`),
    warn: (m: string) => consoleLogger.warn(`${label} ${m}`),
    error: (m: string) => consoleLogger.error(`${label} ${m}`),
  };
}

/**
 * The configuration's own collections and Singles, registered over the rows the reload loaded as
 * the start registers them, through the start's own step (`registerConfigTablesQuietly`): a field
 * the configuration declares stays its definition after a reload, as it was after the start, where
 * the registry row predates it. Otherwise a reload served the row's narrower definition, and a
 * declared field the database was not migrated for went unreported. Never throws.
 */
async function registerConfigEntities(
  deps: ReloadDeps,
  label: string
): Promise<void> {
  if (deps.config === undefined) return;
  // From the step's own module rather than `di/register`, which would load
  // the whole service registry for this one function.
  const { registerConfigTablesQuietly } = await import(
    "../di/register-config-tables"
  );
  await registerConfigTablesQuietly(
    deps.registry,
    deps.config,
    deps.adapter,
    labelledLogger(label)
  );
}

/**
 * Register every field group's runtime schema, or record why it could not be.
 *
 * Separated because it is the one part of a reload that is NOT a read of a
 * metadata table: it is a whole registration path with its own dependencies,
 * and inlining it put a second subject inside the loop above.
 */
async function registerComponents(
  deps: ReloadDeps,
  label: string,
  failures: string[]
): Promise<number> {
  try {
    const { registerComponentSchemas } = await import(
      "../domains/field-groups/services/register-field-group-schemas"
    );
    return await registerComponentSchemas({
      adapter: deps.adapter,
      registry: deps.registry,
      dialect: deps.dialect,
      logger: labelledLogger(label),
    });
  } catch (err) {
    // Recorded rather than thrown: one unregisterable group must not cost the
    // collections and singles their reload, and this function's caller must
    // never throw.
    failures.push(
      `field groups: ${err instanceof Error ? err.message : String(err)}`
    );
    return 0;
  }
}

/**
 * Make every translated field group's missing translation table
 * (`ensureFieldGroupCompanions`), or record why a row could not be.
 */
async function provisionFieldGroupCompanions(
  deps: ReloadDeps,
  failures: string[]
): Promise<void> {
  try {
    const { ensureFieldGroupCompanions } = await import(
      "./field-group-companions"
    );
    const outcome = await ensureFieldGroupCompanions(
      deps.adapter,
      deps.dialect
    );
    for (const failure of outcome.failures) {
      const why =
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error);
      failures.push(
        `field group translation tables${failure.tableName ? `.${failure.tableName}` : ""}: ${why}`
      );
    }
  } catch (err) {
    // Recorded rather than thrown: this function's caller must never throw.
    failures.push(
      `field group translation tables: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/** The container's adapter and registry, or `undefined` with a reason logged. */
async function resolveDeps(
  label: string,
  createMissingCompanions: boolean
): Promise<ReloadDeps | undefined> {
  const { container } = await import("../di/container");
  const adapter = container.get("adapter");
  const schemaRegistry = container.get("schemaRegistry");

  if (!schemaRegistry || !adapter) {
    consoleLogger.warn(
      `${label} ${!schemaRegistry ? "Schema registry" : "Adapter"} not available for reload. ` +
        `Collections this boot registered are not queryable until a restart.`
    );
    return undefined;
  }

  const { getCapabilities } = adapter as {
    getCapabilities: () => { dialect: "postgresql" | "mysql" | "sqlite" };
  };

  // Read like the two above, and tolerated when absent: the container's `get`
  // throws for a name it does not hold.
  let config: NextlyServiceConfig | undefined;
  try {
    config = container.get("config");
  } catch {
    config = undefined;
  }

  return {
    adapter: adapter as ReloadDeps["adapter"],
    registry: schemaRegistry as SchemaRegistry,
    dialect: getCapabilities.call(adapter).dialect,
    createMissingCompanions,
    ...(config
      ? {
          config,
          declared: {
            collections: declaredSlugsOf(config.collections),
            singles: declaredSlugsOf(config.singles),
          },
        }
      : {}),
  };
}

/**
 * Read one metadata table and register a runtime schema per row.
 *
 * Hands the loader's own outcome straight back rather than reducing it here:
 * what this pass registered and what it could not are one answer, and the
 * CALLER is the party that decides whether a failure means the reload is
 * incomplete.
 */
async function loadInto(
  deps: ReloadDeps,
  table: "dynamic_collections" | "dynamic_singles"
): Promise<DynamicTableLoadResult> {
  const { loadDynamicTables } = await import("../di/load-dynamic-tables");
  const { registerDynamicEntitySchema } = await import(
    "../domains/schema/services/register-dynamic-entity"
  );

  /*
   * 🔴 Through the SAME registrar `registerServices` uses, not a runtime schema
   * built here. A localized entity is two Drizzle tables -- the main one omits
   * the translatable columns, which live in `<table>_locales` -- and this
   * registered only the first. `ensureSingleRuntimeTable` adopts an existing
   * registration when both tables are present rather than rebuilding it, so
   * nothing downstream repaired the stale companion: every read and write of a
   * newly migrated localized field addressed a table without those columns
   * until the next restart.
   */
  const kind = table === "dynamic_collections" ? "collection" : "single";

  return loadDynamicTables(
    deps.adapter,
    table,
    async (tableName, fields, hasStatus, localized, builderOwned) => {
      await registerDynamicEntitySchema({
        adapter: deps.adapter,
        registry: deps.registry,
        dialect: deps.dialect,
        kind,
        tableName,
        fields: fields as Parameters<
          typeof registerDynamicEntitySchema
        >[0]["fields"],
        status: hasStatus === true,
        localized,
        builderOwned,
        createMissingCompanion: deps.createMissingCompanions,
      });
    },
    deps.declared
      ? {
          declaredSlugs:
            kind === "collection"
              ? deps.declared.collections
              : deps.declared.singles,
        }
      : {}
  );
}
