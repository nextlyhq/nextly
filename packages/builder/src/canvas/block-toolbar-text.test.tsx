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
  applyOp,
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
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
import { CanvasInputsHost } from "./canvas-inputs";
import { FORMAT_BAR_WORDS } from "./format-bar";
import { HoveredBlockProvider, useHoveredBlockSetter } from "./hovered-block";
import {
  formatBar,
  RICH_TEXT_FORMAT_ACTIONS,
  TEXT_FORMAT_ACTIONS,
  type FormatAction,
  type FormatTarget,
} from "./format-bar-state";
import { toolbarActions } from "./toolbar-actions";
import { EDITING_ATTRIBUTE } from "./use-inline-text";

// jsdom lays nothing out, so it has no scrolling into view.
Element.prototype.scrollIntoView ??= () => undefined;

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

/** A page of one Text, `a`, holding `words`, and a leaf after it. */
function textPage(words: string): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "core/text",
        version: 2,
        props: {
          text: {
            root: {
              type: "root",
              children: [
                {
                  type: "paragraph",
                  children: [{ type: "text", text: words, format: 0 }],
                },
              ],
            },
          },
        },
      } as BlockNode,
    ],
  } as BlockDocument;
}

/** What a test reads and writes of a {@link LivePage}'s page. */
interface LiveHandle {
  document?: () => BlockDocument;
  write?: (page: BlockDocument) => void;
}

/**
 * The host's page as state, `a` selected: an edit applied, or a page
 * written, is a new page the host draws again, so every verb is handed the
 * render that holds it, as in the editor.
 */
function LivePage({
  start,
  live,
}: {
  start: BlockDocument;
  live: LiveHandle;
}): React.JSX.Element {
  const [page, setPage] = React.useState(start);
  const latest = React.useRef(page);
  const write = React.useCallback((next: BlockDocument) => {
    latest.current = next;
    setPage(next);
  }, []);
  live.document = () => latest.current;
  live.write = write;
  const editor = React.useMemo(() => {
    const spy = editorSpy(page, "a");
    spy.apply = vi.fn((op: BuilderOp) => {
      const next = applyOp(latest.current, op).document;
      write(next);
      return next;
    }) as never;
    return spy;
  }, [page, write]);
  return <HostPage editor={editor} />;
}

/**
 * The page a host draws: the canvas, with the block bar in its overlay,
 * inside a scroller 900px tall.
 */
