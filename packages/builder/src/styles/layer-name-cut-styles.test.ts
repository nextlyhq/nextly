import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "./chrome-stylesheet";

/**
 * How a long Layers name is cut in the middle, asserted against the sheet
 * that draws it: the start shrinks under its ellipsis, and the end, which
 * tells copies of one component apart, keeps its width up to its cap.
 *
 * jsdom lays nothing out, so a test of the row's markup passes whatever the
 * sheet says. The plausible broken sheet lets the end shrink beside the start
 * (a shared shrink cuts both, and the end can vanish) or caps it at a share
 * of the label (which cuts a short name's end beside room it could use).
 * Each is held to the declarations that prevent it. The browser test in
 * builder-layer-copy-names.spec.ts measures the drawn row.
 *
 * @module layer-name-cut-styles.test
 */
const CHROME = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
);

/** The declarations of one rule, found by its exact selector. */
function ruleBody(selector: string): string {
  const open = CHROME.indexOf(`${selector} {`);
  if (open === -1) throw new Error(`no rule for selector: ${selector}`);
  const start = open + `${selector} {`.length;
  return CHROME.slice(start, CHROME.indexOf("}", start));
}

describe("a long Layers name, cut in the middle", () => {
  it("lays the two halves side by side", () => {
    const label = ruleBody(
      ".nx-layer-row__label:has(> .nx-layer-row__label-end)"
    );
    expect(label).toContain("display: flex;");
    expect(label).toContain("min-width: 0;");
  });

  it("keeps the end's width, cut only where the whole room is narrower", () => {
    const end = ruleBody(".nx-layer-row__label-end");
    expect(end).toContain("flex: none;");
    expect(end).not.toMatch(/flex-shrink:\s*[1-9]/);
    // The label's full width, never a share: the label is as wide as its
    // content where there is room, so a share cuts a short name's end.
    expect(end).toContain("max-width: 100%;");
    expect(end).not.toMatch(/max-width:\s*[1-9][0-9]?%/);
    expect(end).toContain("overflow: hidden;");
    expect(end).toContain("text-overflow: ellipsis;");
  });

  it("cuts the start first, with an ellipsis", () => {
    const start = ruleBody(".nx-layer-row__label-start");
    expect(start).toContain("flex: 0 1 auto;");
    expect(start).toContain("min-width: 0;");
    expect(start).toContain("overflow: hidden;");
    expect(start).toContain("text-overflow: ellipsis;");
  });
});
