/**
 * An empty container has a width to aim at in the editor, and only there.
 *
 * In a Row, an empty Box's width is its content's, which is nothing: its
 * dashed outline and "+ Add a block" are squeezed to a sliver. The frame's
 * sheet gives every empty container a least width, never wider than what
 * holds it; the published page is drawn without that sheet, so it adds no
 * width there.
 *
 * @module empty-container-width.test
 */
import {
  createBlockResolver,
  createStandaloneContext,
  PageRenderer,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { compilePageCss, type BlockDocument } from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CANVAS_FRAME_SHEET } from "./canvas-frame-sheet";
import {
  EMPTY_CONTAINER_MIN_WIDTH,
  EMPTY_CONTAINER_SELECTOR,
} from "./empty-slot";

/** The declarations of the sheet's rule under exactly this selector. */
function ruleFor(selector: string): string | undefined {
  const start = CANVAS_FRAME_SHEET.indexOf(`${selector} {`);
  if (start === -1) return undefined;
  const open = CANVAS_FRAME_SHEET.indexOf("{", start);
  return CANVAS_FRAME_SHEET.slice(
    open + 1,
    CANVAS_FRAME_SHEET.indexOf("}", open)
  );
}

/**
 * The canvas's weight past the page's rules: an id no element has, inside
 * `:not()`, so it matches every element and counts as an id.
 */
const OUTWEIGHS_PAGE = ":not(#nx-canvas-no-such-element)";

/** A Row Box holding two empty Boxes, as an author leaves it. */
const ROW_OF_EMPTY_BOXES: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "row",
      type: "core/box",
      version: 1,
      props: {},
      styles: { base: { base: { display: "flex" } } },
      slots: {
        children: [
          {
            id: "left",
            type: "core/box",
            version: 1,
            props: {},
            slots: { children: [] },
          },
          {
            id: "right",
            type: "core/box",
            version: 1,
            props: {},
            slots: { children: [] },
          },
        ],
      },
    },
  ],
} as BlockDocument;

describe("an empty container's width", () => {
  it("is at least room for its outline and + in the editor, never wider than its parent", () => {
    const rule = ruleFor(`${EMPTY_CONTAINER_SELECTOR}${OUTWEIGHS_PAGE}`);
    expect(rule).toBeDefined();
    expect(rule).toContain(
      `min-width: min(100%, ${EMPTY_CONTAINER_MIN_WIDTH})`
    );
    // The height stays where it was, at no specificity, apart from it.
    expect(rule).not.toContain("min-height");
    expect(CANVAS_FRAME_SHEET).toContain(
      `:where(${EMPTY_CONTAINER_SELECTOR}) { min-height: 2.75rem; }`
    );
  });

  it("overrides the minimum a Box that Fills a Row stores, which is 0", () => {
    // The page's own rules are written after the frame's sheet, and a block's
    // rule can carry as many classes as the empty-container selector
    // (`.nx-pb-page.nx-pb-page.nx-pb-part-page .nx-pb-…`), so the minimum is
    // written under a selector of id weight, which no class-only rule
    // outweighs.
    const rule = ruleFor(`${EMPTY_CONTAINER_SELECTOR}${OUTWEIGHS_PAGE}`);
    expect(rule).toContain(
      `min-width: min(100%, ${EMPTY_CONTAINER_MIN_WIDTH});`
    );
  });

  it("adds nothing to the published page's HTML or CSS", async () => {
    const stream = await renderToReadableStream(
      <PageRenderer
        document={ROW_OF_EMPTY_BOXES}
        blocks={createBlockResolver(coreBlocks)}
        context={createStandaloneContext({})}
      />
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    const { css } = compilePageCss(ROW_OF_EMPTY_BOXES, {
      breakpoints: { viewport: [], container: [] },
    });
    // CONTROL: the page drew the Row and both empty Boxes, and its
    // stylesheet lays the Row out, so what is read below is what a visitor
    // loads.
    expect(html.match(/nx-bt-core--box/g)).toHaveLength(3);
    expect(css).toMatch(/display:\s*flex/);
    // And none of the editor's width reaches either.
    for (const published of [html, css]) {
      expect(published).not.toContain(EMPTY_CONTAINER_MIN_WIDTH);
      expect(published).not.toMatch(/min-width/);
    }
  });
});
