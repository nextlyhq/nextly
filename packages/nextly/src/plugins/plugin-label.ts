/**
 * What the admin calls each booted plugin: the one reading of a plugin's
 * display label, shared by everything core says about a plugin by name (the
 * abandoned-delivery alert, a plugin's email to the site's owners).
 *
 * @module plugins/plugin-label
 */
import { isServicesRegistered } from "../di/service-access";
import {
  bootedPlugins,
  getHandlerConfig,
} from "../route-handler/handler-config";

import { bootNameOf } from "./plugin-consent";
import { pluginAdminSlug } from "./plugin-slug";

/** A booted plugin as the admin shows it: its live name and its label. */
export interface BootedPluginLabel {
  name: string;
  label: string;
}

/**
 * The plugins this site booted with turned on, by name, each with the label
 * the admin shows it by; or `undefined` before anything has booted, when
 * there is no plugin list to ask. Every boot publishes its plugin list, after
 * its config transformers ran, in the app and in a command alike, so a start
 * without a plugin is known as soon as it has booted. A plugin turned off
 * (`enabled: false`) is left out.
 *
 * The label is the sidebar's: a site's `admin.pluginOverrides` appearance laid
 * over the plugin's own, field by field as the admin's plugin list lays it,
 * then its label, else its name. The overrides are the route's config, so
 * where the route has not loaded it yet, a plugin is named by its own label.
 * Read here rather than through the admin's plugin list, which would bring
 * the whole plugin admin surface in for one string.
 */
export function bootedPluginLabels():
  | Map<string, BootedPluginLabel>
  | undefined {
  if (!isServicesRegistered()) return undefined;
  const overrides = getHandlerConfig()?.admin?.pluginOverrides;
  return new Map(
    bootedPlugins()
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => {
        // Shown as the admin shows it now, by its live name.
        const appearance = {
          ...plugin.admin?.appearance,
          ...overrides?.[pluginAdminSlug(plugin.name)]?.appearance,
        };
        // Known by the name it booted under, though its `init` may rename it.
        return [
          bootNameOf(plugin),
          { name: plugin.name, label: appearance.label || plugin.name },
        ];
      })
  );
}

/**
 * What the admin calls the plugin booted as `plugin` now: its label, else its
 * name; its name alone before anything has booted.
 */
export function pluginDisplayLabel(plugin: string): string {
  return bootedPluginLabels()?.get(plugin)?.label ?? plugin;
}
