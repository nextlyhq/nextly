/**
 * The labels of the plugins' settings rows, as the plugins label their keys.
 *
 * Every plugin's settings live in one core table, one row per top-level key
 * (`nextly_plugin_settings`). Core labels a row secret when the plugin
 * declared a secret inside it, and leaves the rest to the columns, which say
 * settings. A plugin that labels its keys changes the second half for its
 * own rows: a key it labels takes that label (a report it keeps is runtime,
 * a list of people's addresses personal), and a key it leaves unlabelled
 * stays home and the writer is told, as any unlabelled value does. A secret
 * stays secret whatever the plugin says, so a label can never let a sealed
 * value out. A plugin that labels no key keeps core's labels.
 *
 * @module domains/data/secrets/plugin-settings-labels
 */

import {
  CORE_LABELS,
  type RowLabel,
  type RowLabels,
  type TableLabels,
} from "./core-labels";

/** Each plugin's settings keys' labels, by plugin name and then by key. */
export type PluginSettingsLabels = Readonly<
  Record<string, Readonly<Record<string, RowLabel>>>
>;

/** The settings table, as core labels it. */
const SETTINGS: TableLabels = CORE_LABELS.nextly_plugin_settings;

/** A key's label, read as own keys only so `toString` finds none. */
function labelOfKey(
  labels: Readonly<Record<string, RowLabel>>,
  key: unknown
): RowLabel | null {
  return typeof key === "string" && Object.hasOwn(labels, key)
    ? labels[key]
    : null;
}

/**
 * The settings table's labels with the plugins' own keys labelled as they
 * declare them. Core's row rule answers first, so a row holding a secret
 * stays secret.
 */
export function pluginSettingsTableLabels(
  declared: PluginSettingsLabels
): TableLabels {
  const core = SETTINGS.rows;
  const rows: RowLabels = {
    decidedBy: core?.decidedBy ?? "is_secret",
    labelFor(value, row) {
      const fromCore = core?.labelFor(value, row);
      if (fromCore !== undefined) return fromCore;
      const owner = row.owner;
      if (typeof owner !== "string" || !Object.hasOwn(declared, owner)) {
        return undefined;
      }
      return labelOfKey(declared[owner], row.key);
    },
    nameOf: row => `${String(row.owner)}: ${String(row.key)}`,
  };
  return {
    ...SETTINGS,
    why: `${SETTINGS.why}; a plugin that labels its keys has each of its rows labelled so`,
    rows,
  };
}
