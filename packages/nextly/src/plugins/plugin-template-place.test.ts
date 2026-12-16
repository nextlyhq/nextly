/**
 * The plugin a new author scaffolds names a place for everything it shows, so
 * its first development start warns about nothing and its collection and menu
 * item are drawn in a menu. Nextly's own plugins always name a place, and the
 * scaffold is the first one an author copies.
 *
 * The template is loaded as it ships: its SDK and `nextly/config` imports
 * resolve to this package's source (`template-imports`), the SDK's
 * `definePlugin` being this package's own.
 */
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { PluginDefinition } from "./plugin-context";
import { pluginPlaceWarnings } from "./plugin-landing";

/**
 * The template's plugin module, loaded by a path built at run time, which
 * TypeScript does not follow: the template is its own project, and a static
 * import would pull its files into this package's type check.
 */
const TEMPLATE_PLUGIN = fileURLToPath(
  new URL("../../../../templates/plugin/src/plugin.ts", import.meta.url)
);

/** Whether a value is a plugin definition, as `definePlugin` returns one. */
function isPluginDefinition(value: unknown): value is PluginDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string"
  );
}

describe("the plugin template", () => {
  it("names a place, so a development start warns about nothing of it", async () => {
    const module: Record<string, unknown> = await import(TEMPLATE_PLUGIN);
    const factory = module.myPlugin;
    expect(typeof factory).toBe("function");
    const plugin: unknown = typeof factory === "function" ? factory() : null;
    expect(isPluginDefinition(plugin)).toBe(true);
    if (!isPluginDefinition(plugin)) return;
    expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual([]);
  });
});