function HostPage({ editor }: { editor: EditorState }): React.JSX.Element {
  return (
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

function mount(editor: EditorState) {
  register();
  return render(<HostPage editor={editor} />);
}

/**
 * The boxes of a page whose first block, `a`, is at the very top of a 900px
 * screen and 60px tall: the block bar has no room above it and is drawn
 * inside it, over its first line, while no text is edited. A paste notice
 * is 300 by 30.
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
      if (this.matches(".nx-format-notice__place")) return box(0, 300, 30);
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
    clearFormatting: vi.fn(),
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
  it("holds a Text's B, I, Link and Clear formatting with its ⋯, and no second toolbar is drawn", () => {
    mount(editorSpy(pair(), "a"));
    editWords();

    const bars = screen.getAllByRole("toolbar");
    expect(bars).toHaveLength(1);
    const bar = screen.getByRole("toolbar", { name: "Text formatting" });
    expect(bar.classList.contains("nx-block-toolbar")).toBe(true);
    expect(namesIn(bar)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Clear formatting",
      "Block actions",
    ]);
  });

  it("holds a Rich text's B, I, Link, Clear formatting, H2, H3, bullets, numbers and quote with its ⋯", () => {
    mount(editorSpy(pair(), "a"));
    editWords(RICH_TEXT_FORMAT_ACTIONS);

    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
    expect(
      namesIn(screen.getByRole("toolbar", { name: "Text formatting" }))
    ).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Clear formatting",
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
    const clear = screen.getByRole("button", { name: "Clear formatting" });
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    clear.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    fireEvent.click(clear);
    expect(session.clearFormatting).toHaveBeenCalledTimes(1);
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

  it("turns the block the words were written into, not the page from before them", async () => {
    registerBlocks(coreBlocks as never, { source: "core" });
    const live: LiveHandle = {};
    render(<LivePage start={textPage("Hello")} live={live} />);
    const { element } = editWords();
    // Finishing writes the words typed, as leaving them does: a NEW page.
    const finish = vi.fn(() => {
      element.removeAttribute(EDITING_ATTRIBUTE);
      formatBar.close(element);
      live.write?.(textPage("Hello today"));
    });
    const open = formatBar.get().target;
    if (open === null) throw new Error("no passage served");
    act(() => formatBar.open({ ...open, finish }));

    fireEvent.keyDown(screen.getByRole("button", { name: "Block actions" }), {
      key: "Enter",
    });
    fireEvent.click(
      screen.getByRole("menuitem", { name: /^Turn into Heading/ })
    );

    expect(finish).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(live.document?.().nodes[0]?.type).toBe("core/heading")
    );
    // The heading holds the words typed before the turn.
    expect(JSON.stringify(live.document?.().nodes[0]?.props)).toContain(
      "Hello today"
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

describe("a pointer coming onto the bar while text is edited", () => {
  /** Points at a block, as a pointer moving over it on the canvas does. */
  function PointAt({ id }: { id: string | null }): null {
    const point = useHoveredBlockSetter();
    React.useEffect(() => point(id), [id, point]);
    return null;
  }

  it("keeps the text buttons shown and pressable over the block beneath them", () => {
    register();
    const boxes = topBlockBoxes();
    const editor = editorSpy(pair(), "a");
    const drawn = (hovered: string | null) => (
      <HoveredBlockProvider>
        <PointAt id={hovered} />
        <HostPage editor={editor} />
      </HoveredBlockProvider>
    );
    try {
      const { rerender } = render(drawn(null));
      // The control: the block's own bar, over the next block, steps aside
      // and lets a press through to it.
      rerender(drawn("b"));
      const blockBar = screen.getByRole("toolbar", { name: "Block actions" });
      expect(blockBar.hasAttribute("data-lets-through")).toBe(true);

      rerender(drawn(null));
      editWords();
      // The same pointer, now heading for a text button: the bar holds the
      // words' buttons, and a press there is meant for one of them.
      rerender(drawn("b"));
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.hasAttribute("data-lets-through")).toBe(false);
      expect(bar.hasAttribute("data-faded")).toBe(false);
    } finally {
      boxes.mockRestore();
    }
  });
});

describe("the address field, while text is edited", () => {
  it("is not opened for words in a block that is not selected, nor drawn once that block is", () => {
    const view = mount(editorSpy(pair(), "b"));
    editWords();
    // ⌘K's ask, made while no bar holds the text buttons for these words.
    act(() => formatBar.setLinking(true));
    expect(formatBar.get().linking).toBe(false);

    view.rerender(<HostPage editor={editorSpy(pair(), "a")} />);
    // The control: the bar now holds the text buttons for the words.
    expect(screen.getByRole("button", { name: "Bold" })).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: FORMAT_BAR_WORDS.address })
    ).toBeNull();
  });

  it("is closed when the bar stops holding the words' buttons, and not drawn again when it holds them again", () => {
    const view = mount(editorSpy(pair(), "a"));
    editWords();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    // The control: the field is drawn while the block is selected.
    expect(
      screen.getByRole("textbox", { name: FORMAT_BAR_WORDS.address })
    ).toBeTruthy();

    view.rerender(<HostPage editor={editorSpy(pair(), "b")} />);
    expect(formatBar.get().linking).toBe(false);
    view.rerender(<HostPage editor={editorSpy(pair(), "a")} />);
    expect(
      screen.queryByRole("textbox", { name: FORMAT_BAR_WORDS.address })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Bold" })).toBeTruthy();
  });
});

