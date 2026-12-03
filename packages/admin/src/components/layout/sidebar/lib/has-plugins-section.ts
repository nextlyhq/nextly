import type { AdminCapabilities } from "@admin/types/permissions";

interface PluginsSectionInputs {
  /**
   * True when the panel lists a plugin settings page this user may open but
   * cannot reach through the overview (`pluginSettingsLinks`).
   */
  hasReachablePluginSettings: boolean;
}

/**
 * Whether the Plugins entry appears in the primary rail.
 *
 * The rail item exists to open the plugins panel, so it is shown exactly when
 * that panel has a destination this user can reach. The panel lists its own
 * links and nothing a plugin contributes, so there are two:
 *
 * - `canManageSettings` reaches `/admin/plugins` and the directory, both
 *   guarded by the settings permissions. It needs nothing installed: the page
 *   lists installed plugins and its empty state explains that plugins are
 *   added through the Nextly config, so a project with none still has
 *   somewhere to go.
 * - a plugin settings page a role of the plugin's own may open, which only
 *   this panel links to.
 *
 * Reading a plugin's collection, or being allowed a plugin's menu item, is not
 * an input: those are drawn in the place their plugin puts them, never in this
 * panel, so they would show an entry that opens an empty one.
 *
 * @module components/layout/sidebar/lib/has-plugins-section
 */
export function hasPluginsSection(
  capabilities: Pick<AdminCapabilities, "canManageSettings">,
  inputs: PluginsSectionInputs
): boolean {
  return capabilities.canManageSettings || inputs.hasReachablePluginSettings;
}
