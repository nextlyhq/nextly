/**
 * A block style's icon and its place are one value in a three-way merge, as
 * a fluid size and the sizes it was made from are: a merge never stores one
 * side's place beside the other side's icon, or a place with no icon, which
 * the stored site style refuses.
 */
import { describe, expect, it } from "vitest";

import { checkStoredClasses } from "./site-style-record";
import { mergeSiteStyleSection } from "./site-style-merge";

const style = (extra: Record<string, unknown> = {}) => ({
  id: "look-arrow",
  slug: "button-arrow",
  orderIndex: 1,
  blockType: "core/button",
  styles: {},
  ...extra,
});

describe("a style's icon in a three-way merge", () => {
  it("never keeps a place beside an icon the other side removed", () => {
    const base = style({ icon: "lucide:arrow-right" });
    // They removed the icon; mine, opened before, set the place.
    const theirs = style();
    const mine = style({ icon: "lucide:arrow-right", iconPlace: "before" });
    for (const prefer of ["mine", "theirs"] as const) {
      const merged = mergeSiteStyleSection(
        "classes",
        [base],
        [mine],
        [theirs],
        prefer
      );
      const [entry] = merged.value as Record<string, unknown>[];
      // Whichever side is kept, the icon and its place come from it.
      expect(entry).toEqual(prefer === "mine" ? mine : theirs);
      expect(checkStoredClasses(merged.value).issues).toEqual([]);
      expect(merged.conflicts).toHaveLength(1);
    }
  });

  it("keeps an icon one side changed, and the other side's other edit", () => {
    const base = style({ icon: "lucide:arrow-right" });
    const mine = style({ icon: "lucide:map-pin", iconPlace: "before" });
    const theirs = style({
      icon: "lucide:arrow-right",
      styles: { base: { base: { color: "red" } } },
    });
    const merged = mergeSiteStyleSection(
      "classes",
      [base],
      [mine],
      [theirs],
      "mine"
    );
    expect(merged.value).toEqual([
      style({
        icon: "lucide:map-pin",
        iconPlace: "before",
        styles: { base: { base: { color: "red" } } },
      }),
    ]);
    expect(merged.conflicts).toEqual([]);
  });
});
