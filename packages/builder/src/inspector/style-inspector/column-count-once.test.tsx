// @vitest-environment jsdom

/**
 * A Columns row and a Gallery set their column count in Content only: their
 * Style › Layout draws no second "Columns". A guard, drawn in the real Style
 * panel with the core blocks, beside a Box set to Grid, whose Layout does
 * draw Arrange's Columns, so the query below is one that finds it.
 *
 * @module column-count-once.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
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

import type { EditorState } from "../../store/editor-state";

import { StyleInspectorPanel } from "./style-inspector-panel";

beforeAll(() => {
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

/** The Style panel of one newly added block of a type. */
function mount(type: string, styles?: NodeStyles): void {
  const block = coreBlocks.find(each => each.name === type);
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type,
        version: block?.version ?? 1,
        props: {},
        ...(styles === undefined ? {} : { styles }),
      } as BlockNode,
    ],
  } as BlockDocument;
  const editor = {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    apply: vi.fn(() => document),
    select: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  render(<StyleInspectorPanel editor={editor} />);
}

/** The Layout section's controls, opened, by their visible names. */
function layoutNames(): string[] {
  const heading = screen
    .getAllByRole("button", { name: /^Layout/ })
    .find(button => button.hasAttribute("aria-expanded"));
  if (heading === undefined) throw new Error("no Layout section");
  if (heading.getAttribute("aria-expanded") !== "true")
    fireEvent.click(heading);
  const section = heading.closest("[data-section]");
  return Array.from(
    section?.querySelectorAll(
      ".nx-inspector__field-name, .nx-style-inspector__field-label-text"
    ) ?? []
  ).map(name => name.textContent ?? "");
}

describe("the column count, set in one place", () => {
  it("finds Arrange's Columns where a Box is set to Grid", () => {
    mount("core/box", {
      base: { [BASE_BREAKPOINT]: { display: "grid" } },
    } as NodeStyles);
    expect(layoutNames()).toContain("Columns");
  });

  it("draws no second Columns in a Columns row's Layout", () => {
    mount("core/columns");
    expect(layoutNames()).not.toContain("Columns");
  });

  it("draws no second Columns in a Gallery's Layout", () => {
    mount("core/gallery");
    expect(layoutNames()).not.toContain("Columns");
  });
});
