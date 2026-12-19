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

import { scrollingOn, withScrollingMarked } from "./scrolling-blocks";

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

/** A shared style at this place in the site's order. */
const pane = (
  id: string,
  orderIndex: number,
  styles: NodeStyles
): NamedClass => ({ id, slug: id, orderIndex, styles });

describe("whether a block scrolls by its own styles", () => {
  const scrolls = scrollingOn(undefined);

  it.each(["auto", "scroll", "hidden auto", " Auto "])("%s does", value => {
    expect(scrolls(node("a", { styles: at("base", value) }))).toBe(true);
  });

  it.each(["visible", "hidden", "clip", "hidden clip"])("%s doesn't", value => {
    expect(scrolls(node("a", { styles: at("base", value) }))).toBe(false);
  });

  it("is asked of every device, and answered no without any", () => {
    expect(scrolls(node("a", { styles: at("mobile", "auto") }))).toBe(true);
    expect(scrolls(node("a"))).toBe(false);
  });
});

describe("whether a block scrolls by the shared styles it wears", () => {
  const scrolls = scrollingOn([
    pane("pane", 0, at("base", "auto")),
    pane("cut", 1, at("base", "hidden")),
    pane("plain", 2, {}),
  ]);

  it("does where one scrolls, and not where it wears none that does", () => {
    expect(scrolls(node("a", { classes: ["pane"] }))).toBe(true);
    expect(scrolls(node("a", { classes: ["plain"] }))).toBe(false);
  });

  it("doesn't where its own value, or a later shared style's, replaces that", () => {
    const worn = { classes: ["pane"] };
    expect(scrolls(node("a", { ...worn, styles: at("base", "hidden") }))).toBe(
      false
    );
    // The site's order decides, whichever way the block lists them.
    expect(scrolls(node("a", { classes: ["cut", "pane"] }))).toBe(false);
  });

  it("does where its own value is for a phone alone", () => {
    const own = node("a", { classes: ["pane"], styles: at("mobile", "clip") });
    expect(scrolls(own)).toBe(true);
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
