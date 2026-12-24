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

  it("are held lower in the full editor, to at most a fifth of the screen", () => {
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

  it("hold a long passage's page lower while open, so Done and Cancel stay on a 768px screen", () => {
    const screen = 768;
    const rem = 16;
    // The dialog's other rows: its padding and border (50px), the title and
    // description (44px), the toolbar's row (36px), the footer's buttons
    // (36px) and the three gaps between the dialog's rows (48px).
    const rows = 50 + 44 + 36 + 36 + 48;

    // Closed, a long passage grows the page to its maximum, which fits.
    const page = ruleBody(".nx-rich-text-editor__page");
    const pageMax = /max-height:\s*([\d.]+)vh/.exec(page);
    expect(pageMax, "the page's own max-height in vh").not.toBeNull();
    const longPage = (Number(pageMax?.[1]) / 100) * screen;
    expect(longPage + rows).toBeLessThanOrEqual(screen);

    // Open, the list takes a fifth of the screen at most, and the page as
    // long as it may grow then leaves the dialog within the screen: at
    // 768px, 358px of page, 154px of list and 216px of rows make 728px.
    const open = ruleBody(
      ".nx-rich-text-editor:has(.nx-rich-text-editor__choices.nx-word-style-choices) .nx-rich-text-editor__page"
    );
    const room =
      /--nx-rich-text-editor-page-room:\s*max\(\s*[\d.]+rem\s*,\s*calc\(\s*([\d.]+)vh\s*-\s*([\d.]+)rem\s*\)\s*\)/.exec(
        open
      );
    expect(room, "the page's room while the list is open").not.toBeNull();
    const openPage =
      (Number(room?.[1]) / 100) * screen - Number(room?.[2]) * rem;
    expect(open).toMatch(
      /max-height:\s*var\(--nx-rich-text-editor-page-room\)/
    );
    // Its least height gives way to the room, or it would hold the page tall.
    expect(open).toMatch(
      /min-height:\s*min\(\s*50vh\s*,\s*var\(--nx-rich-text-editor-page-room\)\s*\)/
    );
    const list = 0.2 * screen;
    expect(longPage + list + rows).toBeGreaterThan(screen);
    expect(openPage + list + rows).toBeLessThanOrEqual(screen);
  });
});
