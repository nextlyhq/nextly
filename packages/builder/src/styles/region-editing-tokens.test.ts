import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * The colours of a region edited in place: the amber bar above the canvas,
 * its Done, and the dim over the rest of the page. Each comes from the
 * editor's tokens; the bar is the warning pair, whose words read at WCAG AA
 * (4.5:1) in both themes. The dim
 * is the editor's own well, made see-through and drawn by the chrome over
 * the page: no rule here reaches the page's own colours.
 *
 * jsdom computes no colours, so this reads the compiled sheet's sources and
 * resolves each token to the literal it names, then measures the contrast.
 *
 * @module region-editing-tokens.test
 */

const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, "");

const CHROME = stripComments(
  chromeStylesheetSource(url => readFileSync(fileURLToPath(url), "utf8"))
);

/** The body of the first rule whose prelude matches `prelude`. */
function ruleBody(prelude: RegExp): string {
  const match = prelude.exec(CHROME);
  if (match === null) throw new Error(`no rule matching ${prelude}`);
  const open = CHROME.indexOf("{", match.index);
  let depth = 1;
  let close = open + 1;
  for (; close < CHROME.length && depth > 0; close += 1) {
    if (CHROME[close] === "{") depth += 1;
    else if (CHROME[close] === "}") depth -= 1;
  }
  return CHROME.slice(open + 1, close - 1);
}

/** A custom property's declared value in a rule body. */
function declared(body: string, property: string): string | undefined {
  const match = new RegExp(`${property}\\s*:\\s*([^;]+);`).exec(body);
  return match?.[1]?.replace(/\s+/g, " ").trim();
}

