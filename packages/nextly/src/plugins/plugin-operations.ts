/**
 * The operations plugins add to the one list: what a plugin declares in
 * `contributes.operations`, and how the plugins a process starts become the
 * list's plugin sources.
 *
 * A plugin's operation is declared as core's are, less where it comes from:
 * the list is told that from the plugin that contributed it, so a plugin
 * never names itself, and one that claims to be another is refused. Its logic
 * stays in the plugin; the run path calls it with the person the run acts as,
 * after the same checks as a core operation's.
 *
 * @module plugins/plugin-operations
 * @experimental
 */
import type { OperationDefinition } from "../operations/definition";
import type { PluginOwnership } from "../operations/plugin-claims";
import type { StandardSchema } from "../operations/standard-schema";
import { permissionSlug } from "../schemas/_zod/rbac";
import { ACCESS_OPERATIONS } from "../services/access/types";

import type { PluginDefinition } from "./plugin-context";
import { pluginEntitySlugs } from "./plugin-entity-slugs";

/**
 * One operation as a plugin declares it in `contributes.operations`: every
 * fact a core operation states, but where it comes from, which the plugin that
 * lists it decides.
 *
 * @experimental
 */
export type PluginOperationDefinition<
  In extends StandardSchema = StandardSchema,
  Out extends StandardSchema = StandardSchema,
> = Omit<OperationDefinition<In, Out>, "source">;

/** A plugin's operations as the list is given them (`assembleOperationList`). */
export interface PluginOperationSource {
  readonly name: string;
  readonly operations: readonly OperationDefinition[];
  readonly owns: PluginOwnership;
}

/** The actions a Single has: it is never created or deleted. */
const SINGLE_ACTIONS = ACCESS_OPERATIONS.filter(
  action => action !== "create" && action !== "delete"
);

/**
 * What `plugin` owns that its operations may name: its collections and
 * Singles by the slug the site serves them under, and the permissions it
 * declares with those its collections and Singles are given.
 */
function ownershipOf(plugin: PluginDefinition): PluginOwnership {
  const { collections, singles } = pluginEntitySlugs(plugin);
  return {
    collections: [...collections, ...singles],
    permissions: [
      ...(plugin.contributes?.permissions ?? []).map(permission =>
        permissionSlug(permission.action, permission.resource)
      ),
      ...collections.flatMap(slug =>
        ACCESS_OPERATIONS.map(action => permissionSlug(action, slug))
      ),
      ...singles.flatMap(slug =>
        SINGLE_ACTIONS.map(action => permissionSlug(action, slug))
      ),
    ],
  };
}

/**
 * Each operation `plugin` lists, said to come from it. A source the plugin
 * wrote itself is kept, so the list refuses one naming another plugin; an
 * entry that is not an object is passed on as it is, for the list to refuse.
 */
function fromPlugin(plugin: PluginDefinition, operations: unknown): unknown {
  if (!Array.isArray(operations)) return operations;
  return operations.map((op: unknown) =>
    typeof op === "object" && op !== null
      ? { source: { kind: "plugin", name: plugin.name }, ...op }
      : op
  );
}

/**
 * The plugins' operations, as the list is given them: one source for each
 * plugin that is on, in the order the plugins are given. A plugin that lists
 * no operations still has a source, with none, so the nouns of the
 * collections and Singles it defines stay its own and no other plugin's
 * operation can take them.
 * A plugin turned off (`enabled: false`) or removed from the configuration
 * adds nothing, so the next start's list holds none of its operations. Reads
 * the declarations alone: nothing is started and no database is opened.
 *
 * @experimental
 */
export function pluginOperationSources(
  plugins: readonly PluginDefinition[]
): PluginOperationSource[] {
  return plugins
    .filter(plugin => plugin.enabled !== false)
    .map(plugin => ({
      name: plugin.name,
      // The list refuses an entry that is not an operation, and a value
      // that is not a list, naming the plugin.
      operations: fromPlugin(
        plugin,
        plugin.contributes?.operations ?? []
      ) as OperationDefinition[],
      owns: ownershipOf(plugin),
    }));
}
