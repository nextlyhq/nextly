/**
 * What the Design panel's filters list: the usage filter, one rule for the
 * Colors and the Styles tab, and Locked beside it.
 */
import { describe, expect, it } from "vitest";

import {
  inSharedStyleFilter,
  keptByUsage,
  sharedStyleFilterEmpty,
  type SharedStyleFilter,
} from "./usage-filter-rule";

describe("keptByUsage", () => {
  it("lists what is unused and what the page uses apart, neither implying the other", () => {
    // A style a block on the page wears unsaved is on the page, and nothing
    // saved uses it yet; one used elsewhere only is neither.
    const onPage = { unused: false, onPage: true };
    const elsewhere = { unused: false, onPage: false };
    const unused = { unused: true, onPage: false };
    const listed = (filter: "all" | "unused" | "page") =>
      [onPage, elsewhere, unused].map(row => keptByUsage(filter, row));
    expect(listed("all")).toEqual([true, true, true]);
    expect(listed("unused")).toEqual([false, false, true]);
    expect(listed("page")).toEqual([true, false, false]);
  });
});

describe("inSharedStyleFilter", () => {
  const both: SharedStyleFilter = { usage: "unused", locked: true };
  it("lists only what both filters keep", () => {
    const standing = (use: "used" | "unused" | undefined) => ({
      use,
      onPage: false,
    });
    expect(
      inSharedStyleFilter({ locked: true }, both, standing("unused"))
    ).toBe(true);
    expect(
      inSharedStyleFilter({ locked: false }, both, standing("unused"))
    ).toBe(false);
    expect(inSharedStyleFilter({ locked: true }, both, standing("used"))).toBe(
      false
    );
    // Not counted in full yet is not unused.
    expect(
      inSharedStyleFilter({ locked: true }, both, standing(undefined))
    ).toBe(false);
  });
});

describe("sharedStyleFilterEmpty", () => {
  it("names the filters chosen, and the search when there is one", () => {
    const says = (
      usage: SharedStyleFilter["usage"],
      locked: boolean,
      query = ""
    ) => sharedStyleFilterEmpty({ usage, locked }, query);
    expect(says("unused", false)).toBe("No unused shared styles.");
    expect(says("page", true)).toBe(
      "No locked shared styles used on this page."
    );
    expect(says("all", false, "card")).toBe("No shared styles match “card”.");
  });
});
