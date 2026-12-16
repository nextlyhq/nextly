/**
 * The tile a plugin's icon sits on: the tint the plugin names, drawn from the
 * theme's tokens for that tint; slate when it names none or a name outside
 * the eight; and flat, with nothing but its tint and its glyph.
 *
 * The palette is core's (`PLUGIN_TILE_TINTS`, the one a declaration may
 * name), so each tint is checked against the theme here: the ui package's
 * contrast test measures every tint the theme declares, and this holds that
 * the theme declares every tint a plugin can name.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { render } from "@testing-library/react";
import { PLUGIN_TILE_TINTS } from "nextly/config";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

import { PluginTile } from "@admin/components/shared/plugin-tile";

const THEME = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../ui/src/styles/theme.css"
);

/** The custom properties the theme declares directly in one rule. */
function declaredIn(selector: string): Set<string> {
  const names = new Set<string>();
  postcss.parse(readFileSync(THEME, "utf8")).walkRules(rule => {
    if (rule.selector !== selector) return;
    rule.walkDecls(decl => {
      if (decl.prop.startsWith("--")) names.add(decl.prop);
    });
  });
  return names;
}

const SEO = { appearance: { icon: "Search" } };

function tileOf(tint?: string) {
  const { container } = render(
    <PluginTile plugin={SEO} tint={tint} fallback="Package" />
  );
  const tile = container.firstElementChild as HTMLElement;
  return tile;
}

describe("PluginTile", () => {
  it("draws the eight tints of core's palette", () => {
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

  it.each([
    ["light", ":root"],
    ["dark", ".dark"],
  ])(
    "finds each tint's tile and glyph declared in the %s theme",
    (_, selector) => {
      const declared = declaredIn(selector);
      const missing = PLUGIN_TILE_TINTS.flatMap(tint =>
        [`--nx-tint-${tint}-bg`, `--nx-tint-${tint}-fg`].filter(
          token => !declared.has(token)
        )
      );
      expect(missing).toEqual([]);
    }
  );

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
