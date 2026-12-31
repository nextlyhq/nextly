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
 * The plugin that provides AI adds one more set: the operations it makes from
 * every running plugin's AI tasks (`contributes.aiTaskOperations`), which come
 * from it as its own do, and so are held to its nouns and its permissions.
 *
 * @module plugins/plugin-operations
 * @experimental
 */
import { AI_CAPABILITY } from "../domains/ai/ai-contract";
import { configuredEntityPermissions } from "../domains/auth/services/entity-permission-spelling";
import type { Workflow } from "../domains/workflows/types";
import type { OperationDefinition } from "../operations/definition";
import type { PluginOwnership } from "../operations/plugin-claims";
import type { StandardSchema } from "../operations/standard-schema";
import { permissionSlug } from "../schemas/_zod/rbac";

import type { AITaskOfPlugin } from "./ai-tasks/types";
import type { PluginDefinition } from "./plugin-context";
import { pluginEntitySlugs } from "./plugin-entity-slugs";
import { renamedSlug } from "./served-collection-slug";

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

/**
 * The collections and Singles `plugin` defines, each by the slug the site
 * serves it under, with the workflow attached to it.
 */
function pluginEntities(plugin: PluginDefinition) {
  const renameMap = plugin.renameMap ?? {};
  const served = (entity: { slug: string; workflow?: Workflow }) => ({
    slug: renamedSlug(renameMap, entity.slug),
    ...(entity.workflow === undefined ? {} : { workflow: entity.workflow }),
  });
  const collections = new Map(
    [...(plugin.contributes?.collections ?? []), ...(plugin.collections ?? [])]
      .map(served)
      .map(entity => [entity.slug, entity])
  );
  return {
    collections: [...collections.values()],
    singles: (plugin.contributes?.singles ?? []).map(served),
  };
}

/** The permissions `plugin` declares itself, spelled as stored. */
function declaredPermissions(plugin: PluginDefinition): string[] {
  return (plugin.contributes?.permissions ?? []).map(permission =>
    permissionSlug(permission.action, permission.resource)
  );
}

/**
 * Each permission core creates for a collection or Single `plugin` defines,
 * spelled with the slug it is declared under (`publish-without-review-pages`),
 * mapped to its spelling under the slug the site serves it under
 * (`publish-without-review-articles`). Both come from the seeder's own
 * helper, so an action of several words is never split.
 */
function servedEntityPermissions(
  plugin: PluginDefinition
): Map<string, string> {
  const renameMap = plugin.renameMap ?? {};
  const served = new Map<string, string>();
  const add = (
    kind: "collection" | "single",
    entity: { slug: string; workflow?: Workflow }
  ) => {
    const declared = { slug: entity.slug, workflow: entity.workflow };
    const renamed = renamedSlug(renameMap, entity.slug);
    for (const each of configuredEntityPermissions(kind, declared)) {
      served.set(
        permissionSlug(each.action, each.resource),
        permissionSlug(each.action, renamed)
      );
    }
  };
  for (const entity of [
    ...(plugin.contributes?.collections ?? []),
    ...(plugin.collections ?? []),
  ]) {
    add("collection", entity);
  }
  for (const entity of plugin.contributes?.singles ?? []) add("single", entity);
  return served;
}

/**
 * What `plugin` owns that its operations may name: its collections and
 * Singles by the slug the site serves them under, and the permissions it
 * declares with those core creates for its collections and Singles, read
 * from the same helper the seeder's are (an attached workflow's included).
 */
function ownershipOf(plugin: PluginDefinition): PluginOwnership {
  const { collections, singles } = pluginEntitySlugs(plugin);
  const entities = pluginEntities(plugin);
  return {
    collections: [...collections, ...singles],
    // What it provides opens a core noun a capability keeps for its provider.
    provides: [...(plugin.provides ?? [])],
    permissions: [
      ...declaredPermissions(plugin),
      ...entities.collections.flatMap(entity =>
        configuredEntityPermissions("collection", entity).map(each =>
          permissionSlug(each.action, each.resource)
        )
      ),
      ...entities.singles.flatMap(entity =>
        configuredEntityPermissions("single", entity).map(each =>
          permissionSlug(each.action, each.resource)
        )
      ),
    ],
  };
}

