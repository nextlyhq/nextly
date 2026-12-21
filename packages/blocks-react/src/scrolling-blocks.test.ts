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

/** Blocks with no look of their own. */
const NONE = { get: () => undefined };

/** A shared style at this place in the site's order. */
const pane = (
  id: string,
  orderIndex: number,
  styles: NodeStyles
): NamedClass => ({ id, slug: id, orderIndex, styles });

describe("whether a block scrolls by its own styles", () => {
  const scrolls = scrollingOn({ blocks: NONE });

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
  const scrolls = scrollingOn({
    blocks: NONE,
    namedClasses: [
      pane("pane", 0, at("base", "auto")),
      pane("cut", 1, at("base", "hidden")),
      pane("plain", 2, {}),
    ],
  });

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

describe("whether a block scrolls at a width the page can have", () => {
  const breakpoints = {
    viewport: [
      { id: "mobile", label: "Mobile", maxWidth: 600 },
      { id: "tablet", label: "Tablet", maxWidth: 900 },
    ],
    container: [{ id: "card", label: "Card", maxWidth: 400 }],
  };
  const by = (values: Record<string, string>): NodeStyles => ({
    base: Object.fromEntries(
      Object.entries(values).map(([size, overflow]) => [size, { overflow }])
    ),
  });
  /** A block holding `own`, wearing a shared style holding `worn`. */
  const asked = (
    own: Record<string, string>,
    worn: Record<string, string>,
    sizes: Parameters<typeof scrollingOn>[0]["breakpoints"] = breakpoints
  ): boolean =>
    scrollingOn({
      blocks: NONE,
      breakpoints: sizes,
      namedClasses: [pane("pane", 0, by(worn))],
    })(node("a", { classes: ["pane"], styles: by(own) }));

  it.each([
    ["the phone's, where the shared style scrolls there alone", "mobile"],
    ["a wider size's, which applies on the phone too", "tablet"],
    ["the base's", "base"],
  ])("doesn't where its own value replaces it: %s", (_, size) => {
    const worn = { base: "hidden", mobile: "auto" };
    expect(asked({ [size]: "hidden" }, worn)).toBe(false);
    expect(asked({}, worn)).toBe(true);
  });

  it("does where its own value leaves a width the shared style scrolls at", () => {
    // Its own is for phones; between phone and tablet the shared one shows.
    expect(asked({ mobile: "hidden" }, { tablet: "auto" })).toBe(true);
    expect(asked({ mobile: "hidden" }, { base: "auto" })).toBe(true);
    expect(asked({ card: "hidden" }, { mobile: "auto" })).toBe(true);
    expect(asked({ mobile: "hidden" }, { card: "auto" })).toBe(true);
  });

  it("doesn't by a size the site no longer has, which no rule is written for", () => {
    expect(asked({}, { gone: "auto" })).toBe(false);
    expect(asked({}, { mobile: "auto" }, null)).toBe(false);
  });

  it("reads each size over the base where the sizes aren't known", () => {
    const unknown = scrollingOn({
      blocks: NONE,
      namedClasses: [pane("pane", 0, by({ base: "hidden", mobile: "auto" }))],
    });
    const worn = { classes: ["pane"] };
    expect(unknown(node("a", worn))).toBe(true);
    expect(
      unknown(node("a", { ...worn, styles: by({ mobile: "hidden" }) }))
    ).toBe(false);
  });
});

describe("whether a block scrolls by its type's looks", () => {
  /** A type whose code draws it with these styles. */
  const drawnWith = (baseStyles: NodeStyles) => ({
    get: (type: string) => (type === "core/box" ? { baseStyles } : undefined),
  });
  /** A block style of the type: its own look edited, or its default one. */
  const look = (id: string, overflow: string, mark: Partial<NamedClass>) => ({
    ...pane(id, 0, at("base", overflow)),
    blockType: "core/box",
    ...mark,
  });

  it("does where the type's own look does, until a value above replaces it", () => {
    const blocks = drawnWith(at("base", "auto"));
    expect(scrollingOn({ blocks })(node("a"))).toBe(true);
    const own = node("a", { styles: at("base", "visible") });
    expect(scrollingOn({ blocks })(own)).toBe(false);
    // The site's edit of the type's own look is above the code's.
    const edited = [look("own", "hidden", { isDefault: true })];
    expect(scrollingOn({ blocks, namedClasses: edited })(node("a"))).toBe(
      false
    );
  });

  it("is read from the looks a host states instead of the blocks' own", () => {
    const blocks = drawnWith(at("base", "auto"));
    const stated = { "core/box": at("base", "scroll") };
    expect(scrollingOn({ blocks: NONE, blockBases: stated })(node("a"))).toBe(
      true
    );
    // A type the host leaves out is compiled with no look, its code's included.
    expect(scrollingOn({ blocks, blockBases: {} })(node("a"))).toBe(false);
    expect(
      scrollingOn({ blocks, blockBases: Object.create(stated) })(node("a"))
    ).toBe(false);
    // The site's edit is laid over the host's, as it is over the code's.
    const namedClasses = [look("own", "hidden", { isDefault: true })];
    expect(
      scrollingOn({ blocks: NONE, blockBases: stated, namedClasses })(node("a"))
    ).toBe(false);
  });

  it("does where the site's edit of the type's own look leaves a phone's value", () => {
    const blocks = drawnWith(at("mobile", "auto"));
    const namedClasses = [look("own", "hidden", { isDefault: true })];
    expect(scrollingOn({ blocks, namedClasses })(node("a"))).toBe(true);
    // Where the edit says otherwise for the phone too, it doesn't.
    const both = {
      ...look("own", "hidden", { isDefault: true }),
      styles: {
        base: { base: { overflow: "hidden" }, mobile: { overflow: "clip" } },
      },
    } as NamedClass;
    expect(scrollingOn({ blocks, namedClasses: [both] })(node("a"))).toBe(
      false
    );
  });

  it("does where the type's default block style does, for a block wearing none", () => {
    const namedClasses = [
      look("starred", "auto", { starred: true }),
      look("other", "hidden", {}),
    ];
    const scrolls = scrollingOn({ blocks: NONE, namedClasses });
    expect(scrolls(node("a"))).toBe(true);
    expect(scrolls(node("a", { classes: ["other"] }))).toBe(false);
    expect(scrolls(node("a", { type: "core/card" }))).toBe(false);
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
    expect(withScrollingMarked(classes, { nodes: tree }, {}, NONE)).toEqual({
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
    expect(
      withScrollingMarked({}, { nodes: tree }, { namedClasses: shared }, NONE)
    ).toEqual({
      a: "nx-pb-scrolls",
    });
  });

  it("are read past stored lists that are none", () => {
    const tree = [node("a", { classes: "s1" as never })];
    expect(
      withScrollingMarked(
        {},
        { nodes: tree },
        { namedClasses: {} as never },
        NONE
      )
    ).toEqual({});
    expect(
      withScrollingMarked(
        {},
        { nodes: tree },
        { namedClasses: [null] as never },
        NONE
      )
    ).toEqual({});
  });

  it("are none on a page where nothing scrolls, which keeps its record", () => {
    const classes = { a: "nx-pb-1" };
    expect(
      withScrollingMarked(
        classes,
        { nodes: [node("a")] },
        { namedClasses: [] },
        NONE
      )
    ).toBe(classes);
  });
});
