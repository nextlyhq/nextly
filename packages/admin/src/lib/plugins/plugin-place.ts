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
