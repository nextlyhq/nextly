/**
 * Applying a plugin's own migration modules in a test, as an install's
 * `nextly migrate` applies them.
 *
 * A plugin that ships tables needs a test that an existing install upgrades:
 * the previous release's modules applied, then the current ones, then a start.
 * The harness otherwise creates a plugin's tables with the development push,
 * which never runs a module, so a module that does not create what the
 * plugin declares passes every such test. This goes through the runner the
 * command uses (`migrateCore`): its schema lock, its ledger, core's
 * reconcile, the plugin phase with its drop guard and owner records. A second
 * implementation would record modules differently from every later
 * `nextly migrate`, and the test would prove the copy.
 *
 * @module plugins/test-plugin-migrations
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NextlyError } from "../errors/nextly-error";

import type { PluginDefinition } from "./plugin-context";

/** What `applyPluginMigrations` is asked to stop at. */
export interface ApplyPluginMigrationsOptions {
  /**
   * The name of the last module to apply, as the plugin's module declares it
   * (`PluginMigration.name`): it and the ones before it are applied, none
   * after. Left out, every module not yet applied is. A later call with no
   * stopping point applies only the rest, as a later release's
   * `nextly migrate` does.
   */
  through?: string;
}

/** What one application did. */
export interface AppliedPluginMigrations {
  /**
   * The modules this application recorded as applied, by ledger name
   * (`plugin:<plugin>/<module>`), in the order they were recorded: those it
   * ran, and any it found the database already holding.
   */
  applied: readonly string[];
}

/** The database a plugin's modules are applied to: a test instance's, or an adapter of the test's own. */
export interface PluginMigrationTarget {
  adapter: {
    readonly dialect: string;
    getDrizzle(): unknown;
  };
}

/**
 * The plugins each test instance started with, by instance: what
 * `applyPluginMigrations` sorts a plugin among, as `nextly migrate` sorts it
 * among the configuration's. Weak, so an instance's entry goes with it.
 */
const startedWith = new WeakMap<object, readonly PluginDefinition[]>();

/**
 * Remember the plugins `instance` started with.
 *
 * @internal Called by `createTestNextly` on the instance it returns.
 */
export function rememberStartedPlugins(
  instance: object,
  plugins: readonly PluginDefinition[]
): void {
  startedWith.set(instance, plugins);
}

/**
 * The plugins a run is configured with: those it applies, and the others
 * they are sorted among (`alongside`), an earlier definition of a plugin it
 * applies left out for the one given.
 */
function configuredWith(
  plugins: readonly PluginDefinition[],
  alongside: readonly PluginDefinition[]
): PluginDefinition[] {
  const applying = new Set(plugins.map(plugin => plugin.name));
  return [
    ...alongside.filter(plugin => !applying.has(plugin.name)),
    ...plugins,
  ];
}

/**
 * The arguments `migrateCore` takes about plugin migrations, as `nextly
 * migrate` derives them from the configuration (`pluginMigrationArgs`), for
 * applying the plugins named in `applying`. Every configured plugin is
 * sorted, so a plugin's required dependency is found where it is configured,
 * but only `applying`'s modules are applied and only their histories judged,
 * as `nextly plugins install` applies a plugin's modules without its
 * dependencies'. Each set stops at the module `through` names for it; a name
 * that is not one of that plugin's modules is refused before anything is
 * applied.
 *
 * Each plugin applied stays declared, one whose modules a release removed
 * included, so the history check finds a module the ledger records applied
 * for it that the release no longer ships.
 */
