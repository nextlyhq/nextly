/**
 * The tile a plugin's icon sits on: the tint the plugin names, drawn from the
 * theme's tokens for that tint; slate when it names none or a name outside
 * the eight; and flat, with nothing but its tint and its glyph.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  PLUGIN_TILE_TINTS,
  PluginTile,
} from "@admin/components/shared/plugin-tile";

const SEO = { appearance: { icon: "Search" } };

function tileOf(tint?: string) {
  const { container } = render(
    <PluginTile plugin={SEO} tint={tint} fallback="Package" />
  );
  const tile = container.firstElementChild as HTMLElement;
  return tile;
}

describe("PluginTile", () => {
  it("offers the eight tints of the palette", () => {
    expect([...PLUGIN_TILE_TINTS]).toEqual([
      "blue",
      "teal",
      "green",
      "amber",
      "rust",
      "rose",
      "violet",
      "slate",
    ]);
  });

  it.each(PLUGIN_TILE_TINTS)(
    "draws the %s tile and glyph from the theme's tokens",
    tint => {
      const tile = tileOf(tint);
      expect(tile.dataset.tint).toBe(tint);
      expect(tile.style.backgroundColor).toBe(`var(--nx-tint-${tint}-bg)`);
      expect(tile.style.color).toBe(`var(--nx-tint-${tint}-fg)`);
    }
  );

  it("draws slate when the plugin names no tint", () => {
    const tile = tileOf(undefined);
    expect(tile.dataset.tint).toBe("slate");
    expect(tile.style.backgroundColor).toBe("var(--nx-tint-slate-bg)");
  });

  it("draws slate for a name outside the eight, never the value it was given", () => {
    for (const named of ["purple", "#ff0000", "toString"]) {
      const tile = tileOf(named);
      expect(tile.dataset.tint).toBe("slate");
      expect(tile.style.backgroundColor).toBe("var(--nx-tint-slate-bg)");
    }
  });

  it("holds the plugin's own glyph, and is flat: no border, shadow or gradient", () => {
    const tile = tileOf("blue");
    expect(tile.querySelector(".lucide-search")).not.toBeNull();
    expect(tile.className).not.toMatch(/\b(border|shadow|ring|bg-gradient)/);
    expect(tile.style.backgroundImage).toBe("");
    // Decorative: the plugin's name sits beside it.
    expect(tile.getAttribute("aria-hidden")).toBe("true");
  });
});
