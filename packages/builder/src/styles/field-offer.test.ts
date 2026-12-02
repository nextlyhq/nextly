/**
 * What saved values each size field offers, for every length the style
 * catalog has: a field offers only the values made for what it is for.
 *
 * Read from the catalog itself rather than from a list written here, so a
 * length the catalog gains is judged by the same rule the day it lands.
 *
 * @module field-offer.test
 */
import {
  STYLE_CATALOG,
  type SiteTokenSet,
  type StyleLeaf,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { variableGroupOf } from "../panels/design/tokens-studio";

import { spacingFieldLeaf, variablesFor } from "./style-colour";

/** One value of every kind of saved length, beside the site's defaults. */
const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "space.md", kind: "dimension", values: { light: "16px" } },
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    { name: "content.width", kind: "dimension", values: { light: "72rem" } },
    { name: "font-size.lead", kind: "dimension", values: { light: "1.25rem" } },
    {
      name: "line-height.lead",
      kind: "dimension",
      values: { light: "1.75rem" },
    },
  ],
};

/** Every length leaf in the catalog, found wherever its shapes nest it. */
function lengthLeaves(): StyleLeaf[] {
  const found = new Map<string, StyleLeaf>();
  const visit = (shape: unknown): void => {
    if (shape === null || typeof shape !== "object") return;
    const record = shape as Record<string, unknown>;
    if (record.kind === "dimension" && typeof record.cssProperty === "string") {
      found.set(record.cssProperty, shape as StyleLeaf);
    }
    for (const value of Object.values(record)) visit(value);
  };
  for (const entry of STYLE_CATALOG as unknown as readonly {
    shape: unknown;
  }[]) {
    visit(entry.shape);
  }
  return [...found.values()];
}

/**
 * The Design group of the saved values each catalog length offers, written
 * out property by property rather than derived by a rule, so it is a second
 * reading of the spec and not a copy of the code's own matching: `null` for
 * a length that offers none. A length the catalog gains fails until it is
 * named here.
 */
const OFFERED: Readonly<Record<string, string | null>> = {
  "margin-block-start": "spacing",
  "margin-block-end": "spacing",
  "margin-inline-start": "spacing",
  "margin-inline-end": "spacing",
  "padding-block-start": "spacing",
  "padding-block-end": "spacing",
  "padding-inline-start": "spacing",
  "padding-inline-end": "spacing",
  gap: "spacing",
  "row-gap": "spacing",
  "column-gap": "spacing",
  "inset-block-start": "spacing",
  "inset-block-end": "spacing",
  "inset-inline-start": "spacing",
  "inset-inline-end": "spacing",
  // The space between a button's icon and its words: a gap.
  "--nx-pb-button-icon-gap": "spacing",
  // A menu's own spacing and corners, written as custom properties.
  "--nx-pb-menu-gap": "spacing",
  "--nx-pb-menu-dropdown-padding": "spacing",
  "--nx-pb-menu-button-padding": "spacing",
  "--nx-pb-menu-panel-padding": "spacing",
  "--nx-pb-menu-dropdown-radius": "radius",
  "--nx-pb-menu-button-radius": "radius",
  width: "content",
  "min-width": "content",
  "max-width": "content",
  "border-radius": "radius",
  "border-start-start-radius": "radius",
  "border-start-end-radius": "radius",
  "border-end-start-radius": "radius",
  "border-end-end-radius": "radius",
  "font-size": "type",
  "line-height": "type",
  height: null,
  "min-height": null,
  "max-height": null,
  "flex-basis": null,
  "letter-spacing": null,
  "word-spacing": null,
  "--nx-pb-button-icon-size": null,
  "border-block-start-width": null,
  "border-block-end-width": null,
  "border-inline-start-width": null,
  "border-inline-end-width": null,
  "outline-width": null,
  "outline-offset": null,
};

describe("the saved values a size field offers", () => {
  const leaves = lengthLeaves();

  it("reads every length in the catalog", () => {
    const properties = leaves.map(leaf => leaf.cssProperty);
    for (const property of [
      "width",
      "height",
      "gap",
      "font-size",
      "letter-spacing",
      "border-radius",
    ]) {
      expect(properties).toContain(property);
    }
  });

  it.each(lengthLeaves().map(leaf => [leaf.cssProperty, leaf] as const))(
    "%s offers only the values made for it",
    (cssProperty, leaf) => {
      const groups = new Set(
        variablesFor(leaf, TOKENS).map(variable => variableGroupOf(variable))
      );
      expect(
        Object.hasOwn(OFFERED, cssProperty),
        `${cssProperty} is not in the table of what each length offers`
      ).toBe(true);
      const wanted = OFFERED[cssProperty];
      expect([...groups]).toEqual(
        wanted === null || wanted === undefined ? [] : [wanted]
      );
    }
  );

  it("keeps the spacing on a Spacer's height, which offers nothing as a plain height", () => {
    const height = leaves.find(leaf => leaf.cssProperty === "height");
    if (height === undefined) throw new Error("the catalog has no height");
    const groupsOf = (leaf: StyleLeaf) => [
      ...new Set(
        variablesFor(leaf, TOKENS).map(variable => variableGroupOf(variable))
      ),
    ];
    expect(groupsOf(height)).toEqual([]);
    expect(groupsOf(spacingFieldLeaf(height))).toEqual(["spacing"]);
  });

  it("never offers a heading size outside a font size", () => {
    for (const leaf of leaves) {
      if (leaf.cssProperty === "font-size") continue;
      const names = variablesFor(leaf, TOKENS).map(variable => variable.name);
      expect(names.filter(name => name.startsWith("font-size."))).toEqual([]);
    }
  });
});
