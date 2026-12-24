import { describe, expect, it } from "vitest";

import { FIXTURE_BREAKPOINTS } from "../validation.fixtures";

import {
  isWordStyleId,
  wordStyleClassName,
  wordStyleOf,
} from "../rich-text-word-style";

import { compileSiteSheet, compileSiteTokenSheet } from "./site-sheet";
import { resolveSiteTokens } from "./site-tokens";
import {
  MAX_WORD_STYLES,
  renameWordStyle,
  usableWordStyles,
  wordStyleIdFor,
  wordStylesCss,
  wordStylesIssues,
  type WordStyle,
} from "./word-styles";

const ACCENT: WordStyle = {
  id: "accent",
  name: "Accent",
  size: 112,
  color: { $token: "color.primary" },
};
const SMALL_PRINT: WordStyle = {
  id: "small-print",
  name: "Small print",
  size: 78,
  color: "#666666",
  weight: 400,
};

describe("a word style's id", () => {
  it("is made from the first name, in lowercase words joined by dashes", () => {
    expect(wordStyleIdFor("Accent", [])).toBe("accent");
    expect(wordStyleIdFor("Small print", [])).toBe("small-print");
    expect(wordStyleIdFor("  Big   number!  ", [])).toBe("big-number");
    expect(wordStyleIdFor("Café crème", [])).toBe("cafe-creme");
  });

  it("is made different from every id the site already has", () => {
    expect(wordStyleIdFor("Accent", ["accent"])).toBe("accent-2");
    expect(wordStyleIdFor("Accent", ["accent", "accent-2"])).toBe("accent-3");
  });

  it("is still an id when the name has no Latin letters or starts with a digit", () => {
    expect(wordStyleIdFor("強調", [])).toBe("style");
    expect(wordStyleIdFor("2x size", [])).toBe("style-2x-size");
    for (const name of ["強調", "2x size", "—", "a".repeat(200)]) {
      expect(isWordStyleId(wordStyleIdFor(name, []))).toBe(true);
    }
  });

  it("is kept when the style is renamed, so words wearing it keep it", () => {
    const renamed = renameWordStyle(ACCENT, "Brand words");
    expect(renamed.name).toBe("Brand words");
    expect(renamed.id).toBe("accent");
    expect(wordStylesCss([renamed])).toBe(wordStylesCss([ACCENT]));
  });

  it("is drawn as a class under its own prefix", () => {
    expect(wordStyleClassName("small-print")).toBe("nx-w-small-print");
  });
});

describe("the word style a stored text node names", () => {
  it("is read from the node's own state", () => {
    expect(
      wordStyleOf({ type: "text", text: "Growth", $: { wordStyle: "accent" } })
    ).toBe("accent");
  });

  it("is nothing for a node without one, or one naming no usable id", () => {
    expect(wordStyleOf({ type: "text", text: "a" })).toBeUndefined();
    expect(wordStyleOf({ type: "text", $: { wordStyle: 7 } })).toBeUndefined();
    expect(
      wordStyleOf({ type: "text", $: { wordStyle: "x}body{color:red" } })
    ).toBeUndefined();
    expect(
      wordStyleOf({ type: "text", $: { wordStyle: "Accent" } })
    ).toBeUndefined();
    expect(wordStyleOf({ type: "text", $: "accent" })).toBeUndefined();
    expect(wordStyleOf(null)).toBeUndefined();
  });
});

describe("a stored list of word styles", () => {
  it("is usable with a name, a size, and optionally a colour and a weight", () => {
    expect(wordStylesIssues([ACCENT, SMALL_PRINT])).toEqual([]);
    expect(
      wordStylesIssues([{ id: "plain", name: "Plain", size: 100 }])
    ).toEqual([]);
  });

  it("refuses each part that cannot be used, at its place", () => {
    const paths = (value: unknown): string[] =>
      wordStylesIssues(value).map(issue => issue.path);
    expect(paths({})).toEqual(["wordStyles"]);
    expect(paths(["accent"])).toEqual(["wordStyles/0"]);
    expect(paths([{ ...ACCENT, id: "Accent" }])).toEqual(["wordStyles/0/id"]);
    expect(paths([{ ...ACCENT, name: " " }])).toEqual(["wordStyles/0/name"]);
    expect(paths([{ ...ACCENT, size: 20 }])).toEqual(["wordStyles/0/size"]);
    expect(paths([{ ...ACCENT, size: 400 }])).toEqual(["wordStyles/0/size"]);
    expect(paths([{ ...ACCENT, size: "112%" }])).toEqual(["wordStyles/0/size"]);
    expect(paths([{ ...ACCENT, weight: 450 }])).toEqual([
      "wordStyles/0/weight",
    ]);
    expect(paths([{ ...ACCENT, color: "red;}body{x:y" }])).toEqual([
      "wordStyles/0/color",
    ]);
    expect(paths([{ ...ACCENT, color: 12 }])).toEqual(["wordStyles/0/color"]);
    expect(paths([{ ...ACCENT, fontSize: "28px" }])).toEqual([
      "wordStyles/0/fontSize",
    ]);
  });

  it("refuses two styles with one id or one name", () => {
    expect(
      wordStylesIssues([ACCENT, { ...SMALL_PRINT, id: "accent" }]).map(
        issue => issue.path
      )
    ).toEqual(["wordStyles/1/id"]);
    expect(
      wordStylesIssues([ACCENT, { ...SMALL_PRINT, name: "accent" }]).map(
        issue => issue.path
      )
    ).toEqual(["wordStyles/1/name"]);
  });

  it("refuses more styles than a site keeps", () => {
    const many = Array.from({ length: MAX_WORD_STYLES + 1 }, (_, n) => ({
      id: `style-${n}`,
      name: `Style ${n}`,
      size: 100,
    }));
    expect(wordStylesIssues(many)).toHaveLength(1);
  });

  it("names a few of a style's unknown parts and counts the rest, however many", () => {
    const stuffed: Record<string, unknown> = { ...ACCENT };
    for (let n = 0; n < 150_000; n++) stuffed[`extra${n}`] = n;
    const issues = wordStylesIssues([stuffed]);
    const unknown = issues.filter(issue =>
      issue.path.startsWith("wordStyles/0/extra")
    );
    expect(unknown.length).toBeLessThanOrEqual(5);
    expect(issues.length).toBeLessThanOrEqual(10);
    expect(issues.at(-1)?.message).toContain("149995 more");
  });

  it("stops at a bounded number of issues for a whole list", () => {
    const bad = Array.from({ length: MAX_WORD_STYLES }, (_, n) => {
      const entry: Record<string, unknown> = { id: `X${n}`, name: "", size: 1 };
      for (let k = 0; k < 20; k++) entry[`extra${k}`] = k;
      return entry;
    });
    const issues = wordStylesIssues(bad);
    expect(issues.length).toBeLessThanOrEqual(101);
    expect(issues.at(-1)?.message).toContain("more");
  });

  it("draws only its usable styles, the first of an id", () => {
    expect(
      usableWordStyles([
        ACCENT,
        { ...ACCENT, name: "Second accent", size: 300 },
        { id: "bad", name: "Bad", size: 9 },
        "nonsense",
        SMALL_PRINT,
      ])
    ).toEqual([ACCENT, SMALL_PRINT]);
    expect(usableWordStyles(undefined)).toEqual([]);
  });
});

