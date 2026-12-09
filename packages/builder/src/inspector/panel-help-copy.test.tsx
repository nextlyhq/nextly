// @vitest-environment jsdom

/**
 * The block panel says what is set and keeps help out of the way: every
 * core block's three tabs, every section open, draw no filler line.
 *
 * @module panel-help-copy.test
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../store/editor-state";

import { InspectorPanel } from "./inspector-panel";

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A new block of `type`, alone on a page, as an author adds it. */
function pageWith(type: string): BlockDocument {
  const block = coreBlocks.find(each => each.name === type);
  if (block === undefined) throw new Error(`${type} is not a core block`);
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "a", type, version: block.version, props: {} } as BlockNode],
  } as BlockDocument;
}

function editorFor(document: BlockDocument): EditorState {
  return {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
}

/** Each tab shown in turn, every section in it opened, and its text read. */
function textOfEveryTab(): string {
  let text = "";
  const tabs = screen.queryAllByRole("tab").map(tab => tab.textContent ?? "");
  for (const name of tabs.length === 0 ? [""] : tabs) {
    if (name !== "") fireEvent.mouseDown(screen.getByRole("tab", { name }));
    const headers = document.querySelectorAll<HTMLElement>(
      '[data-section] [data-slot="accordion-trigger"]'
    );
    for (const header of headers) {
      if (header.getAttribute("aria-expanded") !== "true") {
        fireEvent.click(header);
      }
    }
    text += ` ${document.body.textContent ?? ""}`;
  }
  return text;
}

/**
 * What the panel no longer says standing: the filler, every choice's
 * explanation (shown only right after the choice), and the hints that live
 * in their fields' tooltips.
 */
const QUIET = [
  "Nothing set here yet",
  "Takes the space it's given.",
  "As wide as its content.",
  "A width you set.",
  "Takes the height it's given.",
  "As tall as its content.",
  "A height you set.",
  "Content runs edge to edge.",
  "Blocks one under another.",
  "Blocks side by side.",
  "Blocks in columns and rows.",
  "Hides only on the devices you pick",
  "Lets a link jump here",
  "Separate names with spaces.",
  "Green values come from your spacing variables.",
];

describe("the block panel's help", () => {
  it.each(coreBlocks.map(block => block.name))(
    "draws no filler line and no standing help on a new %s, in any tab",
    type => {
      render(<InspectorPanel editor={editorFor(pageWith(type))} />);
      const text = textOfEveryTab();
      expect(QUIET.filter(words => text.includes(words))).toEqual([]);
    }
  );
});
