import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * What sits on the theme's accent surface in the inspector reads the
 * accent's own foreground, the pair a theme means to be read together, so a
 * site with a strong accent of its own (amber, in dark mode) keeps it
 * legible: "Change" while hovered, focused or open, and the block's icon on
 * its tile.
 *
 * jsdom computes no cascade across sheets, so this reads the rules as
 * written: which rule sets the colour, and that it outranks the muted
 * colour an icon keeps elsewhere.
 *
 * @module styles/inspector-accent-foreground.test
 */
const HERE = dirname(fileURLToPath(import.meta.url));

function sheet(name: string): string {
  return readFileSync(join(HERE, name), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    ""
  );
}

/** The declarations of the first rule whose selector list holds `selector`. */
function ruleOf(css: string, selector: string): Map<string, string> {
  for (const [, prelude, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (prelude ?? "").split(",").map(each => each.trim());
    if (!selectors.includes(selector)) continue;
    const found = new Map<string, string>();
    for (const [, name, value] of (body ?? "").matchAll(
      /([\w-]+)\s*:\s*([^;]+);/g
    )) {
      found.set(name ?? "", (value ?? "").trim());
    }
    return found;
  }
  throw new Error(`no rule for ${selector}`);
}

describe("Change on the accent surface", () => {
  it.each([
    ".nx-applied-style__change:hover",
    ".nx-applied-style__change:focus-visible",
    '.nx-applied-style__change[data-state="open"]',
  ])("reads the accent's foreground in %s", state => {
    const rule = ruleOf(sheet("inspector.css"), state);
    expect(rule.get("background")).toBe("var(--nx-accent)");
    expect(rule.get("color")).toBe("var(--nx-accent-foreground)");
  });

  it("keeps the link colour at rest, off the accent surface", () => {
    // The control: the rest state is the blue link the states replace.
    const rule = ruleOf(sheet("inspector.css"), ".nx-applied-style__change");
    expect(rule.get("background")).toBe("transparent");
    expect(rule.get("color")).toBe("var(--nx-info-text)");
  });
});

describe("the block's icon on its accent tile", () => {
  it("takes the tile's foreground, past the muted colour icons keep elsewhere", () => {
    const tile = ruleOf(sheet("inspector.css"), ".nx-block-card__icon");
    expect(tile.get("background")).toBe("var(--nx-accent)");
    expect(tile.get("color")).toBe("var(--nx-accent-foreground)");
    // The muted colour an icon keeps elsewhere, on its own class alone.
    expect(ruleOf(sheet("layers.css"), ".nx-block-icon").get("color")).toBe(
      "var(--nx-builder-text-muted)"
    );
    // Inside the tile, a rule of two classes outranks that one class.
    expect(
      ruleOf(sheet("inspector.css"), ".nx-block-card__icon .nx-block-icon").get(
        "color"
      )
    ).toBe("inherit");
  });

  it("still draws a placement's icon in the component colour", () => {
    // A placement's own rule is more specific again, so it keeps its colour.
    expect(
      ruleOf(
        sheet("inspector.css"),
        ".nx-inspector[data-instance] .nx-block-card__icon .nx-block-icon"
      ).get("color")
    ).toBe("var(--nx-builder-component)");
  });
});
