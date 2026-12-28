import type { SiteTokenSet, WordStyle } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  designValueName,
  draftedChanges,
  NO_DESIGN_CHANGES,
  publishedSections,
} from "./site-style-drafts";
import { mergeSiteStyleSection } from "./site-style-merge";
import { checkStoredTokens } from "./site-style-record";
import { refuseDroppedSiteTextUses } from "./site-style-storage";
import { siteTextReasons } from "./site-text-uses";
import { resolveSiteStyle, siteSheet, tokenOverrideOf } from "./site-style";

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
};

describe("word styles in the stored site style", () => {
  it("are kept with the site's variables", () => {
    const { value, issues } = checkStoredTokens({
      tokens: [],
      wordStyles: [ACCENT, SMALL_PRINT],
    });
    expect(issues).toEqual([]);
    expect(value?.wordStyles).toEqual([ACCENT, SMALL_PRINT]);
  });

  it("are refused for a style that cannot be used, keeping the others to draw", () => {
    const { value, issues } = checkStoredTokens({
      tokens: [],
      wordStyles: [ACCENT, { id: "huge", name: "Huge", size: 900 }],
    });
    expect(issues).toEqual([
      'Word styles: "Huge"\'s size is a percent of the text around it, from 50 to 300.',
    ]);
    expect(value?.wordStyles).toEqual([ACCENT]);
  });

  it("are refused with a bounded report for a style stuffed with unknown parts", () => {
    const stuffed: Record<string, unknown> = { ...ACCENT };
    for (let n = 0; n < 150_000; n++) stuffed[`extra${n}`] = n;
    const { value, issues } = checkStoredTokens({
      tokens: [],
      wordStyles: [stuffed, SMALL_PRINT],
    });
    expect(issues.length).toBeLessThanOrEqual(10);
    expect(issues.at(-1)).toContain("149995 more");
    expect(value?.wordStyles).toEqual([SMALL_PRINT]);
  });

  it("are refused as something other than a list", () => {
    const { value, issues } = checkStoredTokens({
      tokens: [],
      wordStyles: { accent: ACCENT },
    });
    expect(issues).toEqual(["Word styles: Word styles are a list of styles."]);
    expect(value?.wordStyles).toBeUndefined();
  });

  it("are absent for a site that has none", () => {
    expect(checkStoredTokens({ tokens: [] }).value).not.toHaveProperty(
      "wordStyles"
    );
  });
});

describe("word styles across the code's and the site's tiers", () => {
  const code: SiteTokenSet = { tokens: [], wordStyles: [ACCENT] };

  it("are the site's list once it has one, else the code's", () => {
    expect(resolveSiteStyle({ tokens: code }).tokens?.wordStyles).toEqual([
      ACCENT,
    ]);
    expect(
      resolveSiteStyle(
        { tokens: code },
        { tokens: { tokens: [], wordStyles: [SMALL_PRINT] } }
      ).tokens?.wordStyles
    ).toEqual([SMALL_PRINT]);
  });

  it("store only a list that differs from the code's", () => {
    expect(
      tokenOverrideOf(code, { tokens: [], wordStyles: [ACCENT] })
    ).not.toHaveProperty("wordStyles");
    expect(
      tokenOverrideOf(code, { tokens: [], wordStyles: [ACCENT, SMALL_PRINT] })
        .wordStyles
    ).toEqual([ACCENT, SMALL_PRINT]);
    // Removing every style is a list of its own: none.
    expect(
      tokenOverrideOf(code, { tokens: [], wordStyles: [] }).wordStyles
    ).toEqual([]);
  });

  it("reach the sheet the canvas and every page are drawn with", () => {
    const style = resolveSiteStyle(undefined, {
      tokens: { tokens: [], wordStyles: [ACCENT] },
    });
    expect(siteSheet(style).tokens?.wordStyles).toEqual([ACCENT]);
  });
});

describe("a change to the word styles", () => {
  const before = { tokens: { tokens: [], wordStyles: [ACCENT] } };
  const after = {
    tokens: {
      tokens: [],
      wordStyles: [{ ...ACCENT, color: "#123456" }, SMALL_PRINT],
    },
  };

  it("waits for Publish, named as Design names it, while the live site keeps the published styles", () => {
    const changes = draftedChanges(NO_DESIGN_CHANGES, {
      before,
      after,
      at: "2026-12-16T00:00:00.000Z",
    });
    expect(Object.keys(changes.pending)).toEqual(["tokens:wordStyles"]);
    expect(designValueName("tokens:wordStyles", [])).toBe("Word styles");
    const live = publishedSections(after, changes);
    expect((live.tokens as SiteTokenSet).wordStyles).toEqual([ACCENT]);
  });

  it("merges with another author's save of the variables, keeping both", () => {
    const base = { tokens: [], wordStyles: [ACCENT] };
    const mine = { tokens: [], wordStyles: [ACCENT, SMALL_PRINT] };
    const theirs = {
      tokens: [
        { name: "color.brand", kind: "color", values: { light: "#0f8f86" } },
      ],
      wordStyles: [ACCENT],
    };
    const merged = mergeSiteStyleSection("tokens", base, mine, theirs, "mine");
    expect(merged.conflicts).toEqual([]);
    expect(merged.value).toMatchObject({
      tokens: theirs.tokens,
      wordStyles: [ACCENT, SMALL_PRINT],
    });
  });
});

describe("removing a site color a word style uses", () => {
  const brand = { id: "color.brand", name: "Brand" };

  it("is refused, naming the word styles, by the reading both removals share", () => {
    expect(
      siteTextReasons([brand], {
        tokens: [],
        wordStyles: [
          {
            id: "accent",
            name: "Accent",
            size: 112,
            color: { $token: "color.brand" },
          },
          {
            id: "lead",
            name: "Lead",
            size: 120,
            color: "var(--site-color-brand)",
          },
          {
            id: "fallback",
            name: "Fallback",
            size: 110,
            color: "var(--site-color-brand, red)",
          },
          {
            id: "other",
            name: "Other",
            size: 110,
            color: "var(--site-color-brand-dark)",
          },
          { id: "plain", name: "Plain", size: 100 },
        ],
      })
    ).toEqual([
      {
        id: "color.brand",
        message: "Brand is used by Word styles: Accent, Lead, Fallback.",
        used: true,
      },
    ]);
  });

  it("is refused on a write of the site style that drops it", () => {
    expect(() =>
      refuseDroppedSiteTextUses([brand], {
        tokens: [],
        wordStyles: [
          {
            id: "accent",
            name: "Accent",
            size: 112,
            color: { $token: "color.brand" },
          },
        ],
      })
    ).toThrow();
  });

  it("is not refused for a color no word style uses", () => {
    expect(
      siteTextReasons([brand], {
        tokens: [],
        wordStyles: [
          { id: "plain", name: "Plain", size: 100, color: "#123456" },
        ],
      })
    ).toEqual([]);
  });
});
