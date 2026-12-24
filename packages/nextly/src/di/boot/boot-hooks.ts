/**
 * The hooks a config declares, registered at boot, and the Direct API bound
 * to the registered services.
 */

import { requireNextly } from "../../direct-api/nextly";
import { registerStoredFileDeletion } from "../../domains/files/delete-stored-file";
import { collectPluginContributedSlugs } from "../../domains/webhooks/recording-provenance";
import type { HookRegistry } from "../../hooks/hook-registry";
import { registerCollectionHooks } from "../../hooks/register-collection-hooks";
import { registerSingleHooks } from "../../hooks/register-single-hooks";
import { createSanitizationHook } from "../../hooks/sanitization-hooks";
import type { PluginDefinition } from "../../plugins/plugin-context";
import type { Logger } from "../../services/shared";
import { container } from "../container";

import type { NextlyServiceConfig } from "./service-config";

/**
 * Register the global sanitization hook, then the hooks the config declares
 * on its collections and singles.
 */
export function registerGlobalHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  const sanitizationHandler = createSanitizationHook(
    transformedConfig.security?.sanitization
  );
  hookRegistry.register("beforeCreate", "*", sanitizationHandler);
  hookRegistry.register("beforeUpdate", "*", sanitizationHandler);
  // A private file's bytes go with its entry: deleting the entry first would
  // leave them in storage with nothing pointing at them.
  registerStoredFileDeletion(hookRegistry);
  logger.info?.(
    `Input sanitization hook registered (enabled: ${transformedConfig.security?.sanitization?.enabled !== false})`
  );

  // Registered after plugins initialize, because a hook may reach the Direct
  // API through `req.nextly` and that binding does not exist until service
  // registration returns -- registering earlier would hand a hook an API that
  // is not there yet. The consequence is that a plugin's `init` writing
  // through the managed services does so before these hooks exist.
  // Noted before the config's own handlers go in, so a handler it declares
  // for the first time during a later reload lands where this boot would have
  // put it rather than wherever appending happens to leave it.
  hookRegistry.markConfigRegistrationPoint();

  registerConfigCollectionHooks(
    hookRegistry,
    transformedConfig,
    transformedPlugins,
    logger
  );
  registerConfigSingleHooks(
    hookRegistry,
    transformedConfig,
    transformedPlugins,
    logger
  );
}

/** Register the hooks declared on code-first collections. */
function registerConfigCollectionHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  if (
    !transformedConfig.collections ||
    transformedConfig.collections.length === 0
  ) {
    return;
  }
  const disabledCollectionSlugs = collectPluginContributedSlugs(
    transformedPlugins.filter(plugin => plugin.enabled === false),
    "collections"
  );
  const hookedCollections = transformedConfig.collections.filter(
    collection => !disabledCollectionSlugs.has(collection.slug)
  );
  const collectionHooks = registerCollectionHooks(
    hookedCollections,
    hookRegistry
  );
  logger.info?.(
    `Registered ${collectionHooks.totalHooks} hook(s) for ${collectionHooks.collections.length} collection(s)`
  );
}

/**
 * Register hooks declared on code-first Singles so they run on the read and
 * update paths for every consumer (Direct API, REST, tests), not only apps
 * that use the scaffolded init helper. `registerServices` runs once per
 * process, so a plain append never double-registers; it also leaves hooks a
 * plugin registered under the same `single:<slug>` namespace untouched (a
 * clear-then-register would wipe those).
 */
function registerConfigSingleHooks(
  hookRegistry: HookRegistry,
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  logger: Logger
): void {
  if (!transformedConfig.singles || transformedConfig.singles.length === 0) {
    return;
  }
  // A disabled plugin's contributions stay in `transformedConfig` so the
  // schema is deterministic, but the plugin lifecycle's behavior-skip
  // contract means its runtime hooks must NOT run. Skip singles a disabled
  // plugin contributed; app and enabled-plugin singles register normally.
  const disabledSingleSlugs = collectPluginContributedSlugs(
    transformedPlugins.filter(plugin => plugin.enabled === false),
    "singles"
  );
  const hookedSingles = transformedConfig.singles.filter(
    single => !disabledSingleSlugs.has(single.slug)
  );
  const singleHooks = registerSingleHooks(hookedSingles, hookRegistry);
  logger.info?.(
    `Registered ${singleHooks.totalHooks} hook(s) for ${singleHooks.singles.length} single(s)`
  );
}

/**
 * Bind the Direct API for hook contexts.
 *
 * `req.nextly` is how a hook reaches other collections, and the collections
 * guide's own examples use it. It resolved through this container binding,
 * which `requireNextly()` created as a side effect of its FIRST call -- so a
 * process that never called it handed every hook `undefined`. A REST or admin
 * write does not call it, which made the documented handle absent on exactly
 * the paths hooks run on most.
 *
 * Registered here instead, where service wiring belongs, so the binding
 * exists from boot. The factory is lazy: `requireNextly()` still builds the
 * instance on first resolution, and still returns the current one afterwards,
 * so `resetNextlyInstance()` keeps working for tests.
 */
export function bindDirectApi(): void {
  if (!container.has("nextlyDirectAPI")) {
    container.register("nextlyDirectAPI", () => requireNextly());
  }
}
