// @vitest-environment jsdom

/**
 * One toolbar while text is edited: the block's own bar holds the text
 * buttons the passage is offered, with the block's actions under its ⋯, and
 * no second bar is drawn. When the edit ends, the bar holds the block's
 * actions again. The keyboard reaches the text buttons with Alt+F10 and
 * Escape goes back to the words. While it holds the text buttons the bar is
 * never drawn over the words being edited, a block's first line included.
 *
 * Asserted against a real `Canvas` and the real verbs, as `block-toolbar.test`
 * does, so the bar is measured against the selected block's own element.
 *
 * @module block-toolbar-text.test
 */
import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ShortcutProvider } from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BlockKeyboardActions } from "../shell/keyboard-actions";
import type { EditorState } from "../store/editor-state";

import { BlockToolbar } from "./block-toolbar";
import { Canvas } from "./canvas";
import {
  formatBar,
  RICH_TEXT_FORMAT_ACTIONS,
  TEXT_FORMAT_ACTIONS,
  type FormatAction,
  type FormatTarget,
} from "./format-bar-state";
import { toolbarActions } from "./toolbar-actions";
import { EDITING_ATTRIBUTE } from "./use-inline-text";

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) act(() => formatBar.close(open.element));
  formatBar.setHoldsFocus(false);
  cleanup();
  clearBlocks();
});

function register(): void {
  if (hasBlock("acme/leaf")) return;
  registerBlocks(
    [
      {
        name: "acme/leaf",
        version: 1,
        description: "A leaf.",
        example: { props: {} },
        editor: { label: "Leaf" },
        render: () => React.createElement("p", null, "leaf"),
      },
    ] as never,
    { source: "block-toolbar-text-test" }
  );
}

/** Two blocks, the first selected, so it can move down and be duplicated. */
function pair(): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "acme/leaf", version: 1, props: {} } as BlockNode,
      { id: "b", type: "acme/leaf", version: 1, props: {} } as BlockNode,
    ],
  } as BlockDocument;
}

function editorSpy(doc: BlockDocument, selectedId: string) {
  return {
    document: doc,
    selectedId,
    selection: { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => doc),
    applyAll: vi.fn(() => doc),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & {
    applyAll: ReturnType<typeof vi.fn>;
  };
}

/**
 * The page a host draws: the canvas, with the block bar in its overlay,
 * inside a scroller 900px tall.
 */
function mount(editor: EditorState) {
  register();
  return render(
    <div data-scroller="" style={{ overflowY: "auto" }}>
      <ShortcutProvider>
        <BlockKeyboardActions onSaveAsPattern={() => undefined} editor={editor}>
          <Canvas
            document={editor.document}
            siteStyles={{ css: "", classes: {} } as never}
            selectedId={editor.selectedId}
            onSelect={editor.select}
            overlay={<BlockToolbar editor={editor} />}
          />
        </BlockKeyboardActions>
      </ShortcutProvider>
    </div>
  );
}

/**
 * The boxes of a page whose first block, `a`, is at the very top of a 900px
 * screen and 60px tall: the block bar has no room above it and is drawn
 * inside it, over its first line, while no text is edited.
 */
function topBlockBoxes() {
  return vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const box = (y: number, width: number, height: number) =>
        new DOMRect(0, y, width, height);
      if (this.matches("[data-scroller]")) return box(0, 1000, 900);
      if (this.matches(".nx-canvas")) return box(0, 1000, 3000);
      if (this.matches('[data-nx-node="a"]')) return box(0, 1000, 60);
      if (this.matches('[data-nx-node="b"]')) return box(60, 1000, 60);
      if (this.matches(".nx-block-toolbar")) return box(0, 200, 40);
      return box(0, 0, 0);
    });
}

/**
 * Open block `a`'s words for editing, as the shared editor serves them: the
 * element marked as being edited, the passage served to the bar with
 * `actions`, and a finish that closes it, as a written edit does.
 */
