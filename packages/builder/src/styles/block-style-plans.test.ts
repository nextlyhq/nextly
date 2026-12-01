/**
 * What each block style action stores: the whole class list after it, made
 * against the list the host's queue holds.
 */
import {
  starredLooksOf,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  duplicateStylePlan,
  newBlockStylePlan,
  renameBlockStylePlan,
  withDefaultBlockStyle,
  withHiddenBlockStyle,
} from "./block-style-plans";

const values = (set: Record<string, unknown>): NodeStyles =>
  ({ base: { base: set } }) as unknown as NodeStyles;

const primary: NamedClass = {
  id: "look:core/button:primary",
  slug: "button-primary",
  label: "Primary",
  orderIndex: 0,
  blockType: "core/button",
  isDefault: true,
  styles: values({ color: "purple" }),
};
const outline: NamedClass = {
  id: "look:core/button:outline",
  slug: "button-outline",
  label: "Outline",
  orderIndex: 1,
  blockType: "core/button",
  styles: values({ color: "red" }),
};
const card: NamedClass = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 2,
  styles: {},
};
const library = [primary, outline, card];
const mint = () => "new-id";

/** The ★ style of a type, as the compiler reads it. */
const starOf = (classes: readonly NamedClass[], type: string) =>
  starredLooksOf(classes).get(type)?.id;

describe("a new block style", () => {
  it("starts from the block's own style: the site's edits to its base", () => {
    const plan = newBlockStylePlan(
      library,
      "core/button",
      " Ghost ",
      "Button",
      { from: "own" },
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.id).toBe("new-id");
    expect(plan.classes.slice(0, 3)).toEqual(library);
    expect(plan.classes.at(-1)).toEqual({
      id: "new-id",
      slug: "button-ghost",
      label: "Ghost",
      orderIndex: 3,
      blockType: "core/button",
      styles: values({ color: "purple" }),
    });
  });

  it("starts from the own style the compiler reads, where a library holds two", () => {
    // Later in the array, first in the library's order: the one the page uses.
    const red: NamedClass = {
      ...primary,
      id: "own-red",
      slug: "button-red",
      orderIndex: 9,
      styles: values({ color: "red" }),
    };
    const purple: NamedClass = { ...primary, orderIndex: 0 };
    const plan = newBlockStylePlan(
      [red, purple, outline],
      "core/button",
      "Ghost",
      "Button",
      { from: "own" },
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)?.styles).toEqual(values({ color: "purple" }));
  });

  it("starts from the style picked, a copy of its values, and takes none of its marks", () => {
    // Outline carrying every mark a style can: ★, hidden and locked.
    const marked = library.map(entry =>
      entry === outline
        ? { ...outline, hidden: true as const, locked: true as const }
        : entry
    );
    const starred = withDefaultBlockStyle(marked, "core/button", outline.id);
    const plan = newBlockStylePlan(
      starred,
      "core/button",
      "Ghost",
      "Button",
      { from: "style", id: outline.id },
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)?.styles).toEqual(values({ color: "red" }));
    // A copy, so editing the new style never edits the one it started from.
    expect(plan.classes.at(-1)?.styles).not.toBe(outline.styles);
    // Never ★ itself: the ★ stays where the author put it.
    expect(starOf(plan.classes, "core/button")).toBe(outline.id);
    for (const mark of ["starred", "hidden", "locked"]) {
      expect(plan.classes.at(-1)).not.toHaveProperty(mark);
    }
  });

  it("starts Blank with no values of its own, so the block's base look shows", () => {
    const plan = newBlockStylePlan(
      library,
      "core/button",
      "Plain",
      "Button",
      { from: "blank" },
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).toEqual({
      id: "new-id",
      slug: "button-plain",
      label: "Plain",
      orderIndex: 3,
      blockType: "core/button",
      styles: {},
    });
  });

  it("is refused a start that is gone, or that belongs to another block type", () => {
    const gone = {
      ok: false,
      reason: "This block style is no longer on the site.",
    };
    expect(
      newBlockStylePlan(
        library,
        "core/button",
        "Ghost",
        "Button",
        { from: "style", id: "removed" },
        mint
      )
    ).toEqual(gone);
    const rounded: NamedClass = {
      id: "look:core/image:rounded",
      slug: "image-rounded",
      label: "Rounded",
      orderIndex: 3,
      blockType: "core/image",
      styles: values({ borderRadius: "12px" }),
    };
    expect(
      newBlockStylePlan(
        [...library, rounded],
        "core/button",
        "Ghost",
        "Button",
        { from: "style", id: rounded.id },
        mint
      )
    ).toEqual(gone);
    // A block's own style is started from as "own", never by its id.
    expect(
      newBlockStylePlan(
        library,
        "core/button",
        "Ghost",
        "Button",
        { from: "style", id: primary.id },
        mint
      )
    ).toEqual(gone);
    // A type with no own style on the site has none to start from.
    expect(
      newBlockStylePlan(
        library,
        "core/image",
        "Ghost",
        "Image",
        { from: "own" },
        mint
      )
    ).toEqual(gone);
  });

  it("is refused a name the block type already has, or none", () => {
    const own = { from: "own" } as const;
    expect(
      newBlockStylePlan(library, "core/button", "outline", "Button", own, mint)
    ).toEqual({
      ok: false,
      reason:
        "Button already has a style named “outline”. Choose another name.",
    });
    expect(
      newBlockStylePlan(library, "core/button", "  ", "Button", own, mint)
    ).toEqual({ ok: false, reason: "A block style needs a name." });
    expect(
      newBlockStylePlan(library, "core/button", "!!", "Button", own, mint)
    ).toEqual({
      ok: false,
      reason: "Use at least one letter or digit in the name.",
    });
  });

  it("may share a name with another block type's style or a shared style", () => {
    const plan = newBlockStylePlan(
      library,
      "core/image",
      "Card",
      "Image",
      { from: "blank" },
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)?.slug).toBe("image-card");
  });
});

