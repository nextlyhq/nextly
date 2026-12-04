/**
 * The standalone plugins the reader may see in the rail.
 *
 * A plugin naming collections is shown where the reader may read one of them,
 * as the server's answer about those collections decides: the same answer
 * their navigation and routes follow, so the rail never offers a section whose
 * every collection is refused, or hides one the answer allows. A plugin naming
 * none is shown with the settings, as before.
 *
 * Either is also shown to a reader who may open one of the items of its own
 * panel, by that item's own permission: a plugin of pages is reached by the
 * people its pages let in, whether or not they hold a Settings grant. The
 * place grants nothing: a reader who may open none of them gains no entry,
 * and each page still refuses whoever its own permission refuses.
 *
 * @module components/layout/sidebar/lib/standalone-plugins-visible-to
 */
import { resolveVisibleMenuItems } from "@admin/lib/plugins/menu";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { PluginMetadata } from "@admin/types/branding";
import type { AdminCapabilities } from "@admin/types/permissions";

export function standalonePluginsVisibleTo<
  P extends { name: string; collections?: readonly string[] },
>(
  plugins: readonly P[],
  capabilities: Pick<AdminCapabilities, "collections" | "canViewSettings">,
  /** The reader's permission check, for the items of each plugin's panel. */
  can?: (permission: string) => boolean
): P[] {
  return plugins.filter(plugin => {
    const named = plugin.collections ?? [];
    const byCollections =
      named.length === 0
        ? capabilities.canViewSettings
        : named.some(slug => capabilities.collections[slug]?.canRead === true);
    return byCollections || (can !== undefined && opensAnItem(plugin, can));
  });
}

/** Whether the reader may open one of the items of the plugin's own panel. */
function opensAnItem(
  plugin: { name: string },
  can: (permission: string) => boolean
): boolean {
  return (
    resolveVisibleMenuItems(
      [plugin as PluginMetadata],
      can,
      `standalone-${pluginSlug(plugin.name)}`
    ).length > 0
  );
}
