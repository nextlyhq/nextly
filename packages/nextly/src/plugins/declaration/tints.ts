/**
 * The tints a plugin's tile can take: a fixed palette of eight names, each
 * defined for light and dark as admin colour tokens
 * (`--nx-tint-<name>-bg` and `--nx-tint-<name>-fg` in the ui theme). A plugin
 * names one; it never gives a colour value, so every tile stays readable in
 * both themes. In a module of its own that imports nothing, so the format,
 * the definition's type and the admin metadata read the one list. A plugin
 * that names none is drawn in slate, the palette's neutral.
 *
 * @module plugins/declaration/tints
 */

/** @experimental The tints a plugin's tile can take. */
export const PLUGIN_TILE_TINTS = [
  "blue",
  "teal",
  "green",
  "amber",
  "rust",
  "rose",
  "violet",
  "slate",
] as const;

/** @experimental One of the tints a plugin's tile can take. */
export type PluginTileTint = (typeof PLUGIN_TILE_TINTS)[number];

/** @experimental Whether `value` is one of the eight tints. */
export function isPluginTileTint(value: unknown): value is PluginTileTint {
  return (
    typeof value === "string" &&
    (PLUGIN_TILE_TINTS as readonly string[]).includes(value)
  );
}