describe("a duplicated shared style", () => {
  const card: NamedClass = {
    id: "card",
    slug: "card",
    label: "Card look",
    orderIndex: 4,
    locked: true,
    styles: { base: { base: { opacity: 0.5 } } },
  };

  it("is a shared style named as a copy, with a class name of its own and none of the marks", () => {
    const plan = duplicateStylePlan([card], card.id, "Shared style", mint);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).toEqual({
      id: "new-id",
      slug: "card-look-copy",
      label: "Card look copy",
      orderIndex: 5,
      styles: card.styles,
    });
    // A copy: an edit to it never edits the one it came from.
    expect(plan.classes.at(-1)?.styles).not.toBe(card.styles);
  });

  it("takes the next free name and class name where the copy's are taken", () => {
    const taken: NamedClass = {
      id: "taken",
      slug: "card-look-copy",
      label: "Card look copy",
      orderIndex: 5,
      styles: {},
    };
    const plan = duplicateStylePlan(
      [card, taken],
      card.id,
      "Shared style",
      mint
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)?.label).toBe("Card look copy 2");
    expect(plan.classes.at(-1)?.slug).toBe("card-look-copy-2");
    // Nothing else in the library changes.
    expect(plan.classes.slice(0, 2)).toEqual([card, taken]);
  });
});

