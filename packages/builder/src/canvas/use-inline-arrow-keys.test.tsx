// @vitest-environment jsdom
/**
 * Moving between text blocks with the keyboard alone, while typing on the
 * canvas: an arrow key at the end of one block's words takes the caret into
 * the next block's, at their start, and one at the start takes it back to the
 * end of the block before. Anywhere else in the words the arrows move through
 * them as the editor moves them, and Shift, Alt or the command key keep their
 * own meaning (selecting, moving by word or line).
 *
 * The shared editor is a fake whose passages are the page's own elements, so
 * the caret the keys read is a real DOM selection.
 *
 * @module use-inline-arrow-keys.test
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../store/editor-state";

import { formatBar } from "./format-bar-state";
import { useInlineEditing } from "./use-inline-editing";

afterEach(() => {
  clearBlocks();
  document.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
  formatBar.close(formatBar.get().target?.element ?? document.body);
});

const passage = (text: string) => ({
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
    ],
  },
});

const text = (id: string, words: string): BlockNode =>
  ({
    id,
    type: "core/text",
    version: 2,
    props: { text: passage(words) },
  }) as BlockNode;

/**
 * Three Texts, "One", "Two" and "Three", and a Button between the second and
 * the third whose label is not drawn (as a copy kept for another width).
 */
function page() {
  registerBlocks(coreBlocks as never, { source: "core" });
  document.body.innerHTML = `
    <div data-nx-node="a"><p data-nx-prop="text">One</p></div>
    <div data-nx-node="b"><p data-nx-prop="text">Two</p></div>
    <div data-nx-node="c"><p data-nx-prop="text">Three</p></div>`;
  const editor = {
    document: {
      formatVersion: 1,
      kind: "page",
      nodes: [text("a", "One"), text("b", "Two"), text("c", "Three")],
    } as BlockDocument,
    selectedId: "a" as string | null,
    lockRefusalFor: () => undefined,
    apply: vi.fn(() => null),
    select: vi.fn((id: string | null) => {
      editor.selectedId = id;
    }),
  };
  const opened: { element: HTMLElement; focus: ReturnType<typeof vi.fn> }[] =
    [];
  const attach = vi.fn((element: HTMLElement, value: unknown) => {
    const session = {
      focus: vi.fn(),
      read: vi.fn(() => value),
      detach: vi.fn(),
      hold: vi.fn(),
    };
    opened.push({ element, focus: session.focus });
    return { status: "attached" as const, session };
  });
  const load = vi.fn(() => Promise.resolve({ attach }));
  const hook = renderHook(() =>
    useInlineEditing(editor as unknown as EditorState, load as never)
  );
  return { editor, hook, opened };
}

const element = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    `[data-nx-node="${id}"] [data-nx-prop]`
  );
  if (found === null) throw new Error(`no text for ${id}`);
  return found;
};

