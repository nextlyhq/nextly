/**
 * Where a plugin's "Open" and "Settings" go for the reader.
 *
 * Pure functions of one plugin's metadata and what the reader may open, so
 * every place that offers the two (the plugins list, a plugin's own page)
 * sends the reader to the same address, and never to one they would be
 * refused at.
 *
 * @module lib/plugins/plugin-destinations
 */
import {
  landingOpensFor,
  pluginLanding,
  type StandaloneLandingReader,
} from "@admin/components/layout/sidebar/lib/standalone-plugin-landing";
import { resolveVisibleMenuItems } from "@admin/lib/plugins/menu";
import { openablePluginSettings } from "@admin/lib/plugins/plugin-settings-permission";
import type { PluginMetadata } from "@admin/types/branding";

/**
 * What deciding a plugin's destinations needs to know of the reader: the
 * collections the admin lists, the reader's capabilities, which decide the
 * collections they may read, and whether they hold a permission, which gates
 * a page or a menu item.
 */
export type PluginDestinationReader = StandaloneLandingReader;

/**
 * Where the plugin's "Open" goes: its main page (`landing`) where the reader
 * may open it, else the first of its pages the reader may open, tried in the
 * order a standalone plugin's rail item tries them (`pluginLanding`): its
 * first collection the reader may read, then its first menu item they may
 * open. Every menu item counts, wherever it is placed, a placed-nowhere one
 * included: "Open" is a way to the plugin's pages, not a menu. `undefined`
 * when nothing of the plugin's opens for the reader.
 */
export function pluginOpenDestination(
  plugin: PluginMetadata,
  reader: PluginDestinationReader
): string | undefined {
  return pluginLanding(
    plugin,
    reader,
    resolveVisibleMenuItems([plugin], reader.can)
  );
}

/**
 * Where the plugin's "Settings" goes: the settings page it marks
 * (`settingsPage`) where the reader may open it, by the permission the page
 * asks; else where Settings goes for a plugin that marks none, the settings
 * page core draws from its `settings` component, where the reader may open
 * that (`openablePluginSettings`). `undefined` when neither opens for them.
 */
export function pluginSettingsDestination(
  plugin: PluginMetadata,
  reader: PluginDestinationReader
): string | undefined {
  if (
    plugin.settingsPage !== undefined &&
    landingOpensFor(plugin, plugin.settingsPage, reader)
  ) {
    return plugin.settingsPage;
  }
  return openablePluginSettings([plugin], reader.can)[0]?.href;
}
