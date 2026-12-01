import { describe, expect, it } from "vitest";

import { styleGuideSheet } from "./style-guide-sheet";

describe("the style guide's own rules", () => {
  it("style only the guide's own parts, never an element a drawn sample holds", () => {
    const sheet = styleGuideSheet(undefined);
    // A rule reaching a bare element under the guide would restyle a
    // sample's heading or paragraph, which must show the site's own look.
    expect(sheet).not.toMatch(/\.nx-guide\s+[a-z][a-z0-9]*\b(?![-_])/);
  });
});
