/**
 * Every tint a plugin's tile can take exists in both themes, and its glyph
 * reads on its tile in both.
 *
 * A plugin names one of eight tints and the admin draws its icon in
 * `--nx-tint-<name>-fg` on a solid tile of `--nx-tint-<name>-bg`. A tint
 * missing from the light rule resolves to nothing, and one missing from the
 * dark rule keeps its light tile in dark mode, a pale square on a dark page:
 * both look like a choice rather than a defect. So each of the sixteen tokens
 * is looked for in each rule itself, not in the merged dark map, which would
 * quietly lend a light value to a dark token the theme never declared.
 *
 * The glyph's 3:1 is asserted with every other pairing in
 * `token-contrast.test.ts`; this checks those pairings cover each tint, so a
 * tint added to the palette without one cannot pass unmeasured.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import postcss from "postcss";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "../color";
import { PAIRINGS, PLUGIN_TILE_TINTS } from "../pairings";
import { parseThemeScale, parseThemeTokens } from "../parse-theme";
import { resolveColor } from "../resolve";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../../theme.css"), "utf8");

/** The custom properties declared directly in the rule with this selector. */
function declaredIn(selector: string): Set<string> {
  const names = new Set<string>();
  postcss.parse(css).walkRules(rule => {
    if (rule.selector !== selector) return;
    rule.walkDecls(decl => {
      if (decl.prop.startsWith("--")) names.add(decl.prop);
    });
  });
  return names;
}

const TOKENS = PLUGIN_TILE_TINTS.flatMap(tint => [
  `--nx-tint-${tint}-bg`,
  `--nx-tint-${tint}-fg`,
]);

describe("the plugin tile tints", () => {
  it("are the eight the palette names", () => {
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
  ])("each has its tile and glyph declared in the %s theme", (_, selector) => {
    const declared = declaredIn(selector);
    expect(TOKENS.filter(token => !declared.has(token))).toEqual([]);
  });

  it("each has a glyph pairing the contrast check asserts", () => {
    const paired = new Set(
      PAIRINGS.filter(pairing => pairing.kind === "ui").map(
        pairing => `${pairing.fg} on ${pairing.bg}`
      )
    );
    expect(
      PLUGIN_TILE_TINTS.filter(
        tint => !paired.has(`--nx-tint-${tint}-fg on --nx-tint-${tint}-bg`)
      )
    ).toEqual([]);
  });

  it("each glyph clears 3:1 on its tile in both themes, with the margins the palette was tuned to", () => {
    const { light, dark } = parseThemeTokens(css);
    const scale = parseThemeScale(css);
    const ratios = (tokens: typeof light) =>
      PLUGIN_TILE_TINTS.map(tint => {
        const ctx = { tokens, scale };
        return contrastRatio(
          resolveColor(`var(--nx-tint-${tint}-fg)`, ctx),
          resolveColor(`var(--nx-tint-${tint}-bg)`, ctx)
        );
      });
    // Measured on the approved palette: 5.3 to 6.0:1 in light, 8.0 to 8.3:1
    // in dark. The floors sit just under those, so a retuned tint that drops
    // toward the 3:1 minimum is seen here before it reaches it.
    for (const ratio of ratios(light)) expect(ratio).toBeGreaterThan(5);
    for (const ratio of ratios(dark)) expect(ratio).toBeGreaterThan(7.5);
  });
});
