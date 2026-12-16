import { describe, expect, it } from "vitest";

import { styleGuideSheet } from "./style-guide-sheet";

/**
 * The guide's selectors whose last part is a bare element or `*`, which
 * would reach the elements a drawn sample holds, whatever combinator leads
 * to it.
 */
function bareElementRules(sheet: string): string[] {
  const selectors = [...sheet.matchAll(/(?:^|[\n}])([^{}]*)\{/g)].flatMap(
    ([, list]) => (list ?? "").split(",").map(each => each.trim())
  );
  return selectors.filter(selector => {
    if (!selector.startsWith(".nx-guide")) return false;
    const last = selector.split(/\s*[\s>+~]\s*/).at(-1) ?? "";
    return /^(\*|[a-z][a-z0-9]*)(?![a-z0-9_-])/.test(last);
  });
}

/** The guide's own elements, which hold no sample. */
const OWN_ELEMENTS = [
  ".nx-guide__section > h2",
  ".nx-guide__section > h2:focus",
  ".nx-guide__colour-name b",
  ".nx-guide__stretch iframe",
  ".nx-guide__style-name small",
];

describe("the style guide's own rules", () => {
  it("finds a rule that reaches a sample's elements, by any combinator", () => {
    expect(
      bareElementRules(
        ".nx-guide > section * { color: red !important; }\n.nx-guide p { margin: 0; }"
      )
    ).toEqual([".nx-guide > section *", ".nx-guide p"]);
    expect(bareElementRules(".nx-guide__group-head { margin: 0; }")).toEqual(
      []
    );
  });

  it("style only the guide's own parts, never an element a drawn sample holds", () => {
    // A rule reaching a bare element under the guide would restyle a
    // sample's heading or paragraph, which must show the site's own look.
    expect(
      bareElementRules(styleGuideSheet(undefined)).filter(
        selector => !OWN_ELEMENTS.includes(selector)
      )
    ).toEqual([]);
  });

  it("clips each sample frame to its row, as the editor's own sheet does", () => {
    // The guide's frame has none of the editor's sheets, and a sample's
    // frame is laid out at the canvas's width and height.
    expect(styleGuideSheet(undefined)).toMatch(
      /\.nx-style-sample__view\s*\{[^}]*overflow:\s*hidden/
    );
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

  it("edges a colour's swatch in the guide's own line, which follows the site's ink in light and in dark", () => {
    const sheet = styleGuideSheet(undefined);
    const body = (selector: string): string =>
      new RegExp(
        `(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`
      ).exec(sheet)?.[1] ?? "";
    const swatch = body(".nx-guide__swatch");
    // The swatch is filled by its colour cells, which paint over anything
    // the swatch draws beneath them, an inset box-shadow included. An
    // outline is painted above the element's own children and is not cut
    // by its overflow, so drawn 1px inside it, it stays over the colours.
    const edge = /outline:\s*1px solid ([^;]+);/.exec(swatch)?.[1];
    expect(swatch).toMatch(/outline-offset:\s*-1px;/);
    expect(swatch).not.toMatch(/box-shadow:/);
    const nameBorder = /border:\s*1px solid ([^;]+);/.exec(
      body(".nx-guide__colour-name")
    )?.[1];
    // A fixed black at a low alpha all but vanishes on white and is gone on
    // a dark ground; the guide's line is mixed from the site's ink and
    // ground for the mode shown, as the colour's name box beneath is edged.
    expect(edge).toBeDefined();
    expect(edge).toBe(nameBorder);
    expect(edge).toContain("--site-color-text");
    expect(edge).toContain("--site-color-background");
  });
});
