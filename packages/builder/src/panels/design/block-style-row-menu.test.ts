/**
 * What a block style's ⋯ menu offers, from what the style is: the site's
 * own, built-in, or the block's own style.
 */
import { describe, expect, it } from "vitest";

import { blockStyleOffers, offersAny } from "./block-style-row-menu";

const kind = (over: Partial<Parameters<typeof blockStyleOffers>[0]>) => ({
  own: false,
  builtIn: false,
  starred: false,
  hidden: false,
  ...over,
});

describe("what a block style's menu offers", () => {
  it("lets the site edit, rename, duplicate and remove its own style, Hide grayed saying why", () => {
    expect(blockStyleOffers(kind({}), false, "Button")).toEqual({
      edit: true,
      setDefault: true,
      rename: true,
      duplicate: true,
      hide: undefined,
      remove: true,
      reasons: { hide: "Your own styles can be removed instead" },
    });
  });

  it("lets a built-in style be edited, duplicated and hidden, never renamed or removed", () => {
    expect(blockStyleOffers(kind({ builtIn: true }), false, "Button")).toEqual({
      edit: true,
      setDefault: true,
      rename: false,
      duplicate: true,
      hide: "hide",
      remove: false,
      reasons: {
        rename: "Built-in styles keep their name",
        remove: "Built-in styles can be hidden, not removed",
      },
    });
    expect(
      blockStyleOffers(kind({ builtIn: true, hidden: true }), false, "Button")
        .hide
    ).toBe("show");
  });

  it("offers the block's own style editing and ★ back, every other action grayed saying why", () => {
    expect(
      blockStyleOffers(kind({ own: true, builtIn: true }), false, "Button")
    ).toEqual({
      edit: true,
      setDefault: true,
      rename: false,
      duplicate: false,
      hide: undefined,
      remove: false,
      reasons: {
        rename: "The block's own style keeps its name",
        duplicate: "Start a new style from it with + New button style",
        hide: "The block's own style can't be hidden",
        remove: "The block's own style can't be removed",
      },
    });
  });

  it("doesn't offer ★ to the style that already carries it, and says why", () => {
    const offers = blockStyleOffers(kind({ starred: true }), false, "Button");
    expect(offers.setDefault).toBe(false);
    expect(offers.reasons.setDefault).toBe("Already the default");
  });

  it("offers nothing while read-only", () => {
    const none = blockStyleOffers(kind({}), true, "Button");
    expect(offersAny(none)).toBe(false);
    // The control: a writable one offers something.
    expect(offersAny(blockStyleOffers(kind({}), false, "Button"))).toBe(true);
  });
});
