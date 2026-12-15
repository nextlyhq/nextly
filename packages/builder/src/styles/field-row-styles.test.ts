import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * The panel's three row types as the stylesheet draws them, asserted against
 * the sheet: jsdom applies no stylesheet, so a render test passes whatever
 * the sheet says. Where the rows sit at the panel's narrowest is the browser
 * test's (`e2e/tests/builder-panel-rows.spec.ts`).
 *
 * @module field-row-styles.test
 */
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
);

/** The declarations of the first rule whose selector list is `selector`. */
function rule(selector: string): string {
  const open = CHROME.indexOf(`\n${selector} {`);
  if (open === -1) throw new Error(`no rule for ${selector}`);
  const start = open + `\n${selector} {`.length;
  return CHROME.slice(start, CHROME.indexOf("}", start));
}

/** Every `@container` block's text, with what it holds. */
function containerBlocks(): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const at = CHROME.indexOf("@container", from);
    if (at === -1) return blocks;
    let depth = 0;
    let end = CHROME.indexOf("{", at);
    for (; end < CHROME.length; end++) {
      if (CHROME[end] === "{") depth++;
      if (CHROME[end] === "}" && --depth === 0) break;
    }
    blocks.push(CHROME.slice(at, end + 1));
    from = end + 1;
  }
}

describe("a row beside its label", () => {
  it("takes the one label column, its control, then the end slot", () => {
    expect(rule(".nx-inspector__field")).toMatch(
      /grid-template-columns:\s*var\(--nx-field-label-column\) minmax\(0, 1fr\)\s*var\(--nx-field-end-slot\);/
    );
  });

  it("lets a long label take a second line rather than cutting it", () => {
    const label = rule(
      ".nx-inspector__field > label,\n.nx-inspector__field > .nx-inspector__field-name"
    );
    expect(label).toMatch(/white-space:\s*normal;/);
    expect(label).toMatch(/line-height:\s*var\(--nx-builder-line-height\);/);
    expect(label).not.toMatch(/text-overflow/);
  });
});

describe("a row above its control", () => {
  it("puts the label across the row and keeps the end slot beside the control", () => {
    expect(rule('.nx-inspector__field[data-row="above"]')).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\) var\(--nx-field-end-slot\);/
    );
  });
});

describe("the panel at any width", () => {
  it("never lays a row out again as the panel narrows", () => {
    // A width query that lays a row out again is a row changing type as the
    // panel narrows, in any tab. The spacing box's own fallback to a list
    // of sides is the box's, not a row type's.
    const restacking = containerBlocks().filter(
      block =>
        block.includes(".nx-inspector__field") &&
        !block.includes(".nx-spacing-box")
    );
    expect(restacking).toEqual([]);
  });
});

describe("a field that can be connected to data", () => {
  it("puts its bind button in the end slot every other row keeps", () => {
    const row = rule(".nx-binding-row");
    expect(row).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\) var\(--nx-field-end-slot\);/
    );
    expect(row).toMatch(/column-gap:\s*var\(--nx-field-gap\);/);
    // The field inside gives its own slot up to the button.
    expect(rule(".nx-binding-row__field .nx-inspector__field")).toMatch(
      /grid-template-columns:\s*var\(--nx-field-label-column\) minmax\(0, 1fr\);/
    );
  });
});

describe("a section's parts", () => {
  it("are a row apart, as the rows inside each are", () => {
    const body = rule(
      ".nx-panel-section__body,\n.nx-panel-section__body > div"
    );
    expect(body).toMatch(/flex-direction:\s*column;/);
    expect(body).toMatch(/gap:\s*var\(--nx-builder-row-gap\);/);
  });
});

describe("a background image", () => {
  it("is one control: its file, a line of buttons, then the link, a gap apart", () => {
    const control = rule(".nx-inspector__media,\n.nx-background-image");
    expect(control).toMatch(/flex-direction:\s*column;/);
    expect(control).toMatch(/gap:/);
    expect(rule(".nx-background-image__actions")).toMatch(/flex-wrap:\s*wrap;/);
  });

  it("is laid out by the shared row labelled above, its reset at the control's top", () => {
    // The row says it is labelled above (`data-row`); no grid of its own.
    expect(() =>
      rule(".nx-style-inspector .nx-inspector__field:has(.nx-background-image)")
    ).toThrow();
    expect(
      rule(
        ".nx-style-inspector\n  .nx-inspector__field:has(.nx-background-image)\n  > .nx-inspector__field-end"
      )
    ).toMatch(/align-self:\s*start;/);
  });
});
