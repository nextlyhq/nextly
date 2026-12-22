/**
 * What counts as one of the site's widths is asked in two packages: the
 * builder groups the Design panel and fills a width field's list by it, and
 * this plugin decides by it whether a site's code already brings widths, so a
 * new site is given none. This package can't import the builder's function,
 * which is not one of its exports, so each holds its own copy, and the one
 * table here holds both to the same answers.
 *
 * The builder's is read from its source, as no entry of the package gives it.
 *
 * @module site-widths-parity.test
 */
import type { SiteToken } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { isWidth } from "../../builder/src/panels/design/widths";

import { suppliesWidths } from "./site-style-starter";

type Purpose = NonNullable<SiteToken["purpose"]>;

/** Every purpose but width, held to the type so a new one is asked about. */
const OTHER_PURPOSES: Readonly<Record<Exclude<Purpose, "width">, true>> = {
  padding: true,
  margin: true,
  gap: true,
  any: true,
};

const length = (name: string, purpose?: SiteToken["purpose"]): SiteToken => ({
  name,
  kind: "dimension",
  values: { light: "60rem" },
  ...(purpose === undefined ? {} : { purpose }),
});

/** A length saying a purpose this version doesn't know, as stored data may. */
function saysUnknown(name: string): SiteToken {
  return JSON.parse(
    JSON.stringify({ ...length(name), purpose: "hero" })
  ) as SiteToken;
}

/** Each case: what it is, the value, and whether it is a width. */
const CASES: readonly (readonly [string, SiteToken, boolean])[] = [
  ["a length that says width", length("size.article", "width"), true],
  ["one named as a width too", length("content.wide", "width"), true],
  ...Object.keys(OTHER_PURPOSES).flatMap(
    (purpose): (readonly [string, SiteToken, boolean])[] => [
      [
        `one that says ${purpose}, named as a width`,
        length("content.wide", purpose as Purpose),
        false,
      ],
      [
        `one that says ${purpose}`,
        length("space.card", purpose as Purpose),
        false,
      ],
    ]
  ),
  ["Content width, saying nothing", length("content.width"), true],
  ["a name starting with content.", length("content.wide"), true],
  ["any other name", length("size.article"), false],
  ["content. not at the start", length("card.content.wide"), false],
  ["a first word only starting so", length("contents.wide"), false],
  ["an unknown purpose, named as a width", saysUnknown("content.wide"), false],
  ["an unknown purpose", saysUnknown("size.article"), false],
  [
    "a color named for the content",
    {
      name: "content.background",
      kind: "color",
      values: { light: "#ffffff" },
    },
    false,
  ],
  [
    "a number that says width",
    {
      name: "content.ratio",
      kind: "number",
      values: { light: "1.5" },
      purpose: "width",
    },
    false,
  ],
];

describe("whether a value is one of the site's widths", () => {
  it.each(CASES)("%s", (_what, token, expected) => {
    expect(isWidth(token), "in the builder's lists").toBe(expected);
    expect(
      suppliesWidths({ tokens: [token] }),
      "for a new site's starting widths"
    ).toBe(expected);
  });
});
