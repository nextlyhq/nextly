/**
 * A duplicated block style keeps its icon and its place, as it keeps its
 * values: "Primary with arrow" copied is still a style with the arrow.
 */
import type { NamedClass } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { duplicateStylePlan } from "./block-style-plans";

const withArrow: NamedClass = {
  id: "look-arrow",
  slug: "button-primary-with-arrow",
  label: "Primary with arrow",
  orderIndex: 1,
  blockType: "core/button",
  styles: { base: { base: { color: "white" } } } as NamedClass["styles"],
  icon: "lucide:arrow-right",
  iconPlace: "before",
};

describe("a duplicated block style with an icon", () => {
  it("keeps the icon and its place in the copy", () => {
    const plan = duplicateStylePlan(
      [withArrow],
      withArrow.id,
      "Button",
      () => "copy-id"
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).toEqual({
      id: "copy-id",
      slug: "button-primary-with-arrow-copy",
      label: "Primary with arrow copy",
      orderIndex: 2,
      blockType: "core/button",
      styles: withArrow.styles,
      icon: "lucide:arrow-right",
      iconPlace: "before",
    });
  });

  it("adds no icon to the copy of a style without one", () => {
    const { icon: _icon, iconPlace: _place, ...plain } = withArrow;
    const plan = duplicateStylePlan([plain], plain.id, "Button", () => "c");
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).not.toHaveProperty("icon");
    expect(plan.classes.at(-1)).not.toHaveProperty("iconPlace");
  });
});
