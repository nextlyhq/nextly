// @vitest-environment jsdom

/**
 * A Box added from the Add panel's click inside a Box laid out as a Row
 * starts as Fill there, as one dragged from the panel does
 * (`canvas/insert-drag.test.tsx`): every way of adding agrees.
 *
 * @module insert-row-box.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import { EMPTY_SELECTION } from "../../canvas/selection";
import type { EditorState } from "../../editor-state";
import { readChildWidth, type LayoutValues } from "../../styles/plain-layout";
import { InsertPanel } from "./insert-panel";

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

const base = {
  version: 1,
  description: "A block.",
  example: { props: {} },
  render: () => null,
};

/** A block already in the row, selected, so the new Box lands after it. */
const HEADING = {
  id: "first",
  type: "core/heading",
  version: 1,
  props: {},
} as BlockNode;

/** A page holding one Box, laid out as `styles` say, holding `children`. */
function pageWith(
  styles: BlockNode["styles"],
  children: BlockNode[] = []
): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "outer",
        type: "core/box",
        version: 1,
        props: {},
        ...(styles === undefined ? {} : { styles }),
        slots: { children },
      },
    ],
  } as BlockDocument;
}

function editorOn(
  document: BlockDocument,
  selectedId: string
): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return {
    document,
    limits: DEFAULT_LIMITS,
    selectedId,
    selection: { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => document),
    applyAll: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

/** The node the panel's click inserted, and where. */
function clickBox(document: BlockDocument, selectedId: string) {
  registerBlocks(
    [
      {
        ...base,
        name: "core/box",
        editor: { label: "Box", category: "layout" },
        slots: { children: {} },
      },
      {
        ...base,
        name: "core/heading",
        editor: { label: "Heading", category: "content" },
      },
    ] as never,
    { source: "core" }
  );
  const editor = editorOn(document, selectedId);
  render(<InsertPanel editor={editor} />);
  fireEvent.click(screen.getByRole("option", { name: "Box" }));
  const op = editor.apply.mock.calls[0]?.[0] as
    | { kind: "insert"; node: BlockNode; at: { parentId?: string } }
    | undefined;
  if (op === undefined) throw new Error("the click inserted nothing");
  return op;
}

/** A node's own base values as text, as the Style panel reads them. */
function asText(node: BlockNode | undefined): LayoutValues {
  const values: Record<string, string> = {};
  for (const [property, value] of Object.entries(node?.styles?.base?.base ?? {})) {
    values[property] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return values as LayoutValues;
}

/** How the panel reads a node's width under a row. */
function widthUnderRow(node: BlockNode) {
  const values = asText(node);
  return readChildWidth(
    { order: ["base"], own: () => values, inForce: () => values },
    "base",
    "row"
  );
}

describe("a Box added inside a row, by a click", () => {
  it("starts as Fill there", () => {
    const op = clickBox(
      pageWith({ base: { base: { display: "flex" } } }, [
        HEADING,
      ]),
      "first"
    );
    // CONTROL: it landed inside the row, after the block already there.
    expect(op.at.parentId).toBe("outer");
    expect(widthUnderRow(op.node)).toEqual({ choice: "fill" });
  });

  it("starts as it was made inside a Stack", () => {
    const op = clickBox(
      pageWith(undefined, [
        HEADING,
      ]),
      "first"
    );
    expect(op.at.parentId).toBe("outer");
    expect(op.node.styles).toBeUndefined();
  });
});
