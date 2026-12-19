/**
 * Which blocks of a page are marked as scrolling, for a linked container's
 * stylesheet to leave their presses to them.
 */
import type {
  BlockNode,
  NamedClass,
  NodeStyles,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { stylesScroll, withScrollingMarked } from "./scrolling-blocks";

const at = (device: string, overflow: string): NodeStyles => ({
  base: { [device]: { overflow } },
});
const node = (id: string, rest: Partial<BlockNode> = {}): BlockNode => ({
  id,
  type: "core/box",
  version: 1,
  props: {},
  ...rest,
});

describe("whether styles scroll", () => {
  it.each(["auto", "scroll", "hidden auto", " Auto "])("%s does", value => {
    expect(stylesScroll(at("base", value))).toBe(true);
  });

  it.each(["visible", "hidden", "clip", "hidden clip"])("%s doesn't", value => {
    expect(stylesScroll(at("base", value))).toBe(false);
  });

  it("is asked of every device, and answered no without any", () => {
    expect(stylesScroll(at("mobile", "auto"))).toBe(true);
    expect(stylesScroll(undefined)).toBe(false);
    expect(stylesScroll({})).toBe(false);
  });
});

describe("the blocks marked", () => {
  it("are those that scroll by their own styles, however deep, beside their classes", () => {
    const tree = [
      node("outer", {
        slots: {
          children: [
            node("deep", { styles: at("base", "auto") }),
            node("clips", { styles: at("base", "hidden") }),
          ],
        },
      }),
    ];
    const classes = { outer: "nx-pb-1", deep: "nx-pb-2", clips: "nx-pb-3" };
    expect(withScrollingMarked(classes, tree, undefined)).toEqual({
      outer: "nx-pb-1",
      deep: "nx-pb-2 nx-pb-scrolls",
      clips: "nx-pb-3",
    });
  });

  it("are those a shared style makes scroll too, with no class of their own", () => {
    const shared: NamedClass[] = [
      { id: "s1", slug: "pane", orderIndex: 0, styles: at("base", "scroll") },
      { id: "s2", slug: "plain", orderIndex: 1, styles: {} },
    ];
    const tree = [
      node("a", { classes: ["s2", "s1"] }),
      node("b", { classes: ["s2"] }),
    ];
    expect(withScrollingMarked({}, tree, { namedClasses: shared })).toEqual({
      a: "nx-pb-scrolls",
    });
  });

  it("are read past stored lists that are none", () => {
    const tree = [node("a", { classes: "s1" as never })];
    expect(
      withScrollingMarked({}, tree, { namedClasses: {} as never })
    ).toEqual({});
    expect(
      withScrollingMarked({}, tree, { namedClasses: [null] as never })
    ).toEqual({});
  });

  it("are none on a page where nothing scrolls, which keeps its record", () => {
    const classes = { a: "nx-pb-1" };
    expect(
      withScrollingMarked(classes, [node("a")], { namedClasses: [] })
    ).toBe(classes);
  });
});
