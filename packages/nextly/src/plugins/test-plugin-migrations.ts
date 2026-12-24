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
 * Each plugin's modules up to the one named for it, refused before anything
 * is applied when a name is not one of that plugin's modules.
 *
 * @internal Shared by `applyPluginMigrations` and the harness option that
 * lays a database down before a start.
 */
export async function stoppedSets(
  plugins: readonly PluginDefinition[],
  through: ReadonlyMap<string, string>
) {
  const { pluginMigrationSetsFrom } = await import(
    "../domains/schema/migrate/plugin/run-plugin-migrations"
  );
  // Sorted as `nextly migrate` sorts them, which also orders each plugin's
  // modules by name and refuses a list declared out of that order.
  const sets = await pluginMigrationSetsFrom([...plugins]);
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
  return sets.map(set => {
    const last = through.get(set.pluginName);
    if (last === undefined) return set;
    const at = set.migrations.findIndex(module => module.name === last);
    return { ...set, migrations: set.migrations.slice(0, at + 1) };
  });
}

/**
 * Run `nextly migrate`'s runner over `adapter` for these plugins' modules,
 * stopping where `through` says: core's tables reconciled, the ledger made,
 * then the plugin phase. No app migration files: a plugin's test has none.
 *
 * A plugin's first modules reach a database through `nextly plugins install`,
 * which records the plugin as installed; a production start refuses a plugin
 * with modules and no such record. So each plugin given is recorded as
 * installed here when it is not yet, as that command records it.
 *
 * @internal Shared by `applyPluginMigrations` and the harness option.
 */
export async function migrateForTest(
  adapter: PluginMigrationTarget["adapter"],
  plugins: readonly PluginDefinition[],
  through: ReadonlyMap<string, string>,
  /**
   * Before a start, the adapter resolves no table by name yet, so it is given
   * the core tables' resolver the command installs (`installRegistryResolver`).
   * A started instance already has its own, which covers more, and keeps it.
   */
  { beforeStart = false }: { beforeStart?: boolean } = {}
): Promise<AppliedPluginMigrations> {
  const sets = await stoppedSets(plugins, through);
  const [
    { migrateCore },
    { createLogger },
    { ensureSchemaEventsTable },
    { compileExtensionSchema },
    { SchemaEventsRepository },
    { recordPluginLifecycle, pluginLifecycleKey },
    { qualifiedFilename },
    { installRegistryResolver },
  ] = await Promise.all([
    import("../cli/commands/migrate"),
    import("../cli/utils/logger"),
    import("../domains/schema/events/schema-events-ddl"),
    import("../domains/schema/extension/publish"),
    import("../domains/schema/events/schema-events-repository"),
    import("../domains/schema/ownership/plugin-lifecycle-state"),
    import("../domains/schema/migrate/plugin/plugin-migration"),
    import("../cli/utils/registry-resolver"),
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
  // The plugins' declared schema, compiled as the command compiles it, so the
  // phase judges prefixes and the server's constructs as an install's does.
  const extensionSchema = await compileExtensionSchema({
    dialect,
    plugins,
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
  const events = new SchemaEventsRepository(db as never, dialect);
  // The ledger's applied rows before the run, read only once it exists: what
  // the run adds to them is what it applied.
  const appliedRows = async (): Promise<string[]> => {
    if (!(await runner.tableExists("nextly_schema_events"))) return [];
    return (await events.listFileApplies())
      .filter(row => row.status === "applied" && row.filename !== null)
      .sort(
        (x, y) => Number(new Date(x.startedAt)) - Number(new Date(y.startedAt))
      )
      .map(row => row.filename as string);
  };
  const before = new Set(await appliedRows());
  try {
    await migrateCore({
      extensionSchema,
      dialect,
      db,
      adapter: runner,
      migrationsDir,
      logger: createLogger({ quiet: true }),
      pluginMigrationSets: sets,
      pluginsWithMigrations: new Set(sets.map(set => set.pluginName)),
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
    for (const set of sets) {
      if (recorded.has(pluginLifecycleKey(set.pluginName))) continue;
      await recordPluginLifecycle(events, set.pluginName, {
        state: "installed",
      });
    }
    const ours = new Set(
      sets.flatMap(set =>
        set.migrations.map(module =>
          qualifiedFilename(set.pluginName, module.name)
        )
      )
    );
    return {
      applied: (await appliedRows()).filter(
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
  return migrateForTest(target.adapter, [plugin], through);
}
