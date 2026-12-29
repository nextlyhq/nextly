// @vitest-environment jsdom

/**
 * The Style tab's sections for a role that can neither pick a named value
 * nor set one of its own: a block's own styles are held, the way a save of
 * them would be refused; a shared style's are not, since they are the site's
 * design, held by its own permission and locks.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import { cleanup, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EditorAllowedEditsContext } from "../../rights/editor-rights";
import type { EditorState } from "../../store/editor-state";

import { StyleInspectorPanel } from "./style-inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** Every kind but words and layout. */
const NEITHER: ReadonlySet<PageEditKind> = new Set([
  "structure",
  "customValues",
  "code",
]);

function mount(
  target?: React.ComponentProps<typeof StyleInspectorPanel>["target"]
): void {
  registerBlocks(
    [
      {
        name: "core/button",
        version: 1,
        description: "A button.",
        example: { props: {} },
        editor: { label: "Button" },
        props: {},
        supports: { spacing: true },
        render: () => null,
      },
    ] as never,
    { source: "style-sections-role-rights-test" }
  );
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "n", type: "core/button", version: 1, props: {} }],
  } as unknown as BlockDocument;
  const editor = {
    document,
    selectedId: "n",
    selection: { ids: ["n"], primary: "n" },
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
  render(
    <EditorAllowedEditsContext.Provider value={NEITHER}>
      <StyleInspectorPanel
        editor={editor}
        {...(target === undefined ? {} : { target })}
      />
    </EditorAllowedEditsContext.Provider>
  );
}

function paddingPickers(): Element[] {
  const padding = document.querySelector('[data-property="padding"]');
  return [...(padding?.querySelectorAll('[role="combobox"]') ?? [])];
}

describe("a role that can neither pick a named value nor set its own", () => {
  it("holds a block's own spacing", () => {
    mount();
    expect(paddingPickers().length).toBeGreaterThan(0);
    for (const picker of paddingPickers()) {
      expect(picker.matches(":disabled")).toBe(true);
    }
  });

  it("leaves a shared style's spacing to the design permission", () => {
    mount({
      kind: "shared",
      worn: [],
      style: { id: "cls-1", name: "Hero", styles: {} } as never,
      readOnly: undefined,
      write: async () => undefined,
    } as never);
    expect(paddingPickers().length).toBeGreaterThan(0);
    for (const picker of paddingPickers()) {
      expect(picker.matches(":disabled")).toBe(false);
    }
  });
});
