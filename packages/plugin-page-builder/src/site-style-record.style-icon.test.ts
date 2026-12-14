import type { NamedClass } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { withCoreLooks } from "./core-looks";
import { checkStoredClasses } from "./site-style-record";
import { classOverrideOf } from "./site-style";

/*
 * A block style's icon in the stored site style: an icon id and its place on
 * a block style are kept; anything else under those names refuses the write,
 * and a read keeps the style without it.
 */

const policy = { defaults: withCoreLooks(undefined) };

/** A block style the site made, with an arrow. */
const arrow: NamedClass = {
  id: "look-arrow",
  slug: "button-arrow",
  label: "Primary with arrow",
  orderIndex: 10,
  blockType: "core/button",
  styles: { base: { base: { backgroundColor: "#1f4fd1" } } },
  icon: "lucide:arrow-right",
  iconPlace: "after",
};

const check = (stored: readonly unknown[]) =>
  checkStoredClasses(stored, policy);

describe("a block style's icon in the stored site style", () => {
  it("is kept with its place, and the style saves", () => {
    const { issues, value } = check([arrow]);
    expect(issues).toEqual([]);
    expect(value?.[0]).toEqual(arrow);
  });

  it("is kept with no place, which reads after the text", () => {
    const { iconPlace: _place, ...noPlace } = arrow;
    expect(check([noPlace]).issues).toEqual([]);
  });

  it("leaves a style with no icon saving exactly as before", () => {
    const { icon: _icon, iconPlace: _place, ...plain } = arrow;
    const { issues, value } = check([plain]);
    expect(issues).toEqual([]);
    expect(value?.[0]).toEqual(plain);
  });

  it("refuses an icon that isn't an icon id, and a read drops it", () => {
    const { issues, value } = check([{ ...arrow, icon: "<svg onload=x>" }]);
    expect(issues).toEqual([
      expect.stringMatching(/^classes\[0\] has an icon that isn't an icon id/),
    ]);
    expect(value?.[0]).not.toHaveProperty("icon");
    expect(value?.[0]).not.toHaveProperty("iconPlace");
    expect(value?.[0]?.styles).toEqual(arrow.styles);
  });

  it("refuses an icon place that isn't before or after", () => {
    const { issues, value } = check([{ ...arrow, iconPlace: "left" }]);
    expect(issues).toEqual([
      expect.stringMatching(/^classes\[0\] has an icon place that is neither/),
    ]);
    expect(value?.[0]).not.toHaveProperty("iconPlace");
  });

  it("refuses a place with no icon", () => {
    const { icon: _icon, ...placeOnly } = arrow;
    expect(check([placeOnly]).issues).toEqual([
      expect.stringMatching(/^classes\[0\] has an icon place but no icon/),
    ]);
  });

  it("refuses an icon on a shared style, which no block type owns", () => {
    const card = {
      id: "c-card",
      slug: "card",
      orderIndex: 0,
      styles: {},
      icon: "lucide:star",
    };
    expect(check([card]).issues).toEqual([
      expect.stringMatching(
        /^classes\[0\] has an icon, which only a block style/
      ),
    ]);
  });
});

describe("an override of a built-in block style that only sets an icon", () => {
  const configured = policy.defaults.classes ?? [];
  const primary = configured.find(
    entry => entry.id === "look:core/button:primary"
  ) as NamedClass;

  it("is kept: a comparison blind to the icon would drop it on save", () => {
    const withArrow: NamedClass = {
      ...primary,
      icon: "lucide:arrow-right",
      iconPlace: "after",
    };
    expect(classOverrideOf(configured, [withArrow])).toEqual([withArrow]);
    const before: NamedClass = { ...withArrow, iconPlace: "before" };
    expect(classOverrideOf(configured, [before])).toEqual([before]);
    // The control: an untouched copy is still not stored.
    expect(classOverrideOf(configured, [primary])).toEqual([]);
  });
});

describe("an icon on an override of a built-in that leaves its name out", () => {
  it("is kept: the override names the built-in Button style by its id", () => {
    const configured = policy.defaults.classes ?? [];
    const outline = configured.find(
      entry => entry.id === "look:core/button:outline"
    ) as NamedClass;
    // Stored as an override: the name the code gives may be left out.
    const { label: _label, ...override } = {
      ...outline,
      icon: "lucide:arrow-right",
    };
    const { issues, value } = check([override]);
    expect(issues).toEqual([]);
    expect(value?.[0]).toHaveProperty("icon", "lucide:arrow-right");
  });
});