/** Put the caret in a block's words, `at` characters in. */
function caretIn(id: string, at: number): void {
  const words = element(id).firstChild;
  if (words === null) throw new Error(`no words in ${id}`);
  const range = document.createRange();
  range.setStart(words, at);
  range.collapse(true);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Press a key in a block's words. */
async function press(
  id: string,
  key: string,
  modifiers: KeyboardEventInit = {}
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  await act(async () => {
    element(id).dispatchEvent(event);
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
  return event;
}

/** Open a block's words for typing, as a double-click does. */
async function open(
  hook: ReturnType<typeof page>["hook"],
  id: string
): Promise<void> {
  await act(async () => {
    hook.result.current.onDoubleClick({ target: element(id) });
  });
}

describe("arrow keys between text blocks", () => {
  it("Down at the end of one block's words opens the next, at its start", async () => {
    const { editor, hook, opened } = page();
    await open(hook, "a");
    caretIn("a", 3);

    const event = await press("a", "ArrowDown");

    expect(event.defaultPrevented).toBe(true);
    expect(editor.select).toHaveBeenLastCalledWith("b");
    expect(hook.result.current.editingRich?.nodeId).toBe("b");
    expect(opened.at(-1)?.element).toBe(element("b"));
    expect(opened.at(-1)?.focus).toHaveBeenCalledWith(0);
  });

  it("Right at the end does the same, in left-to-right words", async () => {
    const { hook } = page();
    await open(hook, "a");
    caretIn("a", 3);

    await press("a", "ArrowRight");

    expect(hook.result.current.editingRich?.nodeId).toBe("b");
  });

  it("Up at the start of one block's words opens the one before, at its end", async () => {
    const { editor, hook, opened } = page();
    editor.selectedId = "b";
    await open(hook, "b");
    caretIn("b", 0);

    await press("b", "ArrowUp");

    expect(editor.select).toHaveBeenLastCalledWith("a");
    expect(hook.result.current.editingRich?.nodeId).toBe("a");
    expect(opened.at(-1)?.focus).toHaveBeenCalledWith(Number.POSITIVE_INFINITY);
  });

  it("Left at the start does the same", async () => {
    const { editor, hook } = page();
    editor.selectedId = "b";
    await open(hook, "b");
    caretIn("b", 0);

    await press("b", "ArrowLeft");

    expect(hook.result.current.editingRich?.nodeId).toBe("a");
  });

  it("moves through the words anywhere else", async () => {
    const { editor, hook } = page();
    await open(hook, "a");
    caretIn("a", 1);

    const down = await press("a", "ArrowDown");
    const left = await press("a", "ArrowLeft");

    expect(down.defaultPrevented).toBe(false);
    expect(left.defaultPrevented).toBe(false);
    expect(editor.select).not.toHaveBeenCalled();
    expect(hook.result.current.editingRich?.nodeId).toBe("a");
  });

  it("keeps Shift, Alt and the command key's own meanings at the edge", async () => {
    const { editor, hook } = page();
    await open(hook, "a");
    caretIn("a", 3);

    await press("a", "ArrowDown", { shiftKey: true });
    await press("a", "ArrowRight", { altKey: true });
    await press("a", "ArrowDown", { metaKey: true });
    await press("a", "ArrowDown", { ctrlKey: true });

    expect(editor.select).not.toHaveBeenCalled();
    expect(hook.result.current.editingRich?.nodeId).toBe("a");
  });

  it("does nothing past the last block's end", async () => {
    const { editor, hook } = page();
    editor.selectedId = "c";
    await open(hook, "c");
    caretIn("c", 5);

    const event = await press("c", "ArrowDown");

    expect(event.defaultPrevented).toBe(false);
    expect(editor.select).not.toHaveBeenCalled();
    expect(hook.result.current.editingRich?.nodeId).toBe("c");
  });

  it("passes over text that is not drawn", async () => {
    const { editor, hook } = page();
    editor.selectedId = "b";
    await open(hook, "b");
    // The next text in the page is hidden: a copy kept for another width.
    element("c").checkVisibility = () => false;
    const shown = document.createElement("div");
    shown.setAttribute("data-nx-node", "d");
    shown.innerHTML = `<p data-nx-prop="text">Four</p>`;
    document.body.append(shown);
    editor.document = {
      ...editor.document,
      nodes: [...editor.document.nodes, text("d", "Four")],
    };
    caretIn("b", 3);

    await press("b", "ArrowDown");

    expect(editor.select).toHaveBeenLastCalledWith("d");
  });

  it("crosses between a line typed as plain text and a block's words", async () => {
    const { editor, hook, opened } = page();
    if (!hasBlock("acme/captioned")) {
      registerBlocks(
        [
          {
            name: "acme/captioned",
            version: 1,
            description: "A block with a caption.",
            example: { props: {} },
            render: () => null,
            props: { caption: { type: "text", inline: true } },
          },
        ] as never,
        { source: "use-inline-arrow-keys-test" }
      );
    }
    const captioned = document.createElement("div");
    captioned.setAttribute("data-nx-node", "k");
    captioned.innerHTML = `<span data-nx-prop="caption">Caption</span>`;
    document.body.prepend(captioned);
    editor.document = {
      ...editor.document,
      nodes: [
        {
          id: "k",
          type: "acme/captioned",
          version: 1,
          props: { caption: "Caption" },
        } as BlockNode,
        ...editor.document.nodes,
      ],
    };
    editor.selectedId = "k";
    await act(async () => {
      hook.result.current.onDoubleClick({ target: element("k") });
    });
    expect(hook.result.current.editing?.prop).toBe("caption");
    caretIn("k", 7);

    await press("k", "ArrowDown");

    expect(editor.select).toHaveBeenLastCalledWith("a");
    expect(hook.result.current.editing).toBeNull();
    expect(hook.result.current.editingRich?.nodeId).toBe("a");
    expect(opened.at(-1)?.focus).toHaveBeenCalledWith(0);

    caretIn("a", 0);
    await press("a", "ArrowUp");

    expect(editor.select).toHaveBeenLastCalledWith("k");
    expect(hook.result.current.editing?.nodeId).toBe("k");
    // The caret at the caption's end, where Up came from.
    const selection = document.getSelection();
    expect(selection?.isCollapsed).toBe(true);
    expect(selection?.focusOffset).toBe(
      selection?.focusNode === element("k") ? 1 : "Caption".length
    );
  });

  it("in right-to-left words, Left at the end moves on and Right does not", async () => {
    const { editor, hook } = page();
    // Urdu words, drawn right to left as the editor draws them.
    const words = element("a");
    words.textContent = "میں";
    words.style.direction = "rtl";
    await open(hook, "a");
    caretIn("a", 3);

    const right = await press("a", "ArrowRight");

    expect(right.defaultPrevented).toBe(false);
    expect(editor.select).not.toHaveBeenCalled();

    await press("a", "ArrowLeft");

    expect(editor.select).toHaveBeenLastCalledWith("b");
    expect(hook.result.current.editingRich?.nodeId).toBe("b");
  });

  it("keeps the caret, and the words, where finishing the edit is refused", async () => {
    const { editor, hook } = page();
    if (!hasBlock("acme/captioned")) {
      registerBlocks(
        [
          {
            name: "acme/captioned",
            version: 1,
            description: "A block with a caption.",
            example: { props: {} },
            render: () => null,
            props: { caption: { type: "text", inline: true } },
          },
        ] as never,
        { source: "use-inline-arrow-keys-test" }
      );
    }
    const captioned = document.createElement("div");
    captioned.setAttribute("data-nx-node", "k");
    captioned.innerHTML = `<span data-nx-prop="caption">Caption</span>`;
    document.body.prepend(captioned);
    editor.document = {
      ...editor.document,
      nodes: [
        {
          id: "k",
          type: "acme/captioned",
          version: 1,
          props: { caption: "Caption" },
        } as BlockNode,
        ...editor.document.nodes,
      ],
    };
    editor.selectedId = "k";
    await act(async () => {
      hook.result.current.onDoubleClick({ target: element("k") });
    });
    element("k").textContent = "Caption typed";
    caretIn("k", "Caption typed".length);
    // The page refuses the write: a cap, or a change made elsewhere.
    editor.apply.mockImplementation(() => null);

    const event = await press("k", "ArrowDown");

    expect(event.defaultPrevented).toBe(true);
    expect(editor.select).not.toHaveBeenCalled();
    expect(hook.result.current.editing?.nodeId).toBe("k");
    expect(element("k").textContent).toBe("Caption typed");
  });

  it("moves on from the end of a passage that ends in a nested list", async () => {
    const { editor, hook } = page();
    element("a").innerHTML = "<ul><li>Point<ul><li>Inner</li></ul></li></ul>";
    await open(hook, "a");
    const inner = element("a").querySelector("li li")?.firstChild;
    if (inner === null || inner === undefined) throw new Error("no inner item");
    const range = document.createRange();
    range.setStart(inner, "Inner".length);
    range.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    await press("a", "ArrowDown");

    expect(editor.select).toHaveBeenLastCalledWith("b");
  });

  it("passes over a locked block to the next one it can open", async () => {
    const { editor, hook } = page();
    editor.document = {
      ...editor.document,
      nodes: editor.document.nodes.map(node =>
        node.id === "b" ? ({ ...node, locked: true } as BlockNode) : node
      ),
    };
    await open(hook, "a");
    caretIn("a", 3);

    await press("a", "ArrowDown");

    expect(editor.select).toHaveBeenLastCalledWith("c");
    expect(hook.result.current.editingRich?.nodeId).toBe("c");
  });
});
