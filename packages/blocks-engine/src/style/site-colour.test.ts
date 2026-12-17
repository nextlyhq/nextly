/**
 * The stored form of a site colour on words: what is read as a reference and
 * what is not, what a style keeps when only its site colours stay, and the
 * round trip through the form an editor draws.
 */
import { describe, expect, it } from "vitest";

import { isTokenName, MAX_TOKEN_NAME_LENGTH } from "./declarations";
import { readInlineStyle } from "./inline-style";
import {
  siteColourId,
  siteColourIdsIn,
  siteColourReference,
  siteColoursOnly,
  wordColoursOnly,
} from "./site-colour";
import {
  drawSiteColours,
  siteColourVar,
  storeSiteColours,
} from "./site-colour-css";

describe("siteColourId", () => {
  it("reads a whole value that is one reference", () => {
    expect(siteColourId("site-color(color.brand)")).toBe("color.brand");
    expect(siteColourId("site-color(blue-5)")).toBe("blue-5");
  });

  it.each([
    "site-color(x;y)",
    "site-color(var(--x))",
    "site-color(a) red",
    "red site-color(a)",
    "site-color(a, red)",
    "site-color( a )",
    "site-color(a b)",
    "site-color()",
    "site-color(a",
    "SITE-COLOR(a)",
    "var(--site-color-brand)",
    "site-color(a)\n",
  ])("reads %j as no reference", value => {
    expect(siteColourId(value)).toBeUndefined();
  });

  // Its grammar is written a second time, so it is held to the engine's own.
  it.each([
    "a",
    "color.brand",
    "color.brand-dark",
    "0",
    "Color.brand",
    "color..brand",
    "color.brand-",
    "-brand",
    "color_brand",
    "é",
    "__proto__",
    "a".repeat(MAX_TOKEN_NAME_LENGTH),
    "a".repeat(MAX_TOKEN_NAME_LENGTH + 1),
  ])("takes the identity %j exactly when a variable may have it", identity => {
    const taken = siteColourReference(identity) !== undefined;
    expect(taken).toBe(isTokenName(identity));
  });
});

describe("siteColoursOnly", () => {
  it("keeps the references and says the style was kept whole", () => {
    expect(
      siteColoursOnly(
        "background-color:site-color(sun) ; color: site-color(color.brand)"
      )
    ).toEqual({
      // One order and one spacing, whatever the stored style had.
      style:
        "color: site-color(color.brand);background-color: site-color(sun);",
      whole: true,
    });
    expect(siteColoursOnly(undefined)).toEqual({ style: "", whole: true });
    expect(siteColoursOnly(" ; ")).toEqual({ style: "", whole: true });
  });

  it("leaves out everything else, and says so", () => {
    expect(
      siteColoursOnly("font-size: 20px; color: site-color(a); opacity: 0.5")
    ).toEqual({ style: "color: site-color(a);", whole: false });
    expect(siteColoursOnly("color: #ff0000")).toEqual({
      style: "",
      whole: false,
    });
    // Only text and highlight take one.
    expect(siteColoursOnly("text-decoration-color: site-color(a)")).toEqual({
      style: "",
      whole: false,
    });
  });

  it("does not bring back a colour a later fixed one replaced", () => {
    expect(siteColoursOnly("color: site-color(a); color: red").style).toBe("");
    expect(
      siteColoursOnly("color: site-color(a) !important; color: red").style
    ).toBe("color: site-color(a);");
  });

  it("names the variables a style uses", () => {
    expect(
      siteColourIdsIn("color: site-color(a); background-color: site-color(b.c)")
    ).toEqual(["a", "b.c"]);
    expect(siteColourIdsIn("color: red")).toEqual([]);
  });
});

