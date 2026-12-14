// @vitest-environment jsdom

/**
 * The Add panel's words for where a clicked block lands, and the sentence an
 * insert is announced with, against a Section that holds blocks: a Heading
 * goes inside it, at the end; a Box goes after it.
 *
 * @module insert-panel.placement.test
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  DEFAULT_LIMITS,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";

import {
  InsertionPreviewProvider,
  PREVIEW_GRACE_MS,
  useInsertionPreview,
  type InsertionPreview,
} from "../../canvas/insertion-preview";
import type { EditorState } from "../../store/editor-state";
import { InsertPanel } from "./insert-panel";
import { EMPTY_SELECTION } from "../../canvas/selection";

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

/** Hero, a Section an author named, holding one Heading. */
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
        children: [{ id: "h", type: "core/heading", version: 1, props: {} }],
      },
    },
  ],
} as BlockDocument;

function editorOn(
  selectedId: string | null
): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return {
    document: heroPage,
    limits: DEFAULT_LIMITS,
    selectedId,
    selection:
      selectedId === null
        ? EMPTY_SELECTION
        : { ids: [selectedId], primary: selectedId },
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

function describedBy(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(id => id !== "")
    .map(id => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

function line(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".nx-insert-panel__placement");
}

/** The Inside / After switch, by its accessible name. */
function placeSwitch(): HTMLElement | null {
  return screen.queryByRole("group", { name: "Where the next block goes" });
}

/** The switch's half with these words. */
function half(name: string | RegExp): HTMLElement {
  const group = placeSwitch();
  if (group === null) throw new Error("no switch");
  return within(group).getByRole("button", { name });
}

/** The words on the switch's pressed half, or null with no switch. */
function pressed(): string | null {
  return (
    placeSwitch()?.querySelector('[aria-pressed="true"]')?.textContent ?? null
  );
}

/** What the switch's live region says. */
function switchStatus(): string | null {
  return line()?.querySelector("[aria-live]")?.textContent ?? null;
}

function announcement(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-insert-announcement]");
}

/** The preview the canvas reads, as each render saw it. */
function previewProbe(): { seen: () => InsertionPreview | null } {
  let last: InsertionPreview | null = null;
  function Probe(): null {
    last = useInsertionPreview();
    return null;
  }
  render(
    <InsertionPreviewProvider>
      <InsertPanel editor={editorOn("hero")} />
      <Probe />
    </InsertionPreviewProvider>
  );
  return { seen: () => last };
}

describe("a highlighted tile's own place", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("presses the switch's half where the pointed tile goes", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    fireEvent.pointerMove(tile("Heading"));
    expect(pressed()).toBe("Inside Hero");
    fireEvent.pointerMove(tile("Section"));
    expect(pressed()).toBe("After it");
  });

  it("says in the line where the pointed tile goes, named, with a block that holds none selected", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    fireEvent.pointerMove(tile("Box"));
    expect(line()?.textContent).toBe("Box goes after Heading, inside Hero");
  });

  it("hands the pointed tile's place and words to the canvas", () => {
    register();
    const { seen } = previewProbe();
    expect(seen()).toBeNull();
    fireEvent.pointerMove(tile("Heading"));
    expect(seen()).toEqual({
      at: { parentId: "hero", slot: "children", index: 1 },
      words: "Heading goes inside Hero, at the end",
    });
    fireEvent.pointerMove(tile("Section"));
    expect(seen()).toEqual({
      at: { index: 1 },
      words: "Section goes after Hero",
    });
  });

  it("names no place of its own, and draws none, for a tile refused here", () => {
    register();
    registerBlocks(
      [
        {
          ...base,
          name: "core/column",
          parent: ["core/columns"],
          editor: { label: "Column", category: "layout" },
        },
      ] as never,
      { source: "core" }
    );
    const { seen } = previewProbe();
    fireEvent.pointerMove(tile("Column"));
    expect(tile("Column").getAttribute("data-refused")).toBe("true");
    // The switch keeps the resting half, with both halves refusing the
    // Column; the canvas draws no place for it.
    expect(pressed()).toBe("Inside Hero");
    expect(half("Inside Hero").getAttribute("aria-disabled")).toBe("true");
    expect(half("After it").getAttribute("aria-disabled")).toBe("true");
    expect(seen()).toBeNull();
  });

  it("follows the keyboard's highlight as well", () => {
    register();
    const { seen } = previewProbe();
    const search = screen.getByRole("combobox", { name: "Insert a block" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(seen()?.words).toMatch(/ goes (inside|after) Hero/);
  });

  it("keeps the place 150ms after the pointer leaves the tiles, then lets it go", () => {
    vi.useFakeTimers();
    register();
    const { seen } = previewProbe();
    fireEvent.pointerMove(tile("Heading"));
    const list = tile("Heading").closest<HTMLElement>("[cmdk-list]");
    if (list === null) throw new Error("no list");
    fireEvent.pointerLeave(list);
    act(() => {
      vi.advanceTimersByTime(PREVIEW_GRACE_MS - 1);
    });
    expect(seen()?.words).toBe("Heading goes inside Hero, at the end");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(seen()).toBeNull();
  });

  it("does not drop the place when the pointer comes back within the grace", () => {
    vi.useFakeTimers();
    register();
    const { seen } = previewProbe();
    fireEvent.pointerMove(tile("Heading"));
    const list = tile("Heading").closest<HTMLElement>("[cmdk-list]");
    if (list === null) throw new Error("no list");
    fireEvent.pointerLeave(list);
    act(() => {
      vi.advanceTimersByTime(PREVIEW_GRACE_MS - 50);
    });
    fireEvent.pointerMove(tile("Section"));
    act(() => {
      vi.advanceTimersByTime(PREVIEW_GRACE_MS);
    });
    expect(seen()?.words).toBe("Section goes after Hero");
  });
});