describe("a color's choices in the bar", () => {
  it("say how the passages the canvas opens hold the site's colors, while the bar is mounted", () => {
    register();
    const page = render(
      <CanvasInputsHost>
        <HostPage editor={editorSpy(pair(), "a")} />
      </CanvasInputsHost>
    );
    expect(
      formatBar.wordForms()?.draw("color: site-color(color.brand)")
    ).toContain("var(--site-color-brand,");
    page.unmount();
    expect(formatBar.wordForms()).toBeUndefined();
  });

  it("say the site allows other colors only while the host says so", () => {
    const editor = editorSpy(pair(), "a");
    const bar = (allowed?: boolean) => (
      <ShortcutProvider>
        <BlockKeyboardActions onSaveAsPattern={() => undefined} editor={editor}>
          <BlockToolbar
            editor={editor}
            {...(allowed === undefined ? {} : { customWordColours: allowed })}
          />
        </BlockKeyboardActions>
      </ShortcutProvider>
    );
    const page = render(bar());
    expect(formatBar.get().customColours).toBe(false);
    page.rerender(bar(true));
    expect(formatBar.get().customColours).toBe(true);
    page.rerender(bar(false));
    expect(formatBar.get().customColours).toBe(false);
    page.rerender(bar(true));
    page.unmount();
    expect(formatBar.get().customColours).toBe(false);
  });

  it("take the whole bar, so its keys are theirs, and give the buttons back on Escape", () => {
    register();
    render(
      <CanvasInputsHost>
        <HostPage editor={editorSpy(pair(), "a")} />
      </CanvasInputsHost>
    );
    const { session, finish } = editWords();
    const target = formatBar.get().target;
    if (target === null) throw new Error("no passage served");
    const setStyle = vi.fn();
    act(() => formatBar.open({ ...target, session: { ...session, setStyle } }));
    const bar = screen.getByRole("toolbar", { name: "Text formatting" });
    expect(namesIn(bar)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Text color",
      "Highlight",
      "Clear formatting",
      "Block actions",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    expect(namesIn(bar)).toEqual([]);
    const choices = screen.getByRole("group", { name: "Text color" });
    expect(bar.contains(choices)).toBe(true);
    expect(choices.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement as HTMLElement, {
      key: "Escape",
    });
    expect(setStyle).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(session.focus).toHaveBeenCalled();
    expect(namesIn(bar)).toContain("Text color");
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

describe("its ⋯ menu closed with Escape, while text is edited", () => {
  it("gives the focus back to the ⋯ at once, so an Escape pressed straight after goes back to the words", () => {
    mount(editorSpy(pair(), "a"));
    const { session, finish } = editWords();
    act(() => formatBar.requestFocus());
    const more = screen.getByRole("button", { name: "Block actions" });
    act(() => more.focus());
    fireEvent.keyDown(more, { key: "Enter" });
    const item = screen.getByRole("menuitem", { name: /^Duplicate/ });
    act(() => item.focus());

    // Closed with Escape, and no timer run after it: the moment the next
    // key can come.
    act(() => {
      fireEvent.keyDown(item, { key: "Escape" });
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more);

    // The next Escape, at once, is the bar's: back to the words, the edit
    // still open.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(session.focus).toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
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

  it("draws the paste notice clear of the bar below the block, never over its buttons", () => {
    const boxes = topBlockBoxes();
    try {
      mount(editorSpy(pair(), "a"));
      editWords();
      act(() => formatBar.setDropped(true));
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      // The control: the bar is below the block, where the notice would go
      // under the words.
      expect(bar.getAttribute("data-side")).toBe("below");
      const notice = document.querySelector(".nx-format-notice__place");
      if (!(notice instanceof HTMLElement)) throw new Error("no notice");
      expect(notice.style.visibility).not.toBe("hidden");
      const barTop = Number.parseFloat(bar.style.top);
      const noticeTop = Number.parseFloat(notice.style.top);
      // The bar is 40 tall; the notice starts below it.
      expect(noticeTop).toBeGreaterThanOrEqual(barTop + 40);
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

describe("the block above the words being typed", () => {
  /**
   * A page whose heading `h` is 40px tall at `headingY`, with the text `a`
   * being typed in 60px tall at 200, inside a band `s` around both, or at
   * the page's top: the bar, 40 tall, drawn above `a` would sit at 154 to
   * 194. The page's own wrappers are as large as the page, so the overflow
   * jsdom leaves unset on them, which reads as a clip, cuts nothing.
   */
  function headingAboveBoxes(
    headingY: number,
    screenHeight = 900,
    headingX = 0
  ) {
    return vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const box = (y: number, width: number, height: number) =>
          new DOMRect(0, y, width, height);
        if (this.matches("[data-scroller]")) {
          return box(0, 1000, screenHeight);
        }
        if (this.matches(".nx-canvas")) return box(0, 1000, 3000);
        if (this.matches('[data-nx-node="s"]')) return box(0, 1000, 400);
        if (this.matches('[data-nx-node="inner"]')) return box(0, 1000, 400);
        if (this.matches('[data-nx-node="h"]')) {
          return new DOMRect(headingX, headingY, 1000 - headingX, 40);
        }
        if (this.matches('[data-nx-node="a"]')) return box(200, 1000, 60);
        if (this.matches(".nx-block-toolbar")) return box(0, 200, 40);
        return box(0, 1000, 3000);
      });
  }

  /**
   * Heading `h`, then text `a`, `a` selected; in a band `s` when `band`, and
   * the text alone in a band `inner` inside `s` when `nested`.
   */
  function headingThenText(band: boolean, nested = false): BlockDocument {
    const leaf = (id: string) =>
      ({ id, type: "acme/leaf", version: 1, props: {} }) as BlockNode;
    if (!band) {
      return {
        formatVersion: 1,
        kind: "page",
        nodes: [leaf("h"), leaf("a")],
      } as BlockDocument;
    }
    if (!hasBlock("acme/band")) {
      registerBlocks(
        [
          {
            name: "acme/band",
            version: 1,
            description: "A band that draws the blocks it holds.",
            example: { props: {} },
            editor: { label: "Band" },
            slots: { children: {} },
            render: ({
              className,
              renderSlot,
            }: {
              className: string;
              renderSlot: (name: string) => React.ReactNode;
            }) =>
              React.createElement(
                "section",
                {
                  className,
                  style: { overflowX: "visible", overflowY: "visible" },
                },
                renderSlot("children")
              ),
          },
        ] as never,
        { source: "block-toolbar-text-test" }
      );
    }
    return {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "s",
          type: "acme/band",
          version: 1,
          props: {},
          slots: {
            children: nested
              ? [
                  leaf("h"),
                  {
                    id: "inner",
                    type: "acme/band",
                    version: 1,
                    props: {},
                    slots: { children: [leaf("a")] },
                  } as BlockNode,
                ]
              : [leaf("h"), leaf("a")],
          },
        } as BlockNode,
      ],
    } as BlockDocument;
  }

  it("is not covered: the bar goes just below the text where above would sit over the heading", () => {
    const boxes = headingAboveBoxes(150);
    try {
      mount(editorSpy(headingThenText(true), "a"));
      // The control: with nothing edited the block bar is above the text,
      // over the heading, as it is for any selected block.
      const block = screen.getByRole("toolbar", { name: "Block actions" });
      expect(block.getAttribute("data-side")).toBe("above");

      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("below");
      // The text's 200 + 60, then the 6px gap.
      expect(Number.parseFloat(bar.style.top)).toBe(266);
    } finally {
      boxes.mockRestore();
    }
  });

  it("is not covered at the page's top level either, with no band around the two", () => {
    const boxes = headingAboveBoxes(150);
    try {
      mount(editorSpy(headingThenText(false), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("below");
    } finally {
      boxes.mockRestore();
    }
  });

  it("keeps the bar above the text where the two bands around it are all the bar covers", () => {
    // The heading ends at 140, clear of the bar at 154; the bands `s` and
    // `inner` around the text both lie under the bar.
    const boxes = headingAboveBoxes(100);
    try {
      mount(editorSpy(headingThenText(true, true), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("above");
    } finally {
      boxes.mockRestore();
    }
  });

  it("still flips below where the heading over the bar sits outside a band around the text", () => {
    const boxes = headingAboveBoxes(150);
    try {
      mount(editorSpy(headingThenText(true, true), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("below");
    } finally {
      boxes.mockRestore();
    }
  });

  it("keeps the bar above where the block above is beside the bar, not under it", () => {
    // The heading's rows are the bar's, 150 to 190, but it starts at 600,
    // right of the bar's 200.
    const boxes = headingAboveBoxes(150, 900, 600);
    try {
      mount(editorSpy(headingThenText(true), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("above");
    } finally {
      boxes.mockRestore();
    }
  });

  it("keeps the bar above the text where the room between the two holds it", () => {
    // The heading ends at 140; the bar above the text starts at 154.
    const boxes = headingAboveBoxes(100);
    try {
      mount(editorSpy(headingThenText(true), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      // Over the band around the two, which is what the bar always sits over.
      expect(bar.getAttribute("data-side")).toBe("above");
      expect(Number.parseFloat(bar.style.top)).toBe(154);
    } finally {
      boxes.mockRestore();
    }
  });

  it("keeps the bar above, over the heading, where below the text is off the screen", () => {
    // A screen 280 tall: below the text, 266 to 306, is past its foot.
    const boxes = headingAboveBoxes(150, 280);
    try {
      mount(editorSpy(headingThenText(true), "a"));
      editWords(RICH_TEXT_FORMAT_ACTIONS);
      const bar = screen.getByRole("toolbar", { name: "Text formatting" });
      expect(bar.getAttribute("data-side")).toBe("above");
    } finally {
      boxes.mockRestore();
    }
  });
});
