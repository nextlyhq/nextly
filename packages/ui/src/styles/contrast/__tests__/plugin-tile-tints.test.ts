/**
 * Every tint the theme declares for a plugin's tile reads in both themes.
 *
 * The admin draws a plugin's icon in `--nx-tint-<name>-fg` on a solid tile of
 * `--nx-tint-<name>-bg`. The tints are read here from the theme itself, every
 * `--nx-tint-<name>-bg` it declares, rather than from a list kept beside it,
 * so a tint added to the theme is measured without anyone listing it. That
 * each tint a plugin can name has its tokens is the admin's tile test's
 * check, against the palette core declares.
 *
 * Each token is looked for in each rule itself, not in the merged dark map,
 * which would quietly lend a light value to a dark token the theme never
 * declared: a light tile left in dark mode is a pale square on a dark page.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import postcss from "postcss";
import { describe, expect, it } from "vitest";

import { contrastRatio } from "../color";
import { THRESHOLDS } from "../pairings";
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

/** Every tint the light or the dark rule declares a tile or a glyph for. */
const TINTS = [
  ...new Set(
    [...declaredIn(":root"), ...declaredIn(".dark")].flatMap(name => {
      const match = /^--nx-tint-([a-z]+)-(?:bg|fg)$/.exec(name);
      return match?.[1] === undefined ? [] : [match[1]];
    })
  ),
];

describe("the plugin tile tints the theme declares", () => {
  it("are the eight of the approved palette", () => {
    expect([...TINTS].sort()).toEqual([
      "amber",
      "blue",
      "green",
      "rose",
      "rust",
      "slate",
      "teal",
      "violet",
    ]);
  });

  it.each([
    ["light", ":root"],
    ["dark", ".dark"],
  ])("each has its tile and glyph in the %s theme", (_, selector) => {
    const declared = declaredIn(selector);
    const missing = TINTS.flatMap(tint =>
      [`--nx-tint-${tint}-bg`, `--nx-tint-${tint}-fg`].filter(
        token => !declared.has(token)
      )
    );
    expect(missing).toEqual([]);
  });

  it("each glyph clears the graphic minimum on its tile in both themes, with the margins the palette was tuned to", () => {
    const { light, dark } = parseThemeTokens(css);
    const scale = parseThemeScale(css);
    const ratios = (tokens: typeof light) =>
      TINTS.map(tint => {
        const ctx = { tokens, scale };
        return contrastRatio(
          resolveColor(`var(--nx-tint-${tint}-fg)`, ctx),
          resolveColor(`var(--nx-tint-${tint}-bg)`, ctx)
        );
      });
    // Measured on the approved palette: 5.3 to 6.0:1 in light, 8.0 to 8.3:1
    // in dark, against the 3:1 a graphic needs. The floors sit just under the
    // measured values, so a retuned tint that drifts toward 3:1 is seen here
    // before it reaches it.
    for (const ratio of [...ratios(light), ...ratios(dark)]) {
      expect(ratio).toBeGreaterThanOrEqual(THRESHOLDS.ui);
    }
    for (const ratio of ratios(light)) expect(ratio).toBeGreaterThan(5);
    for (const ratio of ratios(dark)) expect(ratio).toBeGreaterThan(7.5);
  });
});