describe("where a clicked block lands, as the Add panel says it", () => {
  it("shows the switch at rest where a content block goes, inside a selected Section", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    expect(pressed()).toBe("Inside Hero");
    expect(switchStatus()).toBe("Adding inside Hero, at the end");
  });

  it("keeps the line words with nothing selected", () => {
    register();
    render(<InsertPanel editor={editorOn(null)} />);
    expect(placeSwitch()).toBeNull();
    expect(line()?.textContent).toBe("Adding at the end of the page");
  });

  it("names the block a nested place is inside", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    expect(line()?.textContent).toBe("Adding after Heading, inside Hero");
  });

  it("gives each tile a description that says where it goes", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    expect(describedBy(tile("Heading"))).toContain(
      "Goes inside Hero, at the end."
    );
    expect(describedBy(tile("Box"))).toContain("Goes after Hero.");
    expect(describedBy(tile("Section"))).toContain("Goes after Hero.");
  });

  it("keeps the line a polite live region only while no tile is highlighted", () => {
    register();
    render(<InsertPanel editor={editorOn("h")} />);
    expect(line()?.getAttribute("aria-live")).toBe("polite");
    const search = screen.getByRole("combobox", { name: "Insert a block" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(line()?.getAttribute("aria-live")).toBe("off");
  });

  it("keeps the switch's live region on its resting state while tiles are highlighted", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    const region = line()?.querySelector("[aria-live]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    fireEvent.pointerMove(tile("Box"));
    // The tile's own description says where it goes; said once.
    expect(pressed()).toBe("After it");
    expect(switchStatus()).toBe("Adding inside Hero, at the end");
  });

  it("adds a Heading inside the selected Section and a Box after it", () => {
    register();
    const editor = editorOn("hero");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(tile("Heading"));
    fireEvent.click(tile("Box"));
    expect(editor.apply.mock.calls[0][0].at).toEqual({
      parentId: "hero",
      slot: "children",
      index: 1,
    });
    expect(editor.apply.mock.calls[1][0].at).toEqual({ index: 1 });
  });

  it("announces what was added and where, politely", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    const region = announcement();
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toBe("");
    fireEvent.click(tile("Heading"));
    expect(region?.textContent).toBe("Heading added inside Hero, at the end");
    fireEvent.click(tile("Box"));
    expect(region?.textContent).toBe("Box added after Hero");
  });

  it("adds in the gap a '+' chose below a selected Section, and says between what", () => {
    register();
    const twoSections = {
      ...heroPage,
      nodes: [
        ...heroPage.nodes,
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
    const editor = { ...editorOn("hero"), document: twoSections };
    render(<InsertPanel editor={editor} after="hero" />);
    expect(line()?.textContent).toBe("Adding between Hero and Pricing");
    fireEvent.click(tile("Heading"));
    // In the gap, not inside the selected Section.
    expect(editor.apply.mock.calls[0][0].at).toEqual({ index: 1 });
    expect(announcement()?.textContent).toBe(
      "Heading added between Hero and Pricing"
    );
  });

  it("announces a repeated insert again", () => {
    register();
    render(<InsertPanel editor={editorOn("hero")} />);
    fireEvent.click(tile("Heading"));
    const first = announcement()?.textContent;
    fireEvent.click(tile("Heading"));
    const second = announcement()?.textContent;
    fireEvent.click(tile("Heading"));
    const third = announcement()?.textContent;
    // A live region reads a changed text only, so each repeat must differ in
    // its characters from the one before while saying the same words.
    expect(second).not.toBe(first);
    expect(third).not.toBe(second);
    for (const said of [first, second, third]) {
      expect(said?.replace(/\u200b/g, "")).toBe(
        "Heading added inside Hero, at the end"
      );
    }
  });
});

/**
 * Hero holding a Box an author named "Buttons box" (it holds a Heading), and
 * an empty Box after it.
 */
const boxesPage = {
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
          { id: "empty", type: "core/box", version: 1, props: {} },
        ],
      },
    },
  ],
} as BlockDocument;