describe("the site sheet's rules for word styles", () => {
  it("writes each style's size relative to the text around it, its colour and its weight", () => {
    expect(wordStylesCss([ACCENT, SMALL_PRINT])).toBe(
      [
        ".nx-pb-page.nx-pb-page .nx-w-accent{color:var(--site-color-primary);font-size:1.12em}",
        ".nx-pb-page.nx-pb-page .nx-w-small-print{color:#666666;font-size:0.78em;font-weight:400}",
        ".nx-pb-page.nx-pb-page .nx-w-small-print :is(strong,b){font-weight:bolder}",
      ].join("\n")
    );
  });

  it("keeps bold words bolder than the style's weight, inside the class's element", () => {
    // On the page and in the editor alike the bold element sits inside the
    // element wearing the class, so the rule reads the class's own weight,
    // and an override of it (".nx-pb-page.nx-pb-page .nx-w-heavy") moves the
    // bold words with it on both surfaces.
    const css = wordStylesCss([
      { id: "light", name: "Light", size: 100, weight: 300 },
      { id: "heavy", name: "Heavy", size: 100, weight: 800 },
      { id: "sized", name: "Sized", size: 120 },
    ]);
    for (const id of ["light", "heavy"]) {
      expect(css).toContain(
        `.nx-pb-page.nx-pb-page .nx-w-${id} :is(strong,b){font-weight:bolder}`
      );
    }
    // No rule fixes a bold element wearing the class to a weight of its own,
    // which an override of the class could not reach.
    expect(css).not.toMatch(/:is\(strong,b\)\.nx-w-/);
    expect(css).not.toContain(".nx-w-sized :is(strong,b)");
  });

  it("weighs as an authored value, inside the page root, and takes another anchor", () => {
    // Two classes' worth, so a host's `.article span` doesn't override the
    // words' size, and nothing matches outside the page root.
    expect(wordStylesCss([ACCENT])).toMatch(
      /^\.nx-pb-page\.nx-pb-page \.nx-w-accent\{/
    );
    // A surface away from a page (an editor's preview) names its own.
    expect(wordStylesCss([ACCENT], undefined, ".preview")).toBe(
      ".preview .nx-w-accent{color:var(--site-color-primary);font-size:1.12em}"
    );
  });

  it("reads a site colour under the site's own prefix", () => {
    expect(wordStylesCss([ACCENT], "--brand-")).toBe(
      ".nx-pb-page.nx-pb-page .nx-w-accent{color:var(--brand-color-primary);font-size:1.12em}"
    );
  });

  it("writes nothing for a site with none, or a list it cannot use", () => {
    expect(wordStylesCss(undefined)).toBe("");
    expect(wordStylesCss([{ id: "x", name: "X", size: 1 }])).toBe("");
  });
});

describe("the site's word styles on its token set", () => {
  it("are kept through the site's resolved tokens", () => {
    expect(
      resolveSiteTokens({ tokens: [], wordStyles: [ACCENT] }).wordStyles
    ).toEqual([ACCENT]);
    expect(resolveSiteTokens({ tokens: [] }).wordStyles).toBeUndefined();
  });

  it("are written in the sheet every page and the canvas share, after the variables they read", () => {
    const tokens = resolveSiteTokens({ tokens: [], wordStyles: [ACCENT] });
    for (const { css } of [
      compileSiteTokenSheet({ tokens }),
      compileSiteSheet({ tokens, breakpoints: FIXTURE_BREAKPOINTS }, {}),
    ]) {
      const rule = css.indexOf(".nx-w-accent{");
      expect(rule).toBeGreaterThan(css.indexOf("--site-color-primary:"));
      expect(css).toContain(
        ".nx-pb-page.nx-pb-page .nx-w-accent{color:var(--site-color-primary);font-size:1.12em}"
      );
    }
  });

  it("follow the site's prefix in the sheet", () => {
    const tokens = resolveSiteTokens({
      tokens: [],
      prefix: "--brand-",
      wordStyles: [ACCENT],
    });
    expect(compileSiteTokenSheet({ tokens }).css).toContain(
      "color:var(--brand-color-primary)"
    );
  });
});
