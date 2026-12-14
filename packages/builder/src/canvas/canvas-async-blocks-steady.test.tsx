// @vitest-environment jsdom

/**
 * A block whose output arrives after a promise (a Button, an Image, a list)
 * stays on the canvas while a setting of it changes: the canvas keeps what it
 * drew until the new output is ready, then draws that. Before, the renderer's
 * boundary around the block hid it (`display: none`) while the new output
 * was on its way, so the block left the canvas for a few frames on every
 * change.
 *
 * Blocks added, removed or moved are drawn at once: the canvas selects and
 * scrolls to a block by its element straight after the edit.
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  createStandaloneContext,
  defineBlock,
  type PageContext,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, render } from "@testing-library/react";
import * as React from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { Canvas } from "./canvas";

/** How long the slow block's output takes, as a resolved link or icon does. */
const SLOW_MS = 30;

/** A block that draws its words after a wait. */
const slow = defineBlock<{ words?: string }>({
  name: "test/slow",
  version: 1,
  description: "Draws its words after a wait.",
  example: { props: {} },
  props: { words: { type: "text" } },
  render: async ({ props, className }) => {
    await new Promise(done => setTimeout(done, SLOW_MS));
    return (
      <p className={className} data-testid={`slow-${props.words ?? ""}`}>
        {props.words}
      </p>
    );
  },
});

beforeAll(() =>
  registerBlocks([...coreBlocks, slow] as unknown as AnyBlockDefinition[], {
    source: "canvas-async-blocks-steady-test",
  })
);
afterAll(clearBlocks);
afterEach(cleanup);

const slowNode = (id: string, words: string): BlockNode => ({
  id,
  type: "test/slow",
  version: 1,
  props: { words },
});

const page = (...nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

/** The canvas over `document`, with one context for the editor's life. */
function canvas(
  document: BlockDocument,
  context: PageContext
): React.JSX.Element {
  return (
    <Canvas
      document={document}
      siteStyles={{ css: "", classes: {} } as never}
      selectedId={null}
      render={{ context }}
    />
  );
}

/** The block's element on the canvas, by its node id. */
function drawn(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-nx-node="${id}"]`);
}

/** Whether `element` is drawn: present, and not hidden by a boundary. */
function shown(element: HTMLElement | null): boolean {
  return element !== null && element.style.display !== "none";
}

/**
 * Wait past the slow block's output, letting React draw what arrives: React
 * holds content back for up to 300ms after a boundary showed its fallback.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise(done => setTimeout(done, 400));
  });
}

describe("an async block on the canvas", () => {
  it("stays drawn, with what it showed, while a setting of it changes", async () => {
    const context = createStandaloneContext();
    const { container, rerender } = await act(async () =>
      render(canvas(page(slowNode("a", "Before")), context))
    );
    await settle();
    expect(drawn(container, "a")?.textContent).toBe("Before");

    await act(async () => {
      rerender(canvas(page(slowNode("a", "After")), context));
    });
    // The new output is still on its way: what was drawn stays drawn.
    expect(shown(drawn(container, "a"))).toBe(true);
    expect(drawn(container, "a")?.textContent).toBe("Before");

    await settle();
    expect(shown(drawn(container, "a"))).toBe(true);
    expect(drawn(container, "a")?.textContent).toBe("After");
  });

  it("draws a block added at once, without waiting for a block still on its way", async () => {
    const context = createStandaloneContext();
    const { container, rerender } = await act(async () =>
      render(canvas(page(slowNode("a", "First")), context))
    );
    await settle();

    // One edit that adds a heading and changes the slow block: the page's
    // blocks changed, so the new page is drawn now, the heading with it,
    // rather than held back until the slow block's output arrives.
    await act(async () => {
      rerender(
        canvas(
          page(slowNode("a", "Changed"), {
            id: "h",
            type: "core/heading",
            version: 1,
            props: { text: "Added", level: "h2" },
          }),
          context
        )
      );
    });
    expect(drawn(container, "h")?.textContent).toBe("Added");
    await settle();
    expect(drawn(container, "a")?.textContent).toBe("Changed");
  });
});
