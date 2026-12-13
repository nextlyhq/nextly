// @vitest-environment jsdom

/**
 * The Add panel's hover card says where its tile would land, always, and
 * gets out of the way once the tile is chosen.
 *
 * The place on the card is the place a click takes: the same answer the
 * Inside / After switch, the canvas line and the add read, at the half the
 * switch shows and the other one while Alt is held. A tile that can't go
 * here says why instead, in the warning amber. A click or Enter hides the
 * card until the pointer reaches another tile, so it never sits over the
 * block just added.
 *
 * @module insert-panel-card.test
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";

import { EMPTY_SELECTION } from "../../canvas/selection";
import {
  InsertionPreviewProvider,
  useInsertionPreview,
  type InsertionPreview,
} from "../../canvas/insertion-preview";
import type { EditorState } from "../../store/editor-state";
import { chromeStylesheetSource } from "../../styles/chrome-stylesheet";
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

/** Section, Box, Heading, Text, Image, and a Column that belongs in Columns. */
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
        name: "core/column",
        parent: ["core/columns"],
        editor: { label: "Column", category: "layout" },
        slots: { children: {} },
      },
      {
        ...base,
        name: "core/heading",
        editor: { label: "Heading", category: "content" },
      },
      {
        ...base,
        name: "core/text",
        editor: { label: "Text", category: "content" },
      },
      {
        ...base,
        name: "core/image",
        editor: { label: "Image", category: "media" },
      },
    ] as never,
    { source: "core" }
  );
}

/**
 * Hero, a Section an author named, holding a Heading and a Box named
 * "Buttons box" that holds a Heading of its own.
 */
const heroPage = {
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
        children: [
          { id: "h", type: "core/heading", version: 1, props: {} },
          {
            id: "buttons",
            type: "core/box",
            version: 1,
            props: {},
            name: "Buttons box",
            slots: {
              children: [
                { id: "bh", type: "core/heading", version: 1, props: {} },
              ],
            },
          },
        ],
      },
    },
  ],
} as BlockDocument;

function editorOn(
  selectedId: string
): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return {
    document: heroPage,
    limits: DEFAULT_LIMITS,
    selectedId,
    selection: { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => heroPage),
    applyAll: vi.fn(() => heroPage),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

function tile(name: string): HTMLElement {
  return screen.getByRole("option", { name });
}

function card(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".nx-insert-popover");
}

function cardName(): string | null {
  return card()?.querySelector(".nx-insert-popover__name")?.textContent ?? null;
}

/** The card's place line, or null where it has none. */
function cardPlace(): HTMLElement | null {
  return (
    card()?.querySelector<HTMLElement>(".nx-insert-popover__place") ?? null
  );
}

function cardHint(): HTMLElement | null {
  return card()?.querySelector<HTMLElement>(".nx-insert-popover__hint") ?? null;
}

/** The words a place line draws bold: the blocks it names. */
function bold(element: HTMLElement | null): string[] {
  return [...(element?.querySelectorAll("b") ?? [])].map(
    named => named.textContent ?? ""
  );
}

function search(): HTMLElement {
  return screen.getByRole("combobox", { name: "Insert a block" });
}

/** Where the n-th insert went. */
function insertedAt(
  editor: { apply: ReturnType<typeof vi.fn> },
  n: number
): unknown {
  return editor.apply.mock.calls[n]?.[0].at;
}