async function migrationArgsFor(
  configured: readonly PluginDefinition[],
  applying: ReadonlySet<string>,
  through: ReadonlyMap<string, string>
) {
  const { pluginMigrationArgs } = await import(
    "../domains/schema/migrate/plugin/run-plugin-migrations"
  );
  // Sorted as `nextly migrate` sorts them, which also orders each plugin's
  // modules by name and refuses a list declared out of that order, or a
  // plugin whose required dependency is not configured.
  const args = await pluginMigrationArgs(configured);
  const sets = args.pluginMigrationSets.filter(set =>
    applying.has(set.pluginName)
  );
  for (const [pluginName, last] of through) {
    const set = sets.find(candidate => candidate.pluginName === pluginName);
    if (set === undefined) {
      throw NextlyError.invalidInput({
        message: `The plugin "${pluginName}" ships no migration modules to stop at "${last}".`,
        logContext: { pluginName, through: last },
      });
    }
    if (!set.migrations.some(module => module.name === last)) {
      const names = set.migrations.map(module => `"${module.name}"`).join(", ");
      throw NextlyError.invalidInput({
        message: `The plugin "${pluginName}" has no migration module named "${last}". Its modules are ${names}.`,
        logContext: { pluginName, through: last },
      });
    }
  }
  return {
    ...args,
    pluginMigrationSets: sets.map(set => {
      const last = through.get(set.pluginName);
      if (last === undefined) return set;
      const at = set.migrations.findIndex(module => module.name === last);
      return { ...set, migrations: set.migrations.slice(0, at + 1) };
    }),
    declaredPlugins: new Set(
      [...args.declaredPlugins].filter(name => applying.has(name))
    ),
  };
}

/**
 * Run `nextly migrate`'s runner over `adapter` for these plugins' modules,
 * stopping where `through` says: core's tables reconciled, the ledger made,
 * then the plugin phase. No app migration files: a plugin's test has none.
 *
 * A plugin reaches a database through `nextly plugins install`, which records
 * it as installed, whether it ships modules or none; a production start
 * refuses an enabled plugin with no such record. So each enabled plugin given
 * is recorded as installed here when it is not yet, as that command records
 * it, and a disabled one is not, as that command skips it.
 *
 * @internal Shared by `applyPluginMigrations` and the harness option.
 */
