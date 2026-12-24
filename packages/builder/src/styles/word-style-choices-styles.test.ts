/**
 * The word-style choices, as the stylesheet draws them: a site keeps up to
 * fifty word styles, so the list is held to a height that fits the screen
 * and scrolls, and every style stays reachable however many there are.
 *
 * @module word-style-choices-styles.test
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

// Comments replaced by a marker, so a rule's prose never answers for its
// declarations.
const FLAT = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
)
  .replace(/\/\*[\s\S]*?\*\//g, "*/")
  .replace(/\s+/g, " ");

/** The declarations of the one rule written for exactly `selector`. */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [
    ...FLAT.matchAll(new RegExp(`(?:}|\\*/) ${escaped} \\{`, "g")),
  ];
  expect(matches, `one rule for ${selector}`).toHaveLength(1);
  const start = (matches[0]?.index ?? 0) + (matches[0]?.[0].length ?? 0);
  return FLAT.slice(start, FLAT.indexOf("}", start));
}

describe("the word-style choices", () => {
  it("are held to a height within the screen, and scroll", () => {
    const body = ruleBody(".nx-word-style-choices");
    expect(body).toMatch(/max-height:\s*min\([^;]*vh[^;]*\)/);
    expect(body).toMatch(/overflow-y:\s*auto/);
  });

  it("are held lower in the full editor, so its page and buttons still fit a short screen", () => {
    // In the dialog the list sits above a page at least half the screen
    // tall: at 768px, 50vh of page, the dialog's own rows and a list of at
    // most a fifth of the screen still leave Done and Cancel on screen.
    const body = ruleBody(
      ".nx-rich-text-editor__choices.nx-word-style-choices"
    );
    const cap = /max-height:\s*min\(\s*[\d.]+rem\s*,\s*([\d.]+)vh\s*\)/.exec(
      body
    );
    expect(cap, "a max-height of min(rem, vh)").not.toBeNull();
    expect(Number(cap?.[1])).toBeLessThanOrEqual(20);
    expect(body).not.toMatch(/overflow-y:\s*visible/);
  });
});