describe("a duplicated block style", () => {
  it("is the site's own copy, named as a copy, with none of the marks", () => {
    const marked: NamedClass[] = [
      primary,
      { ...outline, starred: true, hidden: true, locked: true },
    ];
    const plan = duplicateStylePlan(marked, outline.id, "Button", mint);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).toEqual({
      id: "new-id",
      slug: "button-outline-copy",
      label: "Outline copy",
      orderIndex: 2,
      blockType: "core/button",
      styles: outline.styles,
    });
    const again = duplicateStylePlan(
      plan.classes,
      outline.id,
      "Button",
      () => "third"
    );
    if (!again.ok) throw new Error(again.reason);
    expect(again.classes.at(-1)?.label).toBe("Outline copy 2");
  });

  it("fits a long name's copy within a name's length, each copy with a class name of its own", () => {
    const long: NamedClass = {
      ...outline,
      id: "long",
      slug: "button-long",
      label: "L".repeat(80),
    };
    const first = duplicateStylePlan(
      [long],
      long.id,
      "Button",
      () => "c1"
    );
    if (!first.ok) throw new Error(first.reason);
    const copy = first.classes.at(-1);
    expect(copy?.label?.length).toBeLessThanOrEqual(80);
    expect(copy?.label).toMatch(/^L+ copy$/);
    const second = duplicateStylePlan(
      first.classes,
      long.id,
      "Button",
      () => "c2"
    );
    if (!second.ok) throw new Error(second.reason);
    expect(second.classes.at(-1)?.label).toMatch(/^L+ copy 2$/);
    const slugs = second.classes.map(entry => entry.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("is refused, rather than counting on, once every copy's name is taken", () => {
    const copies: NamedClass[] = Array.from({ length: 999 }, (_, at) => ({
      ...outline,
      id: `copy-${at + 1}`,
      slug: `button-outline-copy-${at + 1}`,
      label: at === 0 ? "Outline copy" : `Outline copy ${at + 1}`,
    }));
    expect(
      duplicateStylePlan([outline, ...copies], outline.id, "Button", mint)
    ).toEqual({
      ok: false,
      reason:
        "Button has as many copies of “Outline” as a name can count. Rename one first.",
    });
  });

  it("is refused for a style no longer on the site, or a block's own style", () => {
    const gone = {
      ok: false,
      reason: "This block style is no longer on the site.",
    };
    expect(duplicateStylePlan(library, "nope", "Button", mint)).toEqual(
      gone
    );
    expect(
      duplicateStylePlan(library, primary.id, "Button", mint)
    ).toEqual(gone);
  });
});

describe("a renamed block style", () => {
  const ghost: NamedClass = {
    id: "ghost",
    slug: "button-ghost",
    label: "Ghost",
    orderIndex: 2,
    blockType: "core/button",
    styles: {},
  };

  it("changes its name only, never its id or class name", () => {
    const plan = renameBlockStylePlan(
      [primary, outline, ghost],
      ghost.id,
      " Soft ghost ",
      "Button"
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.classes.at(-1)).toEqual({ ...ghost, label: "Soft ghost" });
    expect(plan.classes.slice(0, 2)).toEqual([primary, outline]);
  });

  it("may keep its own name in another case, never take another style's", () => {
    const own = renameBlockStylePlan(
      [outline, ghost],
      ghost.id,
      "GHOST",
      "Button"
    );
    expect(own.ok).toBe(true);
    expect(
      renameBlockStylePlan([outline, ghost], ghost.id, "Outline", "Button")
    ).toEqual({
      ok: false,
      reason:
        "Button already has a style named “Outline”. Choose another name.",
    });
    expect(
      renameBlockStylePlan([outline, ghost], ghost.id, "", "Button")
    ).toEqual({ ok: false, reason: "A block style needs a name." });
  });

  it("is refused for a locked style, which may still be duplicated", () => {
    const locked: NamedClass = { ...ghost, locked: true };
    expect(
      renameBlockStylePlan([outline, locked], ghost.id, "Soft", "Button")
    ).toEqual({
      ok: false,
      reason: "Ghost is locked, so it can't be renamed.",
    });
    expect(
      duplicateStylePlan([outline, locked], ghost.id, "Button", mint).ok
    ).toBe(true);
  });

  it("is refused for a style no longer on the site", () => {
    expect(renameBlockStylePlan([outline], "ghost", "Soft", "Button")).toEqual({
      ok: false,
      reason: "This block style is no longer on the site.",
    });
  });
});

describe("the ★ default", () => {
  it("moves to the style chosen, and only one style of the type carries it", () => {
    const ghost: NamedClass = {
      ...outline,
      id: "ghost",
      slug: "button-ghost",
      starred: true,
    };
    const next = withDefaultBlockStyle(
      [primary, outline, ghost],
      "core/button",
      outline.id
    );
    expect(
      next.filter(entry => entry.starred === true).map(entry => entry.id)
    ).toEqual([outline.id]);
    expect(starOf(next, "core/button")).toBe(outline.id);
  });

  it("goes back to the block's own style, which carries no mark", () => {
    const starred = withDefaultBlockStyle(library, "core/button", outline.id);
    const back = withDefaultBlockStyle(starred, "core/button", null);
    expect(back).toEqual(library);
    expect(starOf(back, "core/button")).toBeUndefined();
  });

  it("leaves another block type's ★ where it is", () => {
    const hero: NamedClass = {
      id: "look:core/section:hero",
      slug: "section-hero",
      orderIndex: 3,
      blockType: "core/section",
      starred: true,
      styles: {},
    };
    const next = withDefaultBlockStyle(
      [...library, hero],
      "core/button",
      outline.id
    );
    expect(starOf(next, "core/section")).toBe(hero.id);
  });
});

describe("a hidden block style", () => {
  it("is marked, and shown again with the mark taken off", () => {
    const hidden = withHiddenBlockStyle(library, outline.id, true);
    expect(hidden.find(entry => entry.id === outline.id)?.hidden).toBe(true);
    expect(withHiddenBlockStyle(hidden, outline.id, false)).toEqual(library);
  });

  it("never marks a shared style", () => {
    expect(withHiddenBlockStyle(library, card.id, true)).toEqual(library);
  });
});
