/**
 * The place a plugin's menu item or page is drawn in.
 *
 * @module lib/plugins/plugin-place
 */
import type { PluginNavSectionMeta } from "@admin/types/branding";

/** The places there are, and nothing else: there is no Plugins place. */
const PLUGIN_PLACES: ReadonlySet<string> = new Set<PluginNavSectionMeta>([
  "standalone",
  "collections",
  "singles",
  "users",
  "settings",
  "none",
]);

/**
 * Where a plugin's item or page is drawn: what it names itself, else what its
 * plugin names. The server already sends each one resolved; the deferral to
 * the plugin is for an older server that sends items without one.
 *
 * Anything that names no place there is, a retired "plugins", "media" or
 * "dashboard" from an older server included, is no place: drawn in no menu
 * rather than guessed into one. A place never grants access; who may open an
 * item is its `requiredPermission`'s business alone.
 */
export function pluginPlace(
  declared: string | undefined,
  pluginPlacement: string | undefined
): PluginNavSectionMeta {
  const chosen = declared ?? pluginPlacement;
  return chosen !== undefined && PLUGIN_PLACES.has(chosen)
    ? (chosen as PluginNavSectionMeta)
    : "none";
}

/**
 * Whether the plugin itself is placed in the main menu, so its own entry
 * there lists its collections. A plugin placed elsewhere, with only some of
 * its items in the main menu, keeps its collections in its own place: its
 * entry neither lists nor claims them.
 */
export function isPlacedInMainMenu(plugin: { placement?: string }): boolean {
  return pluginPlace(undefined, plugin.placement) === "standalone";
}

/**
 * Whether the plugin has an item of its own in the main menu: it places
 * itself there, or one of its menu items or pages is placed there on its own
 * (a place is chosen per item, so a plugin living under Settings can still
 * put one page in the main menu). Its rail entry and panel then hold exactly
 * those.
 */
export function hasMainMenuPlace(plugin: {
  placement?: string;
  menu?: readonly { section?: string }[];
  pages?: readonly { section?: string }[];
}): boolean {
  const placed = (entry: { section?: string }) =>
    pluginPlace(entry.section, plugin.placement) === "standalone";
  return (
    isPlacedInMainMenu(plugin) ||
    (plugin.menu ?? []).some(placed) ||
    (plugin.pages ?? []).some(placed)
  );
}
