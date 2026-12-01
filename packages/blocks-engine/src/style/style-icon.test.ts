/**
 * A block style's icon: which stored values are one, which style a block's
 * icon comes from (the style it wears, else the ★ style, else its own), and
 * the one rule for a block's own icon against its style's.
 */
import { describe, expect, it } from "vitest";

import type { NamedClass } from "./named-class";
import {
  classIconOf,
  drawnIcon,
  NO_ICON,
  styleIconIssue,
  styleIconsKey,
  styleIconsOf,
} from "./style-icon";

function look(id: string, extra: Record<string, unknown> = {}): NamedClass {
  return {
    id,
    slug: id,
    orderIndex: 0,
    styles: {},
    blockType: "core/button",
    ...extra,
  } as NamedClass;
}

describe("a style's icon as stored", () => {
  it("reads an icon and its place, after the text unless it says before", () => {
    expect(classIconOf(look("a", { icon: "lucide:arrow-right" }))).toEqual({
      icon: "lucide:arrow-right",
      iconPlace: "after",
    });
    expect(
      classIconOf(look("a", { icon: "lucide:map-pin", iconPlace: "before" }))
    ).toEqual({ icon: "lucide:map-pin", iconPlace: "before" });
  });

  it("reads no icon from a style without one, or one it can't use", () => {
    expect(classIconOf(look("a"))).toBeUndefined();
    expect(classIconOf(look("a", { icon: 42 }))).toBeUndefined();
    expect(classIconOf(look("a", { icon: "not an id" }))).toBeUndefined();
    expect(classIconOf(look("a", { icon: NO_ICON }))).toBeUndefined();
    // A shared style is worn by any block, so it carries no button icon.
    expect(
      classIconOf({ ...look("a", { icon: "lucide:x" }), blockType: undefined })
    ).toBeUndefined();
    expect(classIconOf(null)).toBeUndefined();
  });

  it("has no issue with a style that has no icon, or a usable one", () => {
    expect(styleIconIssue(look("a"))).toBeUndefined();
    expect(
      styleIconIssue(look("a", { icon: "lucide:arrow-right" }))
    ).toBeUndefined();
    expect(
      styleIconIssue(
        look("a", { icon: "lucide:arrow-right", iconPlace: "before" })
      )
    ).toBeUndefined();
  });

  it("names an icon that isn't an icon id", () => {
    expect(styleIconIssue(look("a", { icon: "<svg>" }))).toMatch(/icon/);
    expect(styleIconIssue(look("a", { icon: 7 }))).toMatch(/icon/);
    expect(
      styleIconIssue(look("a", { icon: `lucide:${"a".repeat(200)}` }))
    ).toMatch(/icon/);
  });

  it("names a place that isn't before or after, or one with no icon", () => {
    expect(
      styleIconIssue(look("a", { icon: "lucide:x", iconPlace: "left" }))
    ).toMatch(/place/);
    expect(styleIconIssue(look("a", { iconPlace: "before" }))).toMatch(/place/);
  });

  it("names an icon on a style that isn't a block style", () => {
    expect(
      styleIconIssue({
        ...look("a", { icon: "lucide:x" }),
        blockType: undefined,
      })
    ).toMatch(/block style/);
  });
});

describe("the style a block's icon comes from", () => {
  const arrow = look("arrow", { icon: "lucide:arrow-right", orderIndex: 1 });
  const pin = look("pin", {
    icon: "lucide:map-pin",
    iconPlace: "before",
    orderIndex: 2,
  });
  const plain = look("plain", { orderIndex: 3 });

  it("is nothing at all for a library with no style icon", () => {
    expect(styleIconsOf([plain])).toBeUndefined();
    expect(styleIconsOf(undefined)).toBeUndefined();
    expect(styleIconsOf("not a list")).toBeUndefined();
  });

  it("is the style the block wears", () => {
    const of = styleIconsOf([arrow, pin, plain]);
    expect(of?.({ type: "core/button", classes: ["pin"] })).toEqual({
      icon: "lucide:map-pin",
      iconPlace: "before",
    });
    expect(of?.({ type: "core/button", classes: ["arrow"] })?.icon).toBe(
      "lucide:arrow-right"
    );
  });

  it("is none for a block wearing a style without one, or of another type", () => {
    const of = styleIconsOf([arrow, plain]);
    expect(of?.({ type: "core/button", classes: ["plain"] })).toBeUndefined();
    expect(of?.({ type: "core/text", classes: ["arrow"] })).toBeUndefined();
    expect(of?.({ type: "core/button" })).toBeUndefined();
  });

  it("is the ★ style's for a block wearing none of its type's styles", () => {
    const starred = look("star", {
      icon: "lucide:star",
      starred: true,
      orderIndex: 4,
    });
    const of = styleIconsOf([arrow, starred]);
    expect(of?.({ type: "core/button" })?.icon).toBe("lucide:star");
    expect(of?.({ type: "core/button", classes: ["arrow"] })?.icon).toBe(
      "lucide:arrow-right"
    );
  });

  it("is the block's own style's under a worn style that has none", () => {
    const own = look("own", {
      icon: "lucide:chevron-right",
      isDefault: true,
      orderIndex: 0,
    });
    const of = styleIconsOf([own, arrow, plain]);
    expect(of?.({ type: "core/button" })?.icon).toBe("lucide:chevron-right");
    expect(of?.({ type: "core/button", classes: ["plain"] })?.icon).toBe(
      "lucide:chevron-right"
    );
    expect(of?.({ type: "core/button", classes: ["arrow"] })?.icon).toBe(
      "lucide:arrow-right"
    );
  });
});

describe("a block's own icon against its style's", () => {
  const style = { icon: "lucide:arrow-right", iconPlace: "after" } as const;

  it("draws the style's icon, at its place, where the block sets none", () => {
    expect(drawnIcon({}, style)).toEqual(style);
    expect(drawnIcon({ icon: "", iconPlace: "before" }, style)).toEqual(style);
  });

  it("draws the block's own icon, at its own place, over the style's", () => {
    expect(
      drawnIcon({ icon: "lucide:map-pin", iconPlace: "before" }, style)
    ).toEqual({ icon: "lucide:map-pin", iconPlace: "before" });
    expect(drawnIcon({ icon: "lucide:map-pin" }, style)).toEqual({
      icon: "lucide:map-pin",
      iconPlace: "after",
    });
  });

  it("draws nothing for a block set to No icon", () => {
    expect(drawnIcon({ icon: NO_ICON }, style)).toBeNull();
    expect(drawnIcon({ icon: NO_ICON }, undefined)).toBeNull();
  });

  it("draws nothing with neither", () => {
    expect(drawnIcon({}, undefined)).toBeNull();
  });
});

describe("the key of a library's style icons", () => {
  const arrow = look("arrow", { icon: "lucide:arrow-right", orderIndex: 1 });

  it("is empty for a library with no style icon", () => {
    expect(styleIconsKey([look("plain")])).toBe("");
    expect(styleIconsKey(undefined)).toBe("");
  });

  it("is the same for two copies of one library, and moves with an icon, a place or ★", () => {
    const key = styleIconsKey([arrow]);
    expect(styleIconsKey([{ ...arrow }])).toBe(key);
    expect(styleIconsKey([{ ...arrow, icon: "lucide:map-pin" }])).not.toBe(
      key
    );
    expect(styleIconsKey([{ ...arrow, iconPlace: "before" }])).not.toBe(key);
    expect(styleIconsKey([{ ...arrow, starred: true }])).not.toBe(key);
  });
});
