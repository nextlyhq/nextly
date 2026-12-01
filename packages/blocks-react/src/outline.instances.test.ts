/**
 * The outline's facts read by another copy of this module.
 *
 * A host's bundler can load this package more than once in one render: Next.js
 * loaded its shared chunk many times over, and the route that outlines a page
 * in parts (`drawWithRegions`) and the Menu block reading it ran in different
 * copies. Each copy has its own module state, so what one copy knows about an
 * outline must travel with the outline value, not stay in that copy. Two fresh
 * copies of the module stand in for that here: one makes the outline and its
 * part views, the other reads them.
 */
import type { BlockNode, BreakpointSet } from "@nextlyhq/blocks-engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

type OutlineModule = typeof import("./outline");

/** A fresh copy of the outline module, with module state of its own. */
async function freshCopy(): Promise<OutlineModule> {
  vi.resetModules();
  return import("./outline");
}

const SCREEN_SIZES = {
  container: [],
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
} as unknown as BreakpointSet;

const menu: BlockNode = {
  id: "menu",
  type: "core/menu",
  version: 1,
  props: {},
};

const heading = (
  id: string,
  text: string,
  extra: Partial<BlockNode> = {}
): BlockNode => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
  ...extra,
});

describe("an outline made by one copy of the module and read by another", () => {
  let maker: OutlineModule;
  let reader: OutlineModule;

  beforeEach(async () => {
    maker = await freshCopy();
    reader = await freshCopy();
  });

  it("is two copies, so the case is real", () => {
    expect(reader).not.toBe(maker);
    expect(reader.outlineAreaOf).not.toBe(maker.outlineAreaOf);
  });

  it("knows which part a view answers for, and the site's screen sizes", () => {
    const outline = maker.pageOutline([
      { area: "header", nodes: [menu], breakpoints: SCREEN_SIZES },
      { area: "content", nodes: [heading("h", "Intro")] },
    ]);
    const header = maker.outlineForPart(outline, "header");
    const footer = maker.outlineForPart(outline, "footer");

    expect(reader.outlineAreaOf(header)).toBe("header");
    expect(reader.outlineAreaOf(footer)).toBe("footer");
    expect(reader.outlineScreenSizesOf(header)).toEqual(SCREEN_SIZES.viewport);
    // A part given none reads the page's: one site, one set.
    expect(reader.outlineScreenSizesOf(footer)).toEqual(SCREEN_SIZES.viewport);
  });

  it("makes a part's view the other copy can read", () => {
    const outline = maker.pageOutline([
      { area: "header", nodes: [heading("same", "Top")] },
      { area: "content", nodes: [heading("same", "Body")] },
    ]);
    const content = reader.outlineForPart(outline, "content");
    expect(maker.outlineAreaOf(content)).toBe("content");
    expect(content.anchorsOf("same")).toEqual(["body"]);
    expect(reader.outlineForPart(outline, "header").anchorsOf("same")).toEqual([
      "top",
    ]);
  });

  it("steps an entry's anchor past an id an author gave a block", () => {
    const outline = maker.pageOutline([
      {
        area: "content",
        nodes: [
          heading("n", "Notes"),
          heading("given", "Given", { cssId: "notes--0" }),
        ],
      },
    ]);
    const ctx = { outline, itemPosition: "0" };
    expect(maker.outlineAnchors(ctx, "n")).toEqual(["notes--0--2"]);
    expect(reader.outlineAnchors(ctx, "n")).toEqual(["notes--0--2"]);
  });

  it("keys a block inside a list's entry by every id the page draws", () => {
    const outline = maker.pageOutline([
      { area: "content", nodes: [heading("n", "Notes")] },
    ]);
    const ctx = { outline, itemPosition: "0" };
    const node = heading("inner", "Inner");
    expect(maker.anchorsWithin(ctx, node)).toContain("notes");
    expect(reader.anchorsWithin(ctx, node)).toEqual(
      maker.anchorsWithin(ctx, node)
    );
  });
});

describe("the outline's own shape", () => {
  it("is still its headings and anchorsOf, with nothing added to list or copy", async () => {
    const { outlineForPart, pageOutline } = await freshCopy();
    const outline = pageOutline([
      { area: "header", nodes: [menu], breakpoints: SCREEN_SIZES },
    ]);
    for (const value of [outline, outlineForPart(outline, "header")]) {
      expect(Object.keys(value)).toEqual(["headings", "anchorsOf"]);
      expect(JSON.parse(JSON.stringify(value))).toEqual({ headings: [] });
    }
  });
});