export async function migrateForTest(
  adapter: PluginMigrationTarget["adapter"],
  plugins: readonly PluginDefinition[],
  through: ReadonlyMap<string, string>,
  {
    beforeStart = false,
    alongside = [],
  }: {
    /**
     * Before a start, the adapter resolves no table by name yet, so it is given
     * the core tables' resolver the command installs (`installRegistryResolver`).
     * A started instance already has its own, which covers more, and keeps it.
     */
    beforeStart?: boolean;
    /**
     * The other plugins the configuration holds: sorted with `plugins`, so a
     * dependency of theirs is found, and compiled with them, as an install
     * compiles every configured plugin; their modules are not applied.
     */
    alongside?: readonly PluginDefinition[];
  } = {}
): Promise<AppliedPluginMigrations> {
  const configured = configuredWith(plugins, alongside);
  const args = await migrationArgsFor(
    configured,
    new Set(plugins.map(plugin => plugin.name)),
    through
  );
  const [
    { migrateCore },
    { createLogger },
    { ensureSchemaEventsTable },
    { compileExtensionSchema },
    { SchemaEventsRepository },
    { recordPluginLifecycle, pluginLifecycleKey },
    { qualifiedFilename },
    { installRegistryResolver },
    { appliedPluginShas },
    { newestEventsByFilename },
  ] = await Promise.all([
    import("../cli/commands/migrate"),
    import("../cli/utils/logger"),
    import("../domains/schema/events/schema-events-ddl"),
    import("../domains/schema/extension/publish"),
    import("../domains/schema/events/schema-events-repository"),
    import("../domains/schema/ownership/plugin-lifecycle-state"),
    import("../domains/schema/migrate/plugin/plugin-migration"),
    import("../cli/utils/registry-resolver"),
    import("../domains/schema/migrate/plugin/run-plugin-migrations"),
    import("../domains/schema/events/newest-event"),
  ]);
  type CoreDeps = Parameters<typeof migrateCore>[0];
  const runner = adapter as unknown as CoreDeps["adapter"] & {
    getCapabilities?: () => unknown;
    tableExists(table: string): Promise<boolean>;
  };
  if (beforeStart) {
    installRegistryResolver(
      runner as unknown as Parameters<typeof installRegistryResolver>[0]
    );
  }
  const dialect = adapter.dialect as CoreDeps["dialect"];
  const db = adapter.getDrizzle();
  // The configured plugins' declared schema, compiled as the command compiles
  // it, so the phase judges prefixes and the server's constructs as an
  // install's does.
  const extensionSchema = await compileExtensionSchema({
    dialect,
    plugins: configured,
    config: {},
    ...(typeof runner.getCapabilities === "function"
      ? {
          server: runner.getCapabilities() as Parameters<
            typeof compileExtensionSchema
          >[0]["server"],
        }
      : {}),
    logger: { warn: () => {} },
  });
  // An empty directory: the runner reads the app's migration files from one,
  // and a plugin's test has none to apply.
  const migrationsDir = await mkdtemp(
    join(tmpdir(), "nextly-plugin-migrations-")
  );
  const events = new SchemaEventsRepository(db, dialect);
  // The plugin modules the ledger holds applied, read only once it exists, in
  // the order they were applied. Applied as the runner judges it
  // (`appliedPluginShas`): by each module's newest event, so one applied and
  // since rolled back is not applied, and a run that applies it again has
  // applied it.
  const appliedModules = async (): Promise<string[]> => {
    if (!(await runner.tableExists("nextly_schema_events"))) return [];
    const rows = await events.listFileApplies();
    const newest = newestEventsByFilename(rows);
    const startedAt = (name: string): number =>
      Number(new Date(newest.get(name)?.startedAt ?? 0));
    return [...appliedPluginShas(rows).keys()].sort(
      (x, y) => startedAt(x) - startedAt(y)
    );
  };
  const before = new Set(await appliedModules());
  try {
    await migrateCore({
      extensionSchema,
      dialect,
      db,
      adapter: runner,
      migrationsDir,
      logger: createLogger({ quiet: true }),
      ...args,
      lockMode: "wait",
      lockCommand: "applyPluginMigrations",
      ensureLedger: () =>
        ensureSchemaEventsTable(
          runner as unknown as Parameters<typeof ensureSchemaEventsTable>[0]
        ),
    });
    const recorded = new Set(
      (await events.listPluginLifecycle()).map(row => row.filename)
    );
    for (const plugin of plugins) {
      if (plugin.enabled === false) continue;
      if (recorded.has(pluginLifecycleKey(plugin.name))) continue;
      await recordPluginLifecycle(events, plugin.name, {
        state: "installed",
      });
    }
    const ours = new Set(
      args.pluginMigrationSets.flatMap(set =>
        set.migrations.map(module =>
          qualifiedFilename(set.pluginName, module.name)
        )
      )
    );
    return {
      applied: (await appliedModules()).filter(
        name => ours.has(name) && !before.has(name)
      ),
    };
  } finally {
    await rm(migrationsDir, { recursive: true, force: true });
  }
}

/**
 * Apply a plugin's migration modules to a test's database through the runner
 * `nextly migrate` uses, recording each as applied as an install's run does:
 * all of them, or up to and including the one `through` names.
 *
 * Called again with no stopping point, it applies only the modules not yet
 * applied, as the next release's `nextly migrate` would. A stopping point
 * that names none of the plugin's modules is refused before anything is
 * applied, naming the modules it has.
 *
 * Given an instance from `createTestNextly`, the plugin is sorted among the
 * plugins the instance started with, in place of its own earlier release
 * there, so a dependency it declares is found as `nextly migrate` finds it
 * in the configuration; only this plugin's modules are applied. Given an
 * adapter of the test's own, it is sorted alone, and a required dependency
 * is refused as not registered.
 *
 * To start an instance on what the modules made, with the development push
 * off as production starts, give `createTestNextly` its `pluginMigrations`
 * option instead: it lays the database down this way before the start.
 *
 * @experimental Until a second plugin has used it.
 */
export async function applyPluginMigrations(
  target: PluginMigrationTarget,
  plugin: PluginDefinition,
  options: ApplyPluginMigrationsOptions = {}
): Promise<AppliedPluginMigrations> {
  const through = new Map<string, string>();
  if (options.through !== undefined) through.set(plugin.name, options.through);
  return migrateForTest(target.adapter, [plugin], through, {
    alongside: startedWith.get(target) ?? [],
  });
}
