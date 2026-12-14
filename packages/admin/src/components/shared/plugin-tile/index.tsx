/**
 * A plugin's icon on a solid tile of its tint, as the Plugins screen draws a
 * plugin wherever it lists one.
 *
 * The plugin names one of eight tints, never a colour; the theme defines each
 * for light and dark as `--nx-tint-<name>-bg` (the tile) and
 * `--nx-tint-<name>-fg` (the glyph), tuned so the glyph clears 3:1 on its
 * tile in both. A plugin naming no tint, or a name outside the eight, gets
 * slate, the palette's neutral. The tile is flat: no gradient, glow or
 * border. It is decorative, since the plugin's name always sits beside it.
 *
 * Only the Plugins screen draws tiles; the rail's icons stay one colour.
 *
 * @experimental The tile and its tints are new with plugin installs.
 * @module components/shared/plugin-tile
 */
import type React from "react";

import { PluginIcon } from "@admin/components/shared/plugin-icon";
import { cn } from "@admin/lib/utils";
import type { PluginMetadata } from "@admin/types/branding";

/** The tints a tile can take, as a plugin names them. */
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

/** One of the tints a tile can take. */
type PluginTileTint = (typeof PLUGIN_TILE_TINTS)[number];

/**
 * Each tint's tile and glyph, written out in full so each token the tile
 * reads is one the theme declares and the admin's token check can see.
 */
const TINT_COLOURS: Record<PluginTileTint, { bg: string; fg: string }> = {
  blue: { bg: "var(--nx-tint-blue-bg)", fg: "var(--nx-tint-blue-fg)" },
  teal: { bg: "var(--nx-tint-teal-bg)", fg: "var(--nx-tint-teal-fg)" },
  green: { bg: "var(--nx-tint-green-bg)", fg: "var(--nx-tint-green-fg)" },
  amber: { bg: "var(--nx-tint-amber-bg)", fg: "var(--nx-tint-amber-fg)" },
  rust: { bg: "var(--nx-tint-rust-bg)", fg: "var(--nx-tint-rust-fg)" },
  rose: { bg: "var(--nx-tint-rose-bg)", fg: "var(--nx-tint-rose-fg)" },
  violet: { bg: "var(--nx-tint-violet-bg)", fg: "var(--nx-tint-violet-fg)" },
  slate: { bg: "var(--nx-tint-slate-bg)", fg: "var(--nx-tint-slate-fg)" },
};

/** The tint a tile is drawn in: the one named when it is one of the eight, else slate. */
function tileTint(named: unknown): PluginTileTint {
  // Matched against the list, not the colour table, so an inherited key such
  // as `toString` is not read as a tint.
  return PLUGIN_TILE_TINTS.find(tint => tint === named) ?? "slate";
}

/** The two sizes the Plugins screen draws: a row or card, and a page header. */
const SIZES = {
  md: { tile: "size-9 rounded-lg", glyph: "size-[18px]" },
  lg: { tile: "size-12 rounded-xl", glyph: "size-[22px]" },
} as const;

interface PluginTileProps {
  /** The plugin whose icon the tile holds. Only `appearance` is read. */
  plugin: Pick<PluginMetadata, "appearance">;
  /** The tint the plugin names. Absent or unknown, the tile is slate. */
  tint?: string;
  /** The icon to draw when the plugin names none. */
  fallback: string;
  /** `md` on rows and cards, `lg` in a plugin page's header. */
  size?: keyof typeof SIZES;
  className?: string;
}

/** A plugin's icon on a solid tile of its tint. */
export function PluginTile({
  plugin,
  tint,
  fallback,
  size = "md",
  className,
}: PluginTileProps): React.ReactElement {
  const drawn = tileTint(tint);
  const colours = TINT_COLOURS[drawn];
  return (
    <span
      aria-hidden="true"
      data-tint={drawn}
      className={cn(
        "grid shrink-0 place-items-center",
        SIZES[size].tile,
        className
      )}
      style={{ backgroundColor: colours.bg, color: colours.fg }}
    >
      <PluginIcon
        plugin={plugin}
        fallback={fallback}
        className={SIZES[size].glyph}
      />
    </span>
  );
}