/** The editor's token rules: light, dark, and the constants both read. */
const LIGHT = ruleBody(
  /^\.nx-builder-tokens,\s*\.nx-builder-chrome,\s*:where/m
);
const DARK = ruleBody(/^\.dark \.nx-builder-tokens,/m);
const CONSTANTS = ruleBody(
  /^\.nx-builder-tokens,\s*\.nx-builder-chrome,\s*\.nx-canvas-layer\s*\{/m
);

type Theme = "light" | "dark";

/** A token's value in a theme: the dark rule's where it declares one. */
function lookup(name: string, theme: Theme): string {
  const value =
    (theme === "dark" ? declared(DARK, name) : undefined) ??
    declared(LIGHT, name) ??
    declared(CONSTANTS, name);
  if (value === undefined) throw new Error(`${name} is not declared`);
  return value;
}

/** A token resolved through `var()` to the literal `#rrggbb` it ends in. */
function hexOf(name: string, theme: Theme): string {
  const value = lookup(name, theme);
  const reference = /^var\((--[\w-]+)\)$/.exec(value);
  if (reference !== null) return hexOf(reference[1] ?? "", theme);
  expect(value, `${name} (${theme})`).toMatch(/^#[0-9a-f]{6}$/i);
  return value;
}

/** A `#rrggbb` value's relative luminance, per WCAG 2.2. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map(at => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = channels as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

describe("the bar over a region edited in place", () => {
  it("is the warning amber: the amber plate and its amber words", () => {
    // The pair the editor's other warnings read in, whose words hold 4.5:1
    // on the plate in both themes. Measured in the browser, by axe's
    // colour-contrast rule over the bar in builder-edit-header-in-place.spec,
    // since the pair is mixed from the admin's warning and no literal here.
    expect(lookup("--nx-builder-region-bar", "light")).toBe(
      "var(--nx-builder-warning-ground)"
    );
    expect(lookup("--nx-builder-region-bar-text", "light")).toBe(
      "var(--nx-builder-warning-text)"
    );
    // One declaration: the warning tokens it reads follow the dark theme.
    expect(declared(DARK, "--nx-builder-region-bar")).toBeUndefined();
    expect(declared(DARK, "--nx-builder-region-bar-text")).toBeUndefined();
  });

  it("is edged in the warning amber", () => {
    const bar = ruleBody(/^\.nx-region-bar\s*\{/m);
    expect(bar).toMatch(
      /border-bottom:\s*2px solid var\(--nx-builder-warning\)/
    );
  });

  it("draws the bar and its Done in those tokens, Done the other way round", () => {
    const bar = ruleBody(/^\.nx-region-bar\s*\{/m);
    expect(bar).toMatch(/background:\s*var\(--nx-builder-region-bar\)/);
    expect(bar).toMatch(/color:\s*var\(--nx-builder-region-bar-text\)/);
    // The same pair swapped, so Done reads at the bar's own ratio.
    const done = ruleBody(/^\.nx-region-bar__done\s*\{/m);
    expect(done).toMatch(/background:\s*var\(--nx-builder-region-bar-text\)/);
    expect(done).toMatch(/color:\s*var\(--nx-builder-region-bar\)/);
  });
});

describe("the ring on the region edited", () => {
  it("is the warning amber, with the halo inside it so it reads over any site", () => {
    const ring = ruleBody(/^\.nx-region-scrim__ring\s*\{/m);
    expect(ring.replace(/\s+/g, " ")).toMatch(
      /box-shadow: inset 0 0 0 2px var\(--nx-region-ring\), inset 0 0 0 4px var\(--nx-builder-halo\)/
    );
  });

  it("takes its amber from the page's ground, not the admin's theme", () => {
    // Over a light page the deep amber, over a dark one the light amber,
    // whatever theme the admin is in: the admin's own warning is the bright
    // amber in a dark admin, which a white header would wash out.
    const light = ruleBody(/^\.nx-region-scrim__ring\s*\{/m);
    const dark = ruleBody(
      /^\.nx-region-scrim__ring\[data-nx-page-scheme="dark"\]\s*\{/m
    );
    expect(declared(light, "--nx-region-ring")).toBe(
      "var(--nx-builder-warning-on-light)"
    );
    expect(declared(dark, "--nx-region-ring")).toBe(
      "var(--nx-builder-warning-on-dark)"
    );
    expect(CHROME).not.toMatch(
      /--nx-region-ring:\s*var\(--nx-builder-warning\)/
    );
  });

  // The page's own canvas where nothing paints a ground: white in the light
  // scheme and the near-black a browser paints in the dark one.
  it.each([
    ["light", "light", "--nx-builder-warning-on-light", "#ffffff"],
    ["dark", "light", "--nx-builder-warning-on-light", "#ffffff"],
    ["light", "dark", "--nx-builder-warning-on-dark", "#121212"],
    ["dark", "dark", "--nx-builder-warning-on-dark", "#121212"],
  ] as const)(
    "reads at 3:1 on its ground: a %s admin over a %s header",
    (theme, _ground, ring, ground) => {
      expect(contrast(hexOf(ring, theme), ground)).toBeGreaterThanOrEqual(3);
    }
  );
});

describe("the dim over the rest of the page", () => {
  it("is the editor's well made see-through, from tokens, in both themes", () => {
    // Declared once, over the well, which each theme sets: the light well in
    // light and the dark one in dark.
    expect(lookup("--nx-builder-region-dim", "light")).toMatch(
      /^color-mix\(\s*in oklch, var\(--nx-builder-well\) \d+%, transparent\s*\)$/
    );
    expect(declared(DARK, "--nx-builder-well")).toBeDefined();
    expect(declared(LIGHT, "--nx-builder-well")).toBeDefined();
  });

  it("is drawn by the chrome over the page, never by a rule on the page", () => {
    const dim = ruleBody(/^\.nx-region-scrim__dim\s*\{/m);
    expect(dim).toMatch(/background:\s*var\(--nx-builder-region-dim\)/);
    // No filter or opacity on anything of the page's: the page keeps its own
    // colours, under a scrim.
    expect(CHROME).not.toMatch(
      /nx-canvas-page-part[^{]*\{[^}]*(opacity|filter)/
    );
  });
});

describe("the banner over a component's own view", () => {
  it("is tinted with the warning amber, in both themes", () => {
    // Every bar for an edit that reaches many pages is amber: the header's
    // and footer's bar, and this banner.
    const light = ruleBody(/^\.nx-component-banner\s*\{/m);
    const dark = ruleBody(/^\.dark \.nx-component-banner,/m);
    for (const body of [light, dark]) {
      for (const tint of [
        "--nx-component-banner-wash",
        "--nx-component-banner-line",
      ]) {
        expect(declared(body, tint)).toMatch(/var\(--nx-builder-warning\)/);
        expect(declared(body, tint)).not.toMatch(/--nx-builder-component\b/);
      }
    }
  });
});

describe("the style box in the right panel", () => {
  it("keeps its green while a shared style is edited", () => {
    // Not a bar over the canvas: a style's own box, in the shared style's
    // green.
    const box = ruleBody(
      /^\.nx-editing-bar__target\[data-tone="shared"\]\s*\{/m
    );
    expect(box).toMatch(
      /background:\s*var\(--nx-builder-target-shared-ground\)/
    );
    expect(box).not.toMatch(/--nx-builder-warning/);
  });
});

describe("the ring and tag on a selected header or footer", () => {
  /** The canvas frame's own sheet, where a region's marks are declared. */
  const FRAME = stripComments(
    readFileSync(
      fileURLToPath(
        new URL("../canvas/canvas-frame-sheet.ts", import.meta.url)
      ),
      "utf8"
    )
  );

  /** The body of the frame sheet's rule whose prelude is exactly `prelude`. */
  function frameRule(prelude: string): string {
    const at = FRAME.indexOf(`${prelude} {`);
    if (at === -1) throw new Error(`no frame rule ${prelude}`);
    return FRAME.slice(at, FRAME.indexOf("}", at));
  }

  it("is the component purple, in both themes", () => {
    // A region is a component shared by many pages: selected, it is marked
    // in the component's purple; edited, in the warning amber.
    const light = frameRule(".nx-canvas-region");
    const dark = frameRule('.nx-canvas-region[data-nx-page-scheme="dark"]');
    expect(light).toMatch(
      /--nx-region-mark:\s*var\(--nx-builder-component-on-light\)/
    );
    expect(light).toMatch(
      /--nx-region-mark-text:\s*var\(--nx-builder-component-text-on-light\)/
    );
    expect(dark).toMatch(
      /--nx-region-mark:\s*var\(--nx-builder-component-on-dark\)/
    );
    expect(dark).toMatch(
      /--nx-region-mark-text:\s*var\(--nx-builder-component-text-on-dark\)/
    );
  });

  it.each([
    [
      "light",
      "--nx-builder-component-on-light",
      "--nx-builder-component-text-on-light",
    ],
    [
      "dark",
      "--nx-builder-component-on-dark",
      "--nx-builder-component-text-on-dark",
    ],
  ] as const)(
    "reads its tag at AA on the purple, %s",
    (theme, ground, words) => {
      expect(
        contrast(hexOf(words, theme), hexOf(ground, theme))
      ).toBeGreaterThanOrEqual(4.5);
    }
  );
});