function editWords(actions: readonly FormatAction[] = TEXT_FORMAT_ACTIONS) {
  const element = document.querySelector('[data-nx-node="a"]');
  if (!(element instanceof HTMLElement)) throw new Error("no block a");
  element.setAttribute(EDITING_ATTRIBUTE, "text");
  const session = {
    format: vi.fn(),
    link: vi.fn(),
    focus: vi.fn(),
    selection: vi.fn(() => undefined),
    ...(actions === RICH_TEXT_FORMAT_ACTIONS ? { block: vi.fn() } : {}),
  };
  const finish = vi.fn(() => {
    element.removeAttribute(EDITING_ATTRIBUTE);
    formatBar.close(element);
  });
  const target: FormatTarget = { element, session, actions, finish };
  act(() => {
    formatBar.open(target);
    formatBar.selected({
      collapsed: false,
      bold: false,
      italic: false,
      link: null,
    });
  });
  return { element, session, finish };
}

/** The names of a bar's buttons, in order. */
function namesIn(bar: HTMLElement): string[] {
  return [...bar.querySelectorAll("button")].map(
    button => button.getAttribute("aria-label") ?? button.textContent ?? ""
  );
}

/** The block bar's own buttons and its ⋯, for block `a` of the pair. */
function blockBarNames(editor: EditorState): string[] {
  const offered = toolbarActions(
    editor.document,
    editor.selectedId,
    editor.selection.ids
  );
  return [
    ...offered.filter(each => each.inMenu !== true).map(each => each.label),
    "More actions",
  ];
}