describe("the hover card says where its tile lands", () => {
  it("says 'Goes after Heading, inside Hero' for a Text with that Heading selected", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    fireEvent.pointerMove(tile("Text"));
    expect(cardName()).toBe("Text");
    // Said even where it is the place the panel's line names: the card
    // always says where.
    expect(cardPlace()?.textContent).toBe("Goes after Heading, inside Hero");
    expect(bold(cardPlace())).toEqual(["after Heading", "inside Hero"]);
    expect(cardHint()?.textContent).toBe("Click to add · drag to place");
  });

  it("follows the switch: its default, then the half it was flipped to", () => {
    register();
    render(<InsertPanel editor={editorOn("buttons")} />);
    fireEvent.pointerMove(tile("Image"));
    expect(cardPlace()?.textContent).toBe(
      "Goes inside Buttons box, at the end"
    );
    fireEvent.click(screen.getByRole("button", { name: "After it" }));
    fireEvent.pointerMove(tile("Image"));
    expect(cardName()).toBe("Image");
    expect(cardPlace()?.textContent).toBe(
      "Goes after Buttons box, inside Hero"
    );
  });

  it("names the place the canvas line draws and the click takes, Alt held too", () => {
    register();
    let preview: InsertionPreview | null = null;
    function Probe(): null {
      preview = useInsertionPreview();
      return null;
    }
    const editor = editorOn("buttons");
    render(
      <InsertionPreviewProvider>
        <InsertPanel editor={editor} />
        <Probe />
      </InsertionPreviewProvider>
    );
    const seen = (): InsertionPreview | null => preview;
    fireEvent.pointerMove(tile("Image"));
    expect(seen()?.words).toBe(
      `Image goes ${cardPlace()?.textContent?.replace(/^Goes /, "")}`
    );

    act(() => {
      fireEvent.keyDown(window, { key: "Alt", altKey: true });
    });
    // With Alt held a click takes the other half: the card says so, as the
    // canvas line does.
    expect(cardPlace()?.textContent).toBe(
      "Goes after Buttons box, inside Hero"
    );
    expect(seen()?.words).toBe("Image goes after Buttons box, inside Hero");
    fireEvent.click(tile("Image"), { altKey: true });
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "hero",
      slot: "children",
      index: 2,
    });
  });

  it("says why a tile can't go here instead, marked for the warning amber", () => {
    register();
    render(<InsertPanel editor={editorOn("buttons")} />);
    fireEvent.pointerMove(tile("Column"));
    expect(cardName()).toBe("Column");
    expect(cardPlace()).toBeNull();
    const hint = cardHint();
    expect(hint?.getAttribute("data-refused")).toBe("true");
    expect(hint?.textContent).toMatch(/Columns/);
    // No way to add it here, so no "Click to add" either.
    expect(hint?.textContent).not.toContain("Click to add");
  });
});

describe("the hover card's warning amber", () => {
  const SHEET = chromeStylesheetSource(url =>
    readFileSync(fileURLToPath(url), "utf8")
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  /** The body of the one rule whose whole selector is `selector`. */
  function rule(selector: string): string {
    for (const match of SHEET.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const found = (match[1] ?? "").replace(/\s+/g, " ").trim();
      if (found === selector) return match[2] ?? "";
    }
    throw new Error(`no rule for ${selector}`);
  }

  it("draws a refusal in the editor's warning text colour, which holds 4.5:1", () => {
    expect(rule('.nx-insert-popover__hint[data-refused="true"]')).toMatch(
      /color:\s*var\(--nx-builder-warning-text\)/
    );
  });
});

describe("the hover card gets out of the way once a tile is chosen", () => {
  it("hides on a click and stays hidden on that tile, until the pointer reaches another", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.pointerMove(tile("Section"));
    expect(cardName()).toBe("Section");

    fireEvent.click(tile("Section"));
    expect(editor.apply).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
    // Still over the same tile: still hidden.
    fireEvent.pointerMove(tile("Section"));
    expect(card()).toBeNull();

    fireEvent.pointerMove(tile("Heading"));
    expect(cardName()).toBe("Heading");
    // Back on the chosen tile after another: it describes it again.
    fireEvent.pointerMove(tile("Section"));
    expect(cardName()).toBe("Section");
  });

  it("shows the chosen tile's card again once the pointer has left the tiles and come back to it", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    fireEvent.pointerMove(tile("Section"));
    fireEvent.click(tile("Section"));
    expect(card()).toBeNull();
    // Off the tiles, to the canvas and back: the same tile, pointed at anew.
    fireEvent.pointerLeave(tile("Section").closest("[cmdk-list]")!);
    expect(card()).toBeNull();
    fireEvent.pointerMove(tile("Section"));
    expect(cardName()).toBe("Section");
  });

  it("hides when a tile is chosen with Enter, and shows the next tile the arrows reach", () => {
    register();
    const editor = editorOn("h");
    render(<InsertPanel editor={editor} />);
    const input = search();
    input.focus();
    fireEvent.keyDown(input, { key: "Home" });
    for (let step = 0; step < 8 && cardName() !== "Heading"; step++) {
      fireEvent.keyDown(input, { key: "ArrowDown" });
    }
    expect(cardName()).toBe("Heading");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(editor.apply).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(cardName()).not.toBeNull();
    expect(cardName()).not.toBe("Heading");
  });
});
