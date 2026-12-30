/**
 * Folding every plugin's `contributes.runKinds` into the site's one run kind
 * registry, at boot.
 *
 * A kind is code a stored run names by its kind's name, so which code runs a
 * run must never depend on load order or on which plugins happen to start.
 * Two rules hold that, and each refuses the boot that breaks it, naming the
 * plugin, rather than leaving a run to whichever kind registered first:
 *
 * - A plugin's kind is named in its own namespace: its slug and a dot
 *   (`isInPluginNamespace`, the rule its events and hook points keep), so a
 *   name says whose it is and no plugin can declare one under another's.
 * - A name is taken once: by core's kinds, which are registered first, or by
 *   one plugin. The registry refuses a second kind under a taken name.
 *
 * The registry records which plugin declared each kind, which is what the
 * plugin's own `ctx.services.runs` asks before it starts, reads or steers a
 * run.
 *
 * @module plugins/runs/collect-run-kinds
 */

import type { RunKindRegistry } from "../../domains/data/runs/run-kinds";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../plugin-context";
import { isInPluginNamespace, pluginAdminSlug } from "../plugin-slug";

/**
 * Register every enabled plugin's run kinds in `registry`, which already
 * holds core's. A disabled plugin contributes none, as it contributes no job:
 * its code was never set up, and a run of its kind waits, as a run of a kind
 * no instance knows does, until it is turned back on.
 *
 * @throws NextlyError (`INVALID_INPUT`) for a kind outside its plugin's
 *   namespace, or under a name already taken.
 */
export function registerPluginRunKinds(
  registry: RunKindRegistry,
  plugins: readonly PluginDefinition[]
): void {
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const kind of plugin.contributes?.runKinds ?? []) {
      checkPluginKindName(registry, plugin.name, kind.kind);
      registry.register(kind, { plugin: plugin.name });
    }
  }
}

/**
 * Refuse a plugin's kind named outside its namespace, or under a name
 * already taken, naming the plugin and, for a taken name, who holds it.
 */
function checkPluginKindName(
  registry: RunKindRegistry,
  plugin: string,
  given: unknown
): void {
  const name = typeof given === "string" ? given.trim() : "";
  if (!isInPluginNamespace(plugin, name)) {
    throw NextlyError.invalidInput({
      message: `The plugin "${plugin}" declares the run kind "${name}", which is outside its namespace: a plugin's run kind is named "${pluginAdminSlug(plugin)}.<name>".`,
      logContext: { plugin, kind: name },
    });
  }
  if (registry.get(name) === undefined) return;
  const holder = registry.pluginOf(name);
  throw NextlyError.invalidInput({
    message: `The plugin "${plugin}" declares the run kind "${name}", a name already taken by ${holder === undefined ? "Nextly" : `the plugin "${holder}"`}. Run kind names are unique.`,
    logContext: { plugin, kind: name, takenBy: holder ?? "core" },
  });
}
