/**
 * The site's widths as Design › Spacing lists them: Content width first
 * whatever order the site stores, then every other length named as a width,
 * moved only among themselves.
 */
import {
  defaultSiteTokens,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  lengthFamilyOf,
  typeScaleProperty,
  variableGroups,
  writeTokenValue,
} from "./tokens-studio";
import { moveVariable, variablePlace } from "./tokens-studio-order";
import { valueFieldFor } from "./variable-value-controls";
import { isSiteDefaultWidth, isWidth } from "./widths";

const dim = (name: string, light: string): SiteToken => ({
  name,
  kind: "dimension",
  values: { light },
});

/** A site whose own widths are stored before its Content width. */
const SITE: SiteTokenSet = {
  tokens: [
    dim("content.wide", "90rem"),
    dim("content.reading-width", "720px"),
    dim("content.width", "72rem"),
    dim("size.logo", "40px"),
  ],
};

const listed = (tokens: SiteTokenSet, group: string): string[] =>
  variableGroups(tokens)
    .find(candidate => candidate.group === group)
    ?.entries.map(entry => entry.row.identity) ?? [];

describe("what counts as a width", () => {
  it("is Content width and any length named for the content, and nothing else", () => {
    expect(isWidth(dim("content.width", "72rem"))).toBe(true);
    expect(isWidth(dim("content.wide", "90rem"))).toBe(true);
    expect(isWidth(dim("size.logo", "40px"))).toBe(false);
    expect(isWidth(dim("space.4", "1rem"))).toBe(false);
    // Named for the content, but no length.
    expect(isWidth({ name: "content.background", kind: "color" })).toBe(false);
    expect(isWidth({ name: "content.weight", kind: "number" })).toBe(false);
  });

  it("goes by what a length says it is for, over its name", () => {
    const article = dim("size.article", "720px");
    expect(isWidth(article)).toBe(false);
    expect(isWidth({ ...article, purpose: "width" })).toBe(true);
    for (const purpose of ["padding", "margin", "gap", "any"] as const) {
      expect(isWidth({ ...dim("content.wide", "90rem"), purpose })).toBe(false);
    }
    // Only a length is ever a width, whatever it says.
    expect(isWidth({ name: "width", kind: "number", purpose: "width" })).toBe(
      false
    );
  });

  it("lists each by what it says: a width in Widths, spacing in Spacing", () => {
    const tokens: SiteTokenSet = {
      tokens: [
        { ...dim("space.article", "720px"), purpose: "width" },
        { ...dim("content.gap", "24px"), purpose: "gap" },
      ],
    };
    expect(listed(tokens, "content")).toEqual(["space.article"]);
    expect(listed(tokens, "spacing")).toEqual(["content.gap"]);
    // A width named as spacing is in no family of lengths, so its editor
    // doesn't ask what spacing it is for.
    expect(
      lengthFamilyOf({ ...dim("space.article", "720px"), purpose: "width" })
    ).toBeUndefined();
  });

  it("has one site default, Content width", () => {
    expect(isSiteDefaultWidth({ identity: "content.width" })).toBe(true);
    expect(isSiteDefaultWidth({ identity: "content.wide" })).toBe(false);
  });

  it("knows Content width by its identity: renamed it still is, another of its name is not", () => {
    // The page reads the width stored under the identity, whatever its name.
    const tokens: SiteTokenSet = {
      tokens: [
        { ...dim("content.width", "90rem"), id: "content.wide" },
        dim("content.reading-width", "720px"),
        { ...dim("content.main", "72rem"), id: "content.width" },
      ],
    };
    expect(listed(tokens, "content")).toEqual([
      "content.width",
      "content.wide",
      "content.reading-width",
    ]);
    // It moves nowhere, and the one that only has its name moves freely.
    expect(moveVariable(tokens, "content.width", { by: 1 })).toBeUndefined();
    const moved = moveVariable(tokens, "content.wide", { by: 1 });
    expect(moved === undefined ? [] : listed(moved, "content")).toEqual([
      "content.width",
      "content.reading-width",
      "content.wide",
    ]);
  });
});

describe("a width whose code name starts as a line height's", () => {
  /** A type size, and a width that shares its last word. */
  const ARTICLE: SiteTokenSet = {
    tokens: [
      dim("font-size.article", "18px"),
      { ...dim("line-height.article", "720px"), purpose: "width" },
    ],
  };

  it("stays in Widths, and is not paired with the type size of its name", () => {
    expect(listed(ARTICLE, "content")).toEqual(["line-height.article"]);
    const sizes = variableGroups(ARTICLE).find(each => each.group === "type");
    expect(sizes?.entries.map(entry => entry.lineHeight)).toEqual([undefined]);
    // The same name saying nothing is the size's line height, as before.
    const paired = variableGroups({
      tokens: [
        dim("font-size.article", "18px"),
        dim("line-height.article", "28px"),
      ],
    }).find(each => each.group === "type");
    expect(paired?.entries.map(entry => entry.lineHeight?.name)).toEqual([
      "line-height.article",
    ]);
  });

  it("is no line height to its editor, so it is edited as any width is", () => {
    const width = ARTICLE.tokens[1] as SiteToken;
    const plain = {
      ...dim("content.article", "720px"),
      purpose: "width",
    } as const;
    expect(typeScaleProperty(width)).toBeUndefined();
    expect(valueFieldFor(width)).toBe(valueFieldFor(plain));
    expect(typeScaleProperty(dim("line-height.article", "28px"))).toBe(
      "line-height"
    );
  });

  it("stays a width when a number is typed: px, as every length reads one", () => {
    const wrote = writeTokenValue(ARTICLE, 1, "light", "800");
    expect("tokens" in wrote ? wrote.tokens.tokens[1] : wrote).toEqual({
      name: "line-height.article",
      kind: "dimension",
      values: { light: "800px" },
      purpose: "width",
    });
  });
});

describe("the Widths group", () => {
  it("lists Content width first, then the site's widths in their stored order", () => {
    expect(listed(SITE, "content")).toEqual([
      "content.width",
      "content.wide",
      "content.reading-width",
    ]);
    expect(listed(SITE, "other")).toEqual(["size.logo"]);
    // An order that names another width first changes only the others.
    expect(
      listed(
        {
          ...SITE,
          order: ["content.reading-width", "content.wide", "content.width"],
        },
        "content"
      )
    ).toEqual(["content.width", "content.reading-width", "content.wide"]);
  });

  it("lists a site's Content width alone where it has no other", () => {
    expect(listed({ tokens: defaultSiteTokens() }, "content")).toEqual([
      "content.width",
    ]);
  });

  it("moves the other widths among themselves, and Content width nowhere", () => {
    const moved = moveVariable(SITE, "content.reading-width", { by: -1 });
    expect(moved === undefined ? [] : listed(moved, "content")).toEqual([
      "content.width",
      "content.reading-width",
      "content.wide",
    ]);
    // The first of them is at the top already: Content width is not passed.
    expect(moveVariable(SITE, "content.wide", { by: -1 })).toBeUndefined();
    expect(
      moveVariable(SITE, "content.wide", { before: "content.width" })
    ).toBeUndefined();
    expect(moveVariable(SITE, "content.width", { by: 1 })).toBeUndefined();
    expect(variablePlace(SITE, "content.width")).toEqual({
      first: true,
      last: true,
    });
    expect(variablePlace(SITE, "content.wide")).toEqual({
      first: true,
      last: false,
    });
  });
});
