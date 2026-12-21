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

import { lengthFamilyOf, variableGroups } from "./tokens-studio";
import { moveVariable, variablePlace } from "./tokens-studio-order";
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
    expect(isSiteDefaultWidth({ name: "content.width" })).toBe(true);
    expect(isSiteDefaultWidth({ name: "content.wide" })).toBe(false);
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
