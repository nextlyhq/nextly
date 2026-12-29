/**
 * Which plugin migrations a run is given: read once from the config's plugin
 * list, in the order the resolver places the plugins.
 *
 * @module domains/schema/migrate/plugin/plugin-migration-sets
 */
import { leftOutModulesOf } from "../../../../plugins/part-states";
import type { PluginDefinition } from "../../../../plugins/plugin-context";
import { configuredPluginNames } from "../../extension/active-schema";

import {
  pluginEntitySources,
  type PluginEntitySources,
} from "./plugin-collection-sources";
import type { PluginMigration } from "./plugin-migration";

/** One plugin's migrations, in the order the resolver placed the plugin. */
export interface PluginMigrationSet {
  pluginName: string;
  pluginVersion: string;
  migrations: readonly PluginMigration[];
}

/**
 * The sets one run should apply, from the config's plugin list, in the order
 * the resolver produces.
 *
 * Every caller — the CLI command, production boot and development boot —
 * reaches it through `pluginMigrationArgs` and builds nothing of its own, so
 * none can disagree about which plugins ship migrations or the order they run
 * in.
 */
export async function pluginMigrationSetsFrom(
  plugins: readonly PluginDefinition[]
): Promise<PluginMigrationSet[]> {
  // Dynamic for the same cycle reason the CLI command loads it: the module
  // sits on a cycle that closes through the commands.
  const { topoSortPlugins } = await import("../../../../plugins/topo-sort");
  return (
    topoSortPlugins([...plugins])
      // DISABLED plugins included, matching the compile side. `enabled: false`
      // stops a plugin running, not its tables existing: its schema stays in the
      // compiled model, so its modules have to be applied or production would
      // hold a shape the model says is there and the database does not. The
      // asymmetry was the bug — dev push created the tables from the model while
      // production skipped the modules that create them.
      .filter(
        plugin => (plugin.contributes?.schema?.migrations?.length ?? 0) > 0
      )
      .map(plugin => ({
        pluginName: plugin.name,
        pluginVersion: plugin.version,
        migrations: plugin.contributes!.schema!.migrations!,
      }))
  );
}

/**
 * The two arguments `migrateCore` takes about plugin migrations, from one read
 * of the config's plugin list.
 *
 * `pluginsWithMigrations` is not optional: `migrateCore` checks every active
 * plugin table against it BEFORE its plugin phase can apply anything, so an
 * empty set makes it reject every such table as having no production migration
 * path — with the modules sitting right there in `pluginMigrationSets`. Passing
 * one without the other, or neither, is how a caller stops migrating; deriving
 * both here, for every caller, is what keeps them together.
 */
export async function pluginMigrationArgs(
  plugins: readonly PluginDefinition[]
): Promise<{
  pluginMigrationSets: PluginMigrationSet[];
  pluginsWithMigrations: Set<string>;
  declaredPlugins: ReadonlySet<string>;
  leftOutModules: ReadonlyMap<string, readonly string[]>;
  entitySources: PluginEntitySources;
}> {
  const sets = await pluginMigrationSetsFrom(plugins);
  return {
    pluginMigrationSets: sets,
    pluginsWithMigrations: new Set(sets.map(set => set.pluginName)),
    // Every declared plugin, one shipping no modules included: the history
    // check finds a module the ledger records applied for a plugin whose
    // list has since emptied, which the sets above leave out.
    declaredPlugins: configuredPluginNames(plugins),
    // The modules of each plugin's optional part the app does not list it for:
    // not run, and not missing where the ledger records them applied.
    leftOutModules: leftOutModulesOf(plugins),
    // Who contributed each plugin entity, for a registry row the run
    // creates: from the same plugin list, so the command and the boot agree.
    entitySources: pluginEntitySources(plugins),
  };
}