/** The page above, with `selectedId` selected, and its inserts spied on. */
function boxesEditor(
  selectedId: string | null
): EditorState & { apply: ReturnType<typeof vi.fn> } {
  return { ...editorOn(selectedId), document: boxesPage };
}

/** The blocks above, plus an Image and a Column that belongs in Columns. */
function registerWithImage(): void {
  register();
  registerBlocks(
    [
      {
        ...base,
        name: "core/image",
        editor: { label: "Image", category: "media" },
      },
      {
        ...base,
        name: "core/column",
        parent: ["core/columns"],
        editor: { label: "Column", category: "layout" },
        slots: { children: {} },
      },
    ] as never,
    { source: "core" }
  );
}

/** Where the n-th insert went. */
function insertedAt(
  editor: { apply: ReturnType<typeof vi.fn> },
  n: number
): unknown {
  return editor.apply.mock.calls[n]?.[0].at;
}

describe("the Inside / After switch", () => {
  it("is pressed Inside for a Heading and After for a Box, with a filled Box selected", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    expect(placeSwitch()).not.toBeNull();
    expect(half("Inside Buttons box")).toBeTruthy();
    expect(half("After it")).toBeTruthy();
    fireEvent.pointerMove(tile("Heading"));
    expect(pressed()).toBe("Inside Buttons box");
    fireEvent.pointerMove(tile("Box"));
    expect(pressed()).toBe("After it");
  });

  it("is pressed Inside for a Box too, with an empty Box selected, and adds it there", () => {
    registerWithImage();
    const editor = boxesEditor("empty");
    render(<InsertPanel editor={editor} />);
    fireEvent.pointerMove(tile("Box"));
    expect(pressed()).toBe("Inside Box");
    fireEvent.click(tile("Box"));
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "empty",
      slot: "children",
      index: 0,
    });
  });

  it("stays words with a block that holds none selected", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("bh")} />);
    expect(placeSwitch()).toBeNull();
    expect(line()?.textContent).toBe(
      "Adding after Heading, inside Buttons box"
    );
  });

  it("adds the next block where it was flipped to, then goes back to its default", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    expect(pressed()).toBe("Inside Buttons box");
    fireEvent.click(half("After it"));
    expect(pressed()).toBe("After it");
    expect(switchStatus()).toBe("Adding after Buttons box, inside Hero");
    fireEvent.click(tile("Image"));
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "hero",
      slot: "children",
      index: 1,
    });
    expect(announcement()?.textContent).toBe(
      "Image added after Buttons box, inside Hero"
    );
    // One add only: the next Image goes inside again.
    expect(pressed()).toBe("Inside Buttons box");
    fireEvent.click(tile("Image"));
    expect(insertedAt(editor, 1)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("puts a Box inside a filled Box when flipped to Inside", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(half("Inside Buttons box"));
    fireEvent.pointerMove(tile("Box"));
    expect(pressed()).toBe("Inside Buttons box");
    fireEvent.click(tile("Box"));
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("puts a Section after the band with an empty Box selected in it, and inside the Box when flipped", () => {
    registerWithImage();
    const editor = boxesEditor("empty");
    render(<InsertPanel editor={editor} />);
    fireEvent.pointerMove(tile("Section"));
    expect(pressed()).toBe("After it");
    fireEvent.click(tile("Section"));
    expect(insertedAt(editor, 0)).toEqual({ index: 1 });
    fireEvent.click(half("Inside Box"));
    fireEvent.click(tile("Section"));
    expect(insertedAt(editor, 1)).toEqual({
      parentId: "empty",
      slot: "children",
      index: 0,
    });
  });

  it("goes back to its default when the selection changes", () => {
    registerWithImage();
    const { rerender } = render(
      <InsertPanel editor={boxesEditor("buttons")} />
    );
    fireEvent.click(half("After it"));
    expect(pressed()).toBe("After it");
    rerender(<InsertPanel editor={boxesEditor("hero")} />);
    expect(pressed()).toBe("Inside Hero");
  });

  it("marks a half that can't take the pointed tile disabled, with its reason, and keeps it focusable", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    fireEvent.pointerMove(tile("Column"));
    const inside = half("Inside Buttons box");
    expect(inside.getAttribute("aria-disabled")).toBe("true");
    expect(inside.hasAttribute("disabled")).toBe(false);
    expect(describedBy(inside)).toMatch(/Columns/);
    // Pressing a disabled half changes nothing.
    fireEvent.pointerMove(tile("Heading"));
    expect(half("Inside Buttons box").getAttribute("aria-disabled")).toBeNull();
  });

  it("changes nothing when a disabled half is pressed", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    fireEvent.click(half("After it"));
    fireEvent.pointerMove(tile("Column"));
    fireEvent.click(half("Inside Buttons box"));
    // Still flipped to After: the refused half was not taken.
    fireEvent.pointerMove(tile("Heading"));
    expect(pressed()).toBe("After it");
  });

  it("shows a disabled half's reason when it has focus", async () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    fireEvent.pointerMove(tile("Column"));
    const inside = half("Inside Buttons box");
    act(() => inside.focus());
    fireEvent.focus(inside);
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/Columns/);
  });

  it("keeps focus on a half while the pointed tile changes what it can take", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    const inside = half("Inside Buttons box");
    act(() => inside.focus());
    fireEvent.pointerMove(tile("Column"));
    expect(half("Inside Buttons box").getAttribute("aria-disabled")).toBe(
      "true"
    );
    expect(document.activeElement).toBe(half("Inside Buttons box"));
    fireEvent.pointerMove(tile("Heading"));
    expect(document.activeElement).toBe(half("Inside Buttons box"));
  });

  it("stays flipped after a click on a tile that the chosen half refuses", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(half("Inside Buttons box"));
    fireEvent.click(tile("Column"));
    expect(editor.apply).not.toHaveBeenCalled();
    // Nothing was added, so the flip still waits for the next add.
    fireEvent.pointerMove(tile("Box"));
    expect(pressed()).toBe("Inside Buttons box");
  });

  it("keeps the flip when the editor refuses the add", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    // The store refuses the insert (a page limit, say): nothing was added.
    editor.apply.mockReturnValueOnce(null);
    render(<InsertPanel editor={editor} />);
    fireEvent.click(half("After it"));
    fireEvent.click(tile("Image"));
    expect(editor.apply).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(tile("Heading"));
    expect(pressed()).toBe("After it");
  });

  it("leaves Inside open at rest with Columns selected, which take only a Column", () => {
    registerWithImage();
    registerBlocks(
      [
        {
          ...base,
          name: "core/columns",
          editor: { label: "Columns", category: "layout" },
          slots: { children: { allow: ["core/column"] } },
        },
      ] as never,
      { source: "core" }
    );
    const columnsPage = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "cols",
          type: "core/columns",
          version: 1,
          props: {},
          slots: {
            children: [
              { id: "c1", type: "core/column", version: 1, props: {} },
            ],
          },
        },
      ],
    } as BlockDocument;
    render(
      <InsertPanel editor={{ ...editorOn("cols"), document: columnsPage }} />
    );
    // No content block goes inside, but a Column does: Inside is not refused.
    expect(pressed()).toBe("After it");
    expect(half("Inside Columns").getAttribute("aria-disabled")).toBeNull();
    fireEvent.pointerMove(tile("Heading"));
    expect(half("Inside Columns").getAttribute("aria-disabled")).toBe("true");
  });

  it("does not take Enter on a half for the highlighted tile", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    const search = screen.getByRole("combobox", { name: "Insert a block" });
    const highlighted = () =>
      document.querySelector(".nx-insert-popover__name")?.textContent;
    fireEvent.keyDown(search, { key: "Home" });
    for (let step = 0; step < 8 && highlighted() !== "Heading"; step++) {
      fireEvent.keyDown(search, { key: "ArrowDown" });
    }
    // A tile that would be added: Enter on the search adds it (below).
    expect(highlighted()).toBe("Heading");
    fireEvent.keyDown(half("After it"), { key: "Enter" });
    expect(editor.apply).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(editor.apply).toHaveBeenCalledTimes(1);
  });

  it("names the switch as one group, and says its place politely", () => {
    registerWithImage();
    render(<InsertPanel editor={boxesEditor("buttons")} />);
    expect(placeSwitch()?.getAttribute("aria-label")).toBe(
      "Where the next block goes"
    );
    expect(half("Inside Buttons box").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(half("After it").getAttribute("aria-pressed")).toBe("false");
    const region = line()?.querySelector("[aria-live]");
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(region?.textContent).toBe("Adding inside Buttons box, at the end");
  });
});

