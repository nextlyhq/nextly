import { describe, expect, it } from "vitest";

import { styleGuideSheet } from "./style-guide-sheet";

describe("the style guide's own rules", () => {
  it("style only the guide's own parts, never an element a drawn sample holds", () => {
    const sheet = styleGuideSheet(undefined);
    // A rule reaching a bare element under the guide would restyle a
    // sample's heading or paragraph, which must show the site's own look.
    expect(sheet).not.toMatch(/\.nx-guide\s+[a-z][a-z0-9]*\b(?![-_])/);
  });

  it("leaves the font to the site's own sheets, so a sample inherits the site's font as on the canvas", () => {
    const sheet = styleGuideSheet(undefined);
    // The rules for the guide's root and for html and body: none sets a font
    // a sample would inherit in place of the site's.
    const rootRules = [
      ...sheet.matchAll(/(^|\n)([^{}\n]*)\{([^}]*)\}/g),
    ].filter(([, , selector]) =>
      /(^|[\s,])(\.nx-guide|html|body)(?=[\s,{]|$)/.test(selector ?? "")
    );
    expect(rootRules.length).toBeGreaterThan(0);
    for (const [, , selector, body] of rootRules) {
      expect(body, selector).not.toMatch(/font(-family)?\s*:/);
    }
  });
});