describe("wordColoursOnly", () => {
  it("keeps a fixed colour beside a reference, in one order and spacing", () => {
    expect(
      wordColoursOnly("background-color:#ffee0080 ; color: site-color(a)")
    ).toEqual({
      style: "color: site-color(a);background-color: #ffee0080;",
      whole: true,
    });
    expect(wordColoursOnly(undefined)).toEqual({ style: "", whole: true });
  });

  it("leaves out every other property, and says so", () => {
    expect(
      wordColoursOnly(
        "font-size: 40px; color: #ff0000; position: fixed; text-decoration-color: red"
      )
    ).toEqual({ style: "color: #ff0000;", whole: false });
  });

  it.each([
    "url(https://example.test/x)",
    "var(--site-a)",
    "var(--site-a, site-color(a))",
    "expression(alert(1))",
    "red/* */",
    "\\72 ed",
    // Would take in the declaration written after it.
    "rgb(1, 2, 3",
    '"red',
  ])("leaves out the value %s", value => {
    expect(
      wordColoursOnly(`background-color: #00ff00; color: ${value}`)
    ).toEqual({ style: "background-color: #00ff00;", whole: false });
  });

  // Said twice over: what is kept means what was stored, and keeping it again
  // changes nothing, or a passage would change each time it is saved.
  it.each([
    ["color: red; color: blue", "blue"],
    ["color: red !important; color: blue", "red"],
    ["color: site-color(a); color: red", "red"],
    ["color: red; color: site-color(a)", "var(--site-a)"],
    // A browser falls back from a later value that is no colour.
    ["color: red; color: no-such-colour", "red"],
    ["color: red; color: no-such-colour !important", "red"],
  ])("draws %s as it was stored", (stored, drawn) => {
    expect(readInlineStyle(stored).get("color")).toBe(drawn);
    const { style } = wordColoursOnly(stored);
    expect(readInlineStyle(style).get("color")).toBe(drawn);
    expect(wordColoursOnly(style)).toEqual({ style, whole: true });
  });
});

describe("drawing a site colour", () => {
  it("is a var() under the site's prefix, or the engine's own", () => {
    expect(siteColourVar("color.brand")).toBe("var(--site-color-brand)");
    expect(siteColourVar("color.brand", "--acme-")).toBe(
      "var(--acme-color-brand)"
    );
    // A prefix the engine refuses is refused for the variables too, which are
    // then written under the default.
    expect(siteColourVar("color.brand", "acme;}")).toBe(
      "var(--site-color-brand)"
    );
  });
});

describe("an editor's form of a site colour", () => {
  it.each([
    "color: site-color(color.brand)",
    "color: site-color(color.brand-dark);background-color: site-color(sun);",
    // The two identities one custom property answers to stay apart.
    "color: site-color(a.b);background-color: site-color(a-b);",
    "font-size: 20px;color: site-color(a);",
  ])("reads back what it was given: %s", stored => {
    const drawn = drawSiteColours(stored, "--acme-");
    expect(drawn).not.toBe(stored);
    expect(drawn).toContain("var(--acme-");
    expect(storeSiteColours(drawn)).toBe(stored);
  });

  it("reads back a style the editor wrote again in its own spacing", () => {
    expect(
      storeSiteColours("color:var( --x-a-b ,site-color(a.b) ); font-size:9px")
    ).toBe("color: site-color(a.b); font-size:9px");
  });

  it.each([
    [
      "color: site-color(a) !important; color: site-color(b)",
      "color: site-color(b);color: site-color(a) !important",
      "color: site-color(a);",
    ],
    [
      "color: #ff0000 !important; font-size: 9px; color: site-color(b)",
      "color: site-color(b); font-size: 9px;color: #ff0000 !important",
      "",
    ],
    [
      "background-color: site-color(a)!important;background-color: #00ff00;",
      "background-color: #00ff00;background-color: site-color(a) !important;",
      "background-color: site-color(a);",
    ],
  ])(
    "keeps the colour that applies, and writes it last: %s",
    (stored, held, site) => {
      const back = storeSiteColours(drawSiteColours(stored, "--acme-"));
      expect(back.replace(/;\s+/g, ";")).toBe(held.replace(/;\s+/g, ";"));
      // The site colour that applies, read from the stored words and again
      // from what the editor gives back.
      expect(siteColoursOnly(stored).style).toBe(site);
      expect(siteColoursOnly(back).style).toBe(site);
      // Opening the same words again changes nothing more.
      expect(storeSiteColours(drawSiteColours(back, "--acme-"))).toBe(back);
    }
  );

  it("leaves a style with no site colour exactly as it is", () => {
    for (const style of [
      "",
      "color:#ff0000;  font-family: 'A;B'",
      "color: var(--site-color-brand)",
      "color: var(--x, red)",
      "color: site-color(a;b)",
    ]) {
      expect(drawSiteColours(style)).toBe(style);
      expect(storeSiteColours(style)).toBe(style);
    }
  });
});