describe("the block bar while text is edited", () => {
  it("holds a Text's B, I and Link with its ⋯, and no second toolbar is drawn", () => {
    mount(editorSpy(pair(), "a"));
    editWords();

    const bars = screen.getAllByRole("toolbar");
    expect(bars).toHaveLength(1);
    const bar = screen.getByRole("toolbar", { name: "Text formatting" });
    expect(bar.classList.contains("nx-block-toolbar")).toBe(true);
    expect(namesIn(bar)).toEqual(["Bold", "Italic", "Link", "Block actions"]);
  });

  it("holds a Rich text's B, I, Link, H2, H3, bullets, numbers and quote with its ⋯", () => {
    mount(editorSpy(pair(), "a"));
    editWords(RICH_TEXT_FORMAT_ACTIONS);

    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
    expect(
      namesIn(screen.getByRole("toolbar", { name: "Text formatting" }))
    ).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Heading 2",
      "Heading 3",
      "Bullets",
      "Numbers",
      "Quote",
      "Block actions",
    ]);
  });

  it("presses the editor's own verbs from its text buttons, keeping the caret in the words", () => {
    mount(editorSpy(pair(), "a"));
    const { session } = editWords();
    const bold = screen.getByRole("button", { name: "Bold" });
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    bold.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(bold);
    expect(session.format).toHaveBeenCalledWith("bold");
  });

  it("keeps every one of the block's actions under its ⋯", () => {
    const editor = editorSpy(pair(), "a");
    mount(editor);
    editWords();

    fireEvent.keyDown(screen.getByRole("button", { name: "Block actions" }), {
      key: "Enter",
    });
    const items = [
      ...screen.getByRole("menu").querySelectorAll("[role='menuitem']"),
    ].map(item => item.querySelector("span span")?.textContent ?? "");
    const offered = toolbarActions(
      editor.document,
      editor.selectedId,
      editor.selection.ids
    ).map(each => each.label);
    // The control: move, duplicate and delete are among them.
    expect(offered).toEqual(
      expect.arrayContaining(["Move up", "Move down", "Duplicate", "Delete"])
    );
    expect(items).toEqual(offered);
  });

  it("keeps the words open while its ⋯ is opened by pointer", () => {
    mount(editorSpy(pair(), "a"));
    const { element, finish } = editWords();
    // The words hold the caret, and their blur asks whether the toolbar
    // holds the focus for them, as the shared editor's does: read at the
    // moment the words lose it, before the menu has taken it.
    element.tabIndex = 0;
    act(() => element.focus());
    const heldAtBlur: boolean[] = [];
    element.addEventListener("blur", () =>
      heldAtBlur.push(formatBar.holdsFocus())
    );
    const more = screen.getByRole("button", { name: "Block actions" });
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    // The press opens the menu, as a pointer does, and the menu takes the
    // focus from the words.
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(element.contains(document.activeElement)).toBe(false);
    expect(heldAtBlur).toEqual([true]);
    expect(finish).not.toHaveBeenCalled();
  });

  it("finishes the edit first, then runs the action chosen under its ⋯", async () => {
    const editor = editorSpy(pair(), "a");
    mount(editor);
    const { finish } = editWords();

    fireEvent.keyDown(screen.getByRole("button", { name: "Block actions" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Duplicate/ }));

    expect(finish).toHaveBeenCalledTimes(1);
    // The verb runs once the words are written, on the page they left.
    await waitFor(() => expect(editor.applyAll).toHaveBeenCalled());
    expect(finish.mock.invocationCallOrder[0]).toBeLessThan(
      editor.applyAll.mock.invocationCallOrder[0] ?? 0
    );
  });

  it("runs nothing under its ⋯ when the words could not be written", async () => {
    const editor = editorSpy(pair(), "a");
    mount(editor);
    const { finish } = editWords();
    // Refused: the edit stays open, holding the words.
    finish.mockImplementation(() => undefined);

    fireEvent.keyDown(screen.getByRole("button", { name: "Block actions" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: /^Duplicate/ }));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(finish).toHaveBeenCalledTimes(1);
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("holds the block's actions again once the edit ends", () => {
    const editor = editorSpy(pair(), "a");
    mount(editor);
    const block = screen.getByRole("toolbar", { name: "Block actions" });
    const before = namesIn(block);
    expect(before).toEqual(blockBarNames(editor));

    const { element } = editWords();
    expect(screen.queryByRole("toolbar", { name: "Block actions" })).toBeNull();

    act(() => formatBar.close(element));
    const after = screen.getByRole("toolbar", { name: "Block actions" });
    expect(namesIn(after)).toEqual(before);
    expect(screen.queryByRole("button", { name: "Bold" })).toBeNull();
  });

  it("stays the block bar while the words edited are in a block that is not selected", () => {
    const editor = editorSpy(pair(), "b");
    mount(editor);
    editWords();
    expect(
      namesIn(screen.getByRole("toolbar", { name: "Block actions" }))
    ).toEqual(blockBarNames(editor));
  });
});

