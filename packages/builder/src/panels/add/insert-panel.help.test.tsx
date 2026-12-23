// @vitest-environment jsdom

/**
 * The Add panel's help: its explanation behind the ⓘ beside its title, and
 * the Sections tab, with no saved section yet, teaching how one is made with a
 * button that does the first step.
 *
 * @module insert-panel.help.test
 */
import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EMPTY_SELECTION } from "../../canvas/selection";
import type {
  ToolbarAction,
  ToolbarActionId,
} from "../../canvas/toolbar-actions";
import type { SharedBlockVerbs } from "../../shell/keyboard-actions-options";
import type { EditorState } from "../../store/editor-state";

import { InsertPanel } from "./insert-panel";

beforeAll(() => {
  // The command list sizes itself with a ResizeObserver and scrolls its
  // active row into view; jsdom has neither.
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

function registerText(): void {
  registerBlocks(
    [{ ...base, name: "acme/text", editor: { label: "Text" } }] as never,
    { source: "acme" }
  );
}

function editor(): EditorState {
  return {
    document: { formatVersion: 1, kind: "page", nodes: [] } as BlockDocument,
    limits: DEFAULT_LIMITS,
    selectedId: null,
    selection: EMPTY_SELECTION,
    select: vi.fn(),
    apply: vi.fn(),
    applyAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState;
}

/** The shared verbs, offering Save as section enabled or not. */
function verbs(
  enabled: boolean,
  run: (id: ToolbarActionId) => void
): SharedBlockVerbs {
  const actions: ToolbarAction[] = [
    { id: "save-as-pattern", label: "Save as section…", enabled },
  ];
  return { actions, withLocks: () => actions, run };
}

function openSections(): void {
  // By the name it starts with: the Sections tab is named with its count.
  fireEvent.mouseDown(screen.getByRole("tab", { name: /^Sections/ }), {
    button: 0,
  });
}

describe("the Add panel's help", () => {
  it("keeps its explanation behind the ⓘ beside its title, opened by a click", async () => {
    registerText();
    render(<InsertPanel editor={editor()} patterns={[]} />);

    expect(screen.queryByText(/Click a block to add it/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Add" }));
    expect(await screen.findByText(/Click a block to add it/)).toBeTruthy();
  });

  it("teaches the empty Sections tab how a section is made, and saves the selection as one while it may be", () => {
    registerText();
    const run = vi.fn();
    const openLayers = vi.fn();
    render(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        mayCreatePattern
        firstStep={{ verbs: verbs(true, run), openLayers }}
      />
    );
    openSections();

    expect(screen.getByText("No sections yet.")).toBeTruthy();
    expect(
      screen.getByText("Select blocks, then ⋯ › Save as section.")
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save as section…" }));
    expect(run).toHaveBeenCalledWith("save-as-pattern");
    expect(openLayers).not.toHaveBeenCalled();
  });

  it("opens Layers from the empty Sections tab while nothing that may be saved is selected", () => {
    registerText();
    const run = vi.fn();
    const openLayers = vi.fn();
    render(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        mayCreatePattern
        firstStep={{ verbs: verbs(false, run), openLayers }}
      />
    );
    openSections();

    fireEvent.click(screen.getByRole("button", { name: "Open Layers" }));
    expect(openLayers).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("says only that a search matched nothing, not how to make a section", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        mayCreatePattern
        firstStep={{ openLayers: vi.fn() }}
      />
    );
    openSections();
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "pricing" },
    });

    // Plain words, which the list says from its status line, outside the
    // listbox, where a screen reader hears them.
    expect(
      document.querySelector('[data-slot="command-empty-status"]')?.textContent
    ).toBe('No sections match "pricing".');
    expect(screen.queryByText("No sections yet.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Layers" })).toBeNull();
  });

  it("does not teach an author who may not save sections how to", () => {
    registerText();
    render(
      <InsertPanel
        editor={editor()}
        patterns={[]}
        firstStep={{ verbs: verbs(false, vi.fn()), openLayers: vi.fn() }}
      />
    );
    openSections();

    expect(screen.getByText("No sections yet.")).toBeTruthy();
    expect(screen.queryByText(/Save as section/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Layers" })).toBeNull();
  });
});
