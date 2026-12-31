/**
 * The labels of the plugins' settings rows, as the plugins label their keys.
 *
 * Every plugin's settings live in one core table, one row per top-level key
 * (`nextly_plugin_settings`). Core labels a row secret when the plugin
 * declared a secret inside it; a secret stays secret whatever the plugin
 * says, so a label can never let a sealed value out. Every other row takes
 * the label its plugin gives its key (a report it keeps is runtime, a list
 * of people's addresses personal, a setting of this site alone runtime kept
 * in backups), and a key its plugin labels nothing stays home and the writer
 * is told, as any unlabelled plugin value does. That holds for a plugin that
 * labels no key at all: a setting is the plugin's to understand, so one it
 * says nothing about never leaves on core's guess (a production report could
 * otherwise reach another site).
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
      // A plugin that labels none of its keys leaves each one unlabelled.
      if (typeof owner !== "string" || !Object.hasOwn(declared, owner)) {
        return null;
      }
      return labelOfKey(declared[owner], row.key);
    },
    nameOf: row => `${String(row.owner)}: ${String(row.key)}`,
  };
  return {
    ...SETTINGS,
    why: `${SETTINGS.why}; each other row as its plugin labels its key, and one it labels nothing stays home`,
    rows,
  };
}