describe("the keyboard, while text is edited", () => {
  it("reaches the text buttons with Alt+F10 from the words, moves along them, and goes back on Escape", () => {
    mount(editorSpy(pair(), "a"));
    const { session, finish } = editWords();

    // From a caret with nothing selected: the buttons are there to reach.
    act(() =>
      formatBar.selected({
        collapsed: true,
        bold: false,
        italic: false,
        link: null,
      })
    );
    // What the words' own Alt+F10 asks for (`use-inline-rich-text`).
    act(() => formatBar.requestFocus());
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(document.activeElement).toBe(bold);
    expect(formatBar.holdsFocus()).toBe(true);

    fireEvent.keyDown(bold, { key: "ArrowRight" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Italic" })
    );
    fireEvent.keyDown(document.activeElement as Element, { key: "End" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Block actions" })
    );
    fireEvent.keyDown(document.activeElement as Element, {
      key: "ArrowRight",
    });
    expect(document.activeElement).toBe(bold);

    fireEvent.keyDown(bold, { key: "Escape" });
    expect(session.focus).toHaveBeenCalled();
    expect(formatBar.holdsFocus()).toBe(false);
    expect(finish).not.toHaveBeenCalled();
  });

  it("finishes the edit at once when the focus leaves the bar for another field", () => {
    mount(editorSpy(pair(), "a"));
    const { finish } = editWords();
    const field = document.createElement("input");
    document.body.append(field);
    act(() => formatBar.requestFocus());
    act(() => field.focus());
    expect(finish).toHaveBeenCalled();
    expect(formatBar.holdsFocus()).toBe(false);
  });

  it("finishes the edit when the focus leaves the bar for anywhere but the words", async () => {
    mount(editorSpy(pair(), "a"));
    const { finish } = editWords();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    act(() => formatBar.requestFocus());
    await act(async () => {
      // Across into nowhere the editor can name, as into the canvas frame:
      // read once the focus has landed.
      elsewhere.focus();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(finish).toHaveBeenCalled();
    expect(formatBar.holdsFocus()).toBe(false);
  });

  it("stays editing while the focus moves into its ⋯ menu and back", async () => {
    mount(editorSpy(pair(), "a"));
    const { finish } = editWords();
    act(() => formatBar.requestFocus());
    const more = screen.getByRole("button", { name: "Block actions" });
    act(() => more.focus());
    fireEvent.keyDown(more, { key: "Enter" });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(
      true
    );
    expect(finish).not.toHaveBeenCalled();
    expect(formatBar.holdsFocus()).toBe(true);
  });
});

describe("where the bar is drawn while text is edited", () => {
  it("is never over the words of a block whose bar would sit over its first line", () => {
    const boxes = topBlockBoxes();
    try {
      mount(editorSpy(pair(), "a"));
      // The control: with nothing edited the bar is inside the block, over
      // its first line.
      const block = screen.getByRole("toolbar", { name: "Block actions" });
      expect(block.getAttribute("data-side")).toBe("inside");

      const { element } = editWords();
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      // Below the block: its 60px, then the gap.
      expect(bar.getAttribute("data-side")).toBe("below");
      expect(Number.parseFloat(bar.style.top)).toBeGreaterThanOrEqual(60);
      // Not stepped aside while typing, as a bar over the words would be:
      // it holds the text buttons, and covers nothing being edited.
      fireEvent.keyDown(element, { key: "h" });
      expect(bar.hasAttribute("data-typing")).toBe(false);
    } finally {
      boxes.mockRestore();
    }
  });

  it("does not step aside while typing where it stays inside a block taller than the screen", () => {
    // A block 2000px tall at the top of a 900px screen, its words on a line
    // far below the bar: below the block is off screen, and the bar inside
    // the block's corner is clear of the words, so it stays there.
    const boxes = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const box = (y: number, width: number, height: number) =>
          new DOMRect(0, y, width, height);
        if (this.matches("[data-scroller]")) return box(0, 1000, 900);
        if (this.matches(".nx-canvas")) return box(0, 1000, 3000);
        if (this.matches('[data-nx-node="a"]')) return box(0, 1000, 2000);
        if (this.matches("[data-words]")) return box(500, 300, 20);
        if (this.matches(".nx-block-toolbar")) return box(0, 200, 40);
        return box(0, 0, 0);
      });
    try {
      mount(editorSpy(pair(), "a"));
      const block = document.querySelector('[data-nx-node="a"]');
      if (!(block instanceof HTMLElement)) throw new Error("no block a");
      const words = document.createElement("span");
      words.setAttribute("data-words", "");
      words.setAttribute(EDITING_ATTRIBUTE, "text");
      block.append(words);
      act(() => {
        formatBar.open({
          element: words,
          session: {
            format: vi.fn(),
            link: vi.fn(),
            focus: vi.fn(),
            selection: vi.fn(() => undefined),
          },
          actions: TEXT_FORMAT_ACTIONS,
          finish: vi.fn(),
        });
      });
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      // The control: the bar is inside the block, where a bar that is not
      // holding the text buttons steps aside for typing.
      expect(bar.getAttribute("data-side")).toBe("inside");
      fireEvent.keyDown(words, { key: "h" });
      expect(bar.hasAttribute("data-typing")).toBe(false);
    } finally {
      act(() =>
        formatBar.close(formatBar.get().target?.element ?? document.body)
      );
      boxes.mockRestore();
    }
  });
});
