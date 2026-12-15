// @vitest-environment jsdom

/**
 * The Add panel's place line offers "End of page" while it names any other
 * place: choosing it makes the line say the end of the page, and the next
 * block added goes there. Where the line already says the end of the page,
 * it offers nothing.
 *
 * @module insert-panel.end-of-page.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";

import { EMPTY_SELECTION } from "../../canvas/selection";
import type { EditorState } from "../../store/editor-state";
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

function register(): void {
  registerBlocks(
    [
      {
        ...base,
        name: "core/section",
        editor: { label: "Section", category: "layout" },
        slots: { children: {} },
      },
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
}

/** Hero, a Section holding a Heading, then Pricing, an empty Section. */
const page = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "hero",
      type: "core/section",
      version: 1,
      props: {},
      name: "Hero",
      slots: {
        children: [{ id: "h", type: "core/heading", version: 1, props: {} }],
      },
    },
    {
      id: "pricing",
      type: "core/section",
      version: 1,
      props: {},
      name: "Pricing",
      slots: { children: [] },
    },
  ],
} as BlockDocument;

/** The end of the page above: after its two top-level Sections. */
const PAGE_END = { index: 2 };

function editorOn(
  selectedId: string | null
): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return {
    document: page,
    limits: DEFAULT_LIMITS,
    selectedId,
    selection:
      selectedId === null
        ? EMPTY_SELECTION
        : { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => page),
    applyAll: vi.fn(() => page),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

/** The place line's words. */
function line(): string | null | undefined {
  return document.querySelector<HTMLElement>(".nx-insert-panel__placement")
    ?.textContent;
}

/** The "End of page" control, or null where the line offers none. */
function endOfPage(): HTMLElement | null {
  return screen.queryByRole("button", { name: "End of page" });
}

/** The Inside / After switch, by its accessible name. */
function placeSwitch(): HTMLElement | null {
  return screen.queryByRole("group", { name: "Where the next block goes" });
}

function tile(name: string): HTMLElement {
  return screen.getByRole("option", { name });
}

function search(): HTMLElement {
  return screen.getByRole("combobox", { name: "Insert a block" });
}

function insertedAt(
  editor: { apply: ReturnType<typeof vi.fn> },
  n: number
): unknown {
  return editor.apply.mock.calls[n]?.[0].at;
}

function announcement(): string | null | undefined {
  return document
    .querySelector<HTMLElement>("[data-insert-announcement]")
    ?.textContent?.replace(/​/g, "");
}

describe("the place line's End of page", () => {
  it("is offered while the line names the selection's place", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    expect(line()).toBe("Adding after Heading, inside Hero");
    expect(endOfPage()).not.toBeNull();
  });

  it("is not offered where the line already says the end of the page", () => {
    register();
    render(<InsertPanel editor={editorOn(null)} />);
    expect(line()).toBe("Adding at the end of the page");
    expect(endOfPage()).toBeNull();
  });

  it("makes the line say the end of the page, and the next block go there", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(endOfPage()!);
    expect(line()).toBe("Adding at the end of the page");
    // Said there already, so it offers itself no longer.
    expect(endOfPage()).toBeNull();
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 0)).toEqual(PAGE_END);
    expect(announcement()).toBe("Heading added at the end of the page");
  });

  it("holds for one add, then the line names the selection's place again", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(endOfPage()!);
    fireEvent.click(tile("Heading"));
    expect(line()).toBe("Adding after Heading, inside Hero");
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 1)).toEqual({
      parentId: "hero",
      slot: "children",
      index: 1,
    });
  });

  it("keeps the selection: it changes where the block goes, not what is selected", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(endOfPage()!);
    expect(editor.select).not.toHaveBeenCalled();
  });

  it("goes back to the selection's place when the selection changes", () => {
    register();
    const { rerender } = render(<InsertPanel editor={editorOn("h")} />);
    fireEvent.click(endOfPage()!);
    expect(line()).toBe("Adding at the end of the page");
    rerender(<InsertPanel editor={editorOn("pricing")} />);
    expect(endOfPage()).not.toBeNull();
  });

  it("is offered beside the Inside / After switch, and takes its place", () => {
    register();
    const editor = editorOn("hero");
    render(<InsertPanel editor={editor} />);
    expect(placeSwitch()).not.toBeNull();
    fireEvent.click(endOfPage()!);
    expect(placeSwitch()).toBeNull();
    expect(line()).toBe("Adding at the end of the page");
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 0)).toEqual(PAGE_END);
  });

  it("overrides the gap a '+' chose", () => {
    register();
    const editor = editorOn("hero");
    render(<InsertPanel editor={editor} after="hero" />);
    expect(line()).toBe("Adding between Hero and Pricing");
    fireEvent.click(endOfPage()!);
    expect(line()).toBe("Adding at the end of the page");
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 0)).toEqual(PAGE_END);
  });

  it("moves focus to the search as it goes, so focus is not lost with it", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    const link = endOfPage()!;
    link.focus();
    fireEvent.click(link);
    expect(document.activeElement).toBe(search());
  });

  it("keeps Enter and the arrows from the palette, which would add the highlighted tile", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    const link = endOfPage()!;
    for (const key of ["Enter", " ", "ArrowDown", "ArrowUp", "Home", "End"]) {
      fireEvent.keyDown(link, { key });
    }
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("stays out of the line's live region, which says the place alone", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    const region = document.querySelector(".nx-insert-panel__placement");
    const link = endOfPage();
    expect(link).not.toBeNull();
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.contains(link)).toBe(false);
  });
});