/**
 * The permission `name` as the site stores it once the host's renames apply:
 * one on a collection or Single the plugin defines (`read-pages`) takes the
 * slug that entity is served under (`read-articles`), keeping its action. A
 * permission the plugin declares itself is stored as declared, so it is
 * left alone, as is any other name.
 */
function servedPermission(plugin: PluginDefinition, name: string): string {
  if (declaredPermissions(plugin).includes(name)) return name;
  return servedEntityPermissions(plugin).get(name) ?? name;
}

/**
 * `op` with its permission named as the site stores it (`servedPermission`),
 * or as given when it names none.
 */
function withServedPermission(plugin: PluginDefinition, op: object): object {
  const permission: unknown = "permission" in op ? op.permission : undefined;
  if (
    typeof permission !== "object" ||
    permission === null ||
    !("kind" in permission) ||
    permission.kind !== "permission" ||
    !("name" in permission) ||
    typeof permission.name !== "string"
  ) {
    return op;
  }
  const name = servedPermission(plugin, permission.name);
  return name === permission.name
    ? op
    : { ...op, permission: { ...permission, name } };
}

/**
 * Each operation `plugin` lists, said to come from it, with its permission
 * named as the site stores it. A source the plugin wrote itself is kept, so
 * the list refuses one naming another plugin; an entry that is not an object
 * is passed on as it is, for the list to refuse.
 */
function fromPlugin(plugin: PluginDefinition, operations: unknown): unknown {
  if (!Array.isArray(operations)) return operations;
  return operations.map((op: unknown) =>
    typeof op === "object" && op !== null
      ? withServedPermission(plugin, {
          source: { kind: "plugin", name: plugin.name },
          ...op,
        })
      : op
  );
}

/**
 * Every AI task the plugins in `running` declare, each with the plugin that
 * declares it. What the start refuses of them (a value that is no list, a task
 * with no name, a name declared twice: `collectAITasks`) is left out, so the
 * start names the plugin that declares it, and the list doesn't say it of the
 * plugin that provides AI.
 */
function aiTasksOf(running: readonly PluginDefinition[]): AITaskOfPlugin[] {
  return running.flatMap(plugin => {
    const tasks: unknown = plugin.contributes?.aiTasks;
    if (!Array.isArray(tasks)) return [];
    const byName = new Map<string, AITaskOfPlugin>();
    for (const task of tasks as (Partial<AITaskOfPlugin> | null)[]) {
      const name = task?.name;
      if (typeof name !== "string" || name === "" || byName.has(name)) continue;
      byName.set(name, { ...(task as AITaskOfPlugin), owner: plugin.name });
    }
    return [...byName.values()];
  });
}

/**
 * What `plugin` adds to the list: the operations it declares and, for the
 * plugin that provides AI, those it makes from the AI tasks of the plugins in
 * `running`.
 */
function declaredOperations(
  plugin: PluginDefinition,
  running: readonly PluginDefinition[]
): unknown {
  const own: unknown = plugin.contributes?.operations ?? [];
  const fromTasks = plugin.contributes?.aiTaskOperations;
  if (
    fromTasks === undefined ||
    !Array.isArray(own) ||
    !(plugin.provides ?? []).includes(AI_CAPABILITY)
  ) {
    return own;
  }
  return [...(own as unknown[]), ...fromTasks(aiTasksOf(running))];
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
  const running = plugins.filter(plugin => plugin.enabled !== false);
  return running.map(plugin => ({
    name: plugin.name,
    // The list refuses an entry that is not an operation, and a value
    // that is not a list, naming the plugin.
    operations: fromPlugin(
      plugin,
      declaredOperations(plugin, running)
    ) as OperationDefinition[],
    owns: ownershipOf(plugin),
  }));
}
