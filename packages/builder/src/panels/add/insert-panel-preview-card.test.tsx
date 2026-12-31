// @vitest-environment jsdom

/**
 * The Add panel's preview card keeps a block's sample words, while the block
 * it adds starts without them.
 *
 * A Text, Heading, List and Quote are placed empty, their placeholders drawn
 * on the canvas in place of words; a Button is placed with its label and no
 * link. Their examples stay whole, so a card that draws a block as an example
 * still shows "A paragraph of text." and "Get started". Driven through the
 * real core blocks and the real renderer the host draws a card with, so the
 * card shows what the definitions say today rather than a copy of it.
 *
 * @module insert-panel-preview-card.test
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  DEFAULT_LIMITS,
  getBlock,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { PageRenderer } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../../store/editor-state";
import { EMPTY_SELECTION } from "../../canvas/selection";
import { InsertPanel } from "./insert-panel";
import type { InsertEntry } from "./inserter-types";

// jsdom has neither: the list box observes its size and scrolls its active
// row into view.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const EMPTY_PAGE = {
  formatVersion: 1,
  kind: "page",
  nodes: [],
} as unknown as BlockDocument;

/** An editor on an empty page whose `apply` is observed. */
function editorSpy(): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return {
    document: EMPTY_PAGE,
    limits: DEFAULT_LIMITS,
    selectedId: null,
    selection: EMPTY_SELECTION,
    select: vi.fn(),
    apply: vi.fn(() => EMPTY_PAGE),
    applyAll: vi.fn(() => EMPTY_PAGE),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

/** A host's card: the block's example, drawn by the page renderer. */
function examplePreview(entry: InsertEntry): React.ReactNode {
  if (entry.kind !== "block") return null;
  const definition = getBlock(entry.blockName);
  if (definition === undefined) return null;
  const example = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "example",
        type: definition.name,
        version: definition.version,
        props: definition.example.props,
      },
    ],
  } as unknown as BlockDocument;
  return <PageRenderer document={example} />;
}

function popoverText(): string {
  return document.querySelector(".nx-insert-popover")?.textContent ?? "";
}

describe("the Add panel's preview card", () => {
  it("shows a block's sample words, which the block it adds does not hold", async () => {
    registerBlocks(coreBlocks, { source: "core" });
    const editor = editorSpy();
    render(<InsertPanel editor={editor} renderPreview={examplePreview} />);

    fireEvent.pointerMove(screen.getByRole("option", { name: "Text" }));
    // Drawn by the renderer, which may finish a block after the first paint.
    await waitFor(() =>
      expect(popoverText()).toContain("A paragraph of text.")
    );
    fireEvent.pointerMove(screen.getByRole("option", { name: "Button" }));
    await waitFor(() => expect(popoverText()).toContain("Get started"));

    // The Text the tile adds holds no words of the card's.
    fireEvent.click(screen.getByRole("option", { name: "Text" }));
    const added = editor.apply.mock.calls[0]?.[0] as {
      node: { type: string; props: Record<string, unknown> };
    };
    expect(added.node.type).toBe("core/text");
    expect(JSON.stringify(added.node.props)).not.toContain("A paragraph");
  });
});
