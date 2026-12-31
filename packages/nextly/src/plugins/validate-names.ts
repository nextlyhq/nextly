import {
  APP_OWNER,
  CORE_SECRETS_OWNER,
} from "./permissions/collect-permissions";
import type { PluginDefinition } from "./plugin-context";
import { resolutionError } from "./resolution-error";

/**
 * Boot-check that no plugin is named after the owner key the site's own
 * permissions are stored under, or the one core's own secrets are kept under.
 * Throws fail-fast.
 *
 * A plugin's permissions are stored with the plugin's name as their owner, and
 * the site's with `APP_OWNER`. A plugin named `app` would share that key, and
 * nothing that later reads the stored owner could tell the two apart:
 * uninstalling the plugin, the orphan pass of `nextly migrate` and a
 * `migrate:down` rollback would each take the site's permissions for the
 * plugin's, or the plugin's for the site's. So the name is reserved here,
 * where every boot and every command resolves the plugin list, rather than
 * the owner carrying a second field to say which kind it is.
 *
 * Compared without regard to case: owner keys are compared by the database,
 * and MySQL's default collation compares them that way, so `App` reaches the
 * same rows as `app`. Disabled plugins are checked too, since a disabled
 * plugin keeps its schema and its stored permissions.
 *
 * @module plugins/validate-names
 */
export function validatePluginNames(plugins: PluginDefinition[]): void {
  for (const plugin of plugins) {
    // A name that is not a string is not this check's to judge, and must not
    // fail here as a TypeError before the checks that name it can.
    if (typeof plugin.name !== "string") continue;
    const reserved = RESERVED_NAMES.get(plugin.name.toLowerCase());
    if (reserved === undefined) continue;
    throw resolutionError(
      "plugin-name-reserved",
      `Plugin "${plugin.name}" uses the name "${plugin.name.toLowerCase()}", which is reserved for ${reserved}. Choose another name for the plugin.`,
      { plugin: plugin.name, reservedName: plugin.name.toLowerCase() }
    );
  }
}

/**
 * The owner keys no plugin may take, with what each is kept for. `nextly` is core's own: the
 * one-purpose secrets a context built for no plugin keeps, a first administrator's sign-in link
 * among them, which a plugin of that name would otherwise mint and spend through its context. A
 * map, not an object: a plugin's name is anyone's to choose, and one like `constructor` must not
 * find an object's built-in key.
 */
const RESERVED_NAMES: ReadonlyMap<string, string> = new Map([
  [APP_OWNER, "the site's own permissions"],
  [CORE_SECRETS_OWNER, "Nextly's own secrets"],
]);