describe("Alt (Option on a Mac) adds to the other place", () => {
  it("adds a Heading after the Box with Alt-click, where a click puts it inside", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(tile("Heading"), { altKey: true });
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "hero",
      slot: "children",
      index: 1,
    });
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 1)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("adds a Box inside the Box with Alt+Enter on its highlighted tile", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    const search = screen.getByRole("combobox", { name: "Insert a block" });
    const highlighted = () =>
      document.querySelector(".nx-insert-popover__name")?.textContent;
    fireEvent.keyDown(search, { key: "Home" });
    for (let step = 0; step < 8 && highlighted() !== "Box"; step++) {
      fireEvent.keyDown(search, { key: "ArrowDown" });
    }
    expect(highlighted()).toBe("Box");
    fireEvent.keyDown(search, { key: "Enter", altKey: true });
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("takes the other place from the flipped one", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(half("After it"));
    fireEvent.click(tile("Image"), { altKey: true });
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("forgets Alt after an Alt+Enter that added nothing", () => {
    registerWithImage();
    const editor = boxesEditor("buttons");
    render(<InsertPanel editor={editor} />);
    const search = screen.getByRole("combobox", { name: "Insert a block" });
    // A search that matches nothing: Enter has no tile to add.
    fireEvent.change(search, { target: { value: "zzzz" } });
    fireEvent.keyDown(search, { key: "Enter", altKey: true });
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(tile("Heading"));
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });

  it("adds as a plain click does with a block that holds none selected", () => {
    registerWithImage();
    const editor = boxesEditor("bh");
    render(<InsertPanel editor={editor} />);
    fireEvent.click(tile("Image"), { altKey: true });
    expect(insertedAt(editor, 0)).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });
});

