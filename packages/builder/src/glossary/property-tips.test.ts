/**
 * Every style setting has a plain tooltip of its own, apart from the engine
 * catalog's notes, which document the CSS for plugin authors.
 */
import { STYLE_CATALOG } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { PROPERTY_TIPS, propertyTip } from "./property-tips";
import { RETIRED_WORDS } from "./retired-words";

/**
 * Words of the CSS documentation an author reading a tooltip shouldn't meet:
 * each found in an engine note today ("per logical side", "cross-axis",
 * "replaced content", "Token-first").
 */
const DEVELOPER_WORDS =
  /\b(?:elements?|logical|tokens?|axis|cross-axis|main-axis|inline|replaced|flex|unitless|track|query|scheme|descendants?|siblings?)\b/i;

describe("the plain tooltips of the style settings", () => {
  it("gives every catalog property one", () => {
    const missing = STYLE_CATALOG.map(entry => entry.property).filter(
      property => (PROPERTY_TIPS[property] ?? "").trim() === ""
    );
    expect(missing).toEqual([]);
  });

  it("names no property the catalog doesn't have", () => {
    const known = new Set(STYLE_CATALOG.map(entry => entry.property));
    expect(Object.keys(PROPERTY_TIPS).filter(key => !known.has(key))).toEqual(
      []
    );
  });

  it("never repeats the engine's note for a property", () => {
    const same = STYLE_CATALOG.filter(
      entry => PROPERTY_TIPS[entry.property] === entry.summary
    ).map(entry => entry.property);
    expect(same).toEqual([]);
  });

  it("says each in plain words, with none of the CSS documentation's", () => {
    const technical = Object.entries(PROPERTY_TIPS)
      .filter(([, tip]) => DEVELOPER_WORDS.test(tip))
      .map(([property, tip]) => `${property}: ${tip}`);
    expect(technical).toEqual([]);
  });

  it("uses none of the words the glossary retires", () => {
    const path = "packages/builder/src/glossary/property-tips.ts";
    const used = Object.values(PROPERTY_TIPS).flatMap(tip =>
      RETIRED_WORDS.filter(
        rule =>
          (rule.where === undefined ||
            rule.where.some(prefix => path.startsWith(prefix))) &&
          rule.test(tip, path)
      ).map(rule => `${rule.id}: ${tip}`)
    );
    expect(used).toEqual([]);
  });

  it("says the words agreed for Padding and Max width", () => {
    expect(PROPERTY_TIPS.padding).toBe("Space inside the block's edges.");
    expect(PROPERTY_TIPS.maxWidth).toBe("The widest this block may get.");
  });

  it("falls back to the setting's own label, never to an engine note", () => {
    expect(propertyTip("acmeGlow", "Glow")).toBe("Glow");
    expect(propertyTip("padding", "Padding")).toBe(
      "Space inside the block's edges."
    );
  });
});
