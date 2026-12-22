"use client";

import type { JSX } from "react";

import { Package } from "@admin/components/icons";
import { StatusPage } from "@admin/components/shared/status-page";
import { useT } from "@admin/lib/i18n/I18nProvider";
import { REGISTRY_ENTRIES } from "@admin/lib/plugins/registry/entries";
import type { RegistryPlugin } from "@admin/lib/plugins/registry/types";

/** What the browser tab calls this screen. */
export const PLUGIN_SETTINGS_MISSING_SCREEN = "Plugin Not Installed";

/**
 * The plugin the catalogue says hosts pages in the Settings group `group`,
 * or `undefined` where no plugin it describes does.
 */
export function pluginHostingSettingsGroup(
  group: string,
  catalogue: readonly RegistryPlugin[] = REGISTRY_ENTRIES
): RegistryPlugin | undefined {
  return catalogue.find(entry => entry.settingsGroups?.includes(group));
}

export interface PluginSettingsMissingPageProps {
  /** The Settings group the address names. */
  group: string;
  /** The disabled plugin that declares the group, by name, where one does. */
  disabledPlugin?: string | null;
  /** Where plugins are described; the admin's own catalogue by default. */
  catalogue?: readonly RegistryPlugin[];
}

/**
 * Shown at an address of a page a plugin hosts in Settings when no enabled
 * plugin hosts that page's group: a link followed from the docs, an old
 * bookmark, or another site's admin. It is reached by its address only; no
 * menu offers it. Where a disabled plugin declares the group, it says that
 * plugin is turned off, by name.
 *
 * It names the plugin where the catalogue knows which one hosts the group,
 * and otherwise says only that a plugin is missing, rather than guessing. It
 * names nothing about the site beyond the address the reader already has, so
 * any signed-in reader may be shown it.
 */
/** The words of the page: for a disabled plugin, or one that isn't installed. */
function useMissingWords(
  group: string,
  disabledPlugin: string | null,
  catalogue: readonly RegistryPlugin[] | undefined
): { label: string; title: string; description: string } {
  const t = useT();
  if (disabledPlugin !== null) {
    return {
      label: t("nextly.status.pluginDisabled.label"),
      title: t("nextly.status.pluginDisabled.title"),
      description: t("nextly.status.pluginDisabled.description", {
        plugin: disabledPlugin,
      }),
    };
  }
  const plugin = pluginHostingSettingsGroup(group, catalogue);
  return {
    label: t("nextly.status.pluginMissing.label"),
    title: t("nextly.status.pluginMissing.title"),
    description:
      plugin === undefined
        ? t("nextly.status.pluginMissing.description")
        : t("nextly.status.pluginMissing.descriptionNamed", {
            plugin: plugin.name,
          }),
  };
}

export function PluginSettingsMissingPage({
  group,
  disabledPlugin = null,
  catalogue,
}: PluginSettingsMissingPageProps): JSX.Element {
  const words = useMissingWords(group, disabledPlugin, catalogue);
  return (
    <StatusPage
      visual={
        // A package, as the admin draws a plugin with no icon of its own,
        // in the muted tile the no-access page draws its lock in.
        <div className="flex h-20 w-20 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Package className="h-9 w-9" aria-hidden="true" />
        </div>
      }
      label={words.label}
      title={words.title}
      description={words.description}
    />
  );
}