describe("the canvas line follows the switch and Alt", () => {
  function probe(selectedId: string): { seen: () => InsertionPreview | null } {
    let last: InsertionPreview | null = null;
    function Probe(): null {
      last = useInsertionPreview();
      return null;
    }
    render(
      <InsertionPreviewProvider>
        <InsertPanel editor={boxesEditor(selectedId)} />
        <Probe />
      </InsertionPreviewProvider>
    );
    return { seen: () => last };
  }

  it("draws the pointed tile at the half it was flipped to", () => {
    registerWithImage();
    const { seen } = probe("buttons");
    fireEvent.pointerMove(tile("Image"));
    expect(seen()?.at).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
    fireEvent.click(half("After it"));
    fireEvent.pointerMove(tile("Image"));
    expect(seen()).toEqual({
      at: { parentId: "hero", slot: "children", index: 1 },
      words: "Image goes after Buttons box, inside Hero",
    });
  });

  it("draws the other half while Alt is held, and back when it is let go", () => {
    registerWithImage();
    const { seen } = probe("buttons");
    fireEvent.pointerMove(tile("Image"));
    act(() => {
      fireEvent.keyDown(window, { key: "Alt", altKey: true });
    });
    expect(seen()?.at).toEqual({
      parentId: "hero",
      slot: "children",
      index: 1,
    });
    act(() => {
      fireEvent.keyUp(window, { key: "Alt", altKey: false });
    });
    expect(seen()?.at).toEqual({
      parentId: "buttons",
      slot: "children",
      index: 1,
    });
  });
});
