/**
 * A Button icon's Gap offers the site's spacing steps, as every other gap
 * does, and nothing else: not its radii, not its widths. The catalog row
 * gets this only by the custom property it writes ending in "-gap"; a row
 * renamed away from that would offer every length the site has.
 */
import { getStyleProperty } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { variablesFor } from "../../styles/style-colour";

/** The one CSS leaf a catalog property writes. */
function leafOf(property: string) {
  const shape = getStyleProperty(property)?.shape;
  if (shape === undefined || !("cssProperty" in shape)) {
    throw new Error(`${property} has no single leaf`);
  }
  return shape;
}

// A spacing step, a radius and a width, all lengths: only the step is a gap's.
const TOKENS = {
  tokens: [
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
    { name: "space.lg", kind: "dimension", values: { light: "24px" } },
    { name: "radius.card", kind: "dimension", values: { light: "12px" } },
    { name: "content.width", kind: "dimension", values: { light: "72rem" } },
  ],
} as const;

describe("a Button icon's Gap", () => {
  it("offers the site's spacing steps, and only them", () => {
    const names = variablesFor(leafOf("iconGap"), TOKENS).map(
      token => token.name
    );
    // The site's own steps, beside the built-in ones the site is given.
    expect(names).toEqual(expect.arrayContaining(["space.sm", "space.lg"]));
    expect(names).not.toContain("radius.card");
    expect(names).not.toContain("content.width");
    expect(names.every(name => name.startsWith("space."))).toBe(true);
  });

  it("offers what the Menu's Gap offers, the one rule for every gap", () => {
    const names = (property: string) =>
      variablesFor(leafOf(property), TOKENS).map(token => token.name);
    expect(names("iconGap")).toEqual(names("menuGap"));
  });
});
