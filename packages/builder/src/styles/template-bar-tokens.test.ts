/**
 * The bar over a collection template's canvas, as the editor's chrome
 * stylesheet draws it: it wears the region bar's class for its plate, words
 * and edge, so it takes whatever the region bar's tokens say; its own rules
 * lay it out and colour only from the editor's tokens.
 *
 * @module styles/template-bar-tokens.test
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
).replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule of the template bar's own, whole. */
const OWN = CHROME.match(/^\.nx-template-bar[^{]*\{[^}]*\}/gm) ?? [];

/** The body of the template bar's rule whose selector is exactly `selector`. */
function own(selector: string): string {
  const rule = OWN.find(each => each.startsWith(`${selector} {`));
  if (rule === undefined) throw new Error(`no rule ${selector}`);
  return rule.slice(rule.indexOf("{") + 1, -1);
}

/** A property's declared value in a rule body. */
function declared(body: string, property: string): string | undefined {
  const match = new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+);`).exec(
    body
  );
  return match?.[1]?.replace(/\s+/g, " ").trim();
}

describe("the bar over a collection template", () => {
  it("is the region bar's plate, with no colour of its own", () => {
    expect(OWN.length).toBeGreaterThan(0);
    for (const rule of OWN) {
      expect(rule).not.toMatch(/background/);
      expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(\s*\d/i);
    }
  });

  it("keeps room for what is edited and its reach beside a long entry title", () => {
    // The words sit before the chip rather than pushing it to the far end,
    // "Previewing" never gives way, and the chip is capped below half the
    // bar, so its title is cut before the words are.
    expect(
      declared(own(".nx-template-bar > .nx-region-bar__words"), "flex")
    ).toBe("0 1 auto");
    expect(
      declared(
        own(".nx-template-bar__icon,\n.nx-template-bar__previewing"),
        "flex"
      )
    ).toBe("none");
    expect(
      declared(own(".nx-template-bar > .nx-preview-strip__chip"), "max-width")
    ).toMatch(/\b(4\d|[1-3]?\d)%/);
  });

  it("edges the entry's chip in the warning amber", () => {
    expect(
      declared(
        own(".nx-template-bar > .nx-preview-strip__chip"),
        "border-color"
      )
    ).toMatch(
      /color-mix\( ?in oklch, var\(--nx-builder-warning\) \d+%, transparent ?\)/
    );
  });
});
