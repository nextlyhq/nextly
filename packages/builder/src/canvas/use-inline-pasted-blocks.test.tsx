// @vitest-environment jsdom
/**
 * A paste of headings, lists or a quote into a Text being typed on the
 * canvas: the Text becomes a Rich text holding them, with the words typed
 * around them, as ONE undo step, and opens again for typing with the caret
 * where the paste left it. A paste a Text can hold as words (one paragraph,
 * or more paragraphs, which become its lines) is restricted to them as
 * before, and so is any paste into a Text that cannot be turned.
 *
 * The shared editor is a fake that hands back what the paste made, as in the
 * Text's own canvas tests; the editor state applies ops for real, so what is
 * asserted is what the page becomes.
 *
 * @module use-inline-pasted-blocks.test
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyOp,
  clearBlocks,
  findNode,
  ONE_PARAGRAPH_OPTION,
  RICH_TEXT_PROP_TYPE,
  registerBlocks,
  type BlockDocument,
  type BuilderOp,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../store/editor-state";

import { formatBar } from "./format-bar-state";
import { useInlineEditing } from "./use-inline-editing";

afterEach(() => {
  clearBlocks();
  document.body.innerHTML = "";
  formatBar.close(formatBar.get().target?.element ?? document.body);
});

const words = (text: string) => ({ type: "text", text, format: 0 });
const block = (type: string, text: string, more: object = {}) => ({
  type,
  ...more,
  children: [words(text)],
});
const passage = (...blocks: unknown[]) => ({
  root: { type: "root", children: blocks },
});

/** What a paste of a heading and a list into "Hello |" leaves in the editor. */
const PASTED = passage(
  block("paragraph", "Hello "),
  block("heading", "Privacy policy", { tag: "h2" }),
  {
    type: "list",
    listType: "bullet",
    children: [block("listitem", "First point")],
  },
  block("paragraph", "")
);

/** The page drawn as the renderer marks it: a Text, or a Rich text. */
function draw(document_: BlockDocument): void {
  const node = document_.nodes[0];
  document.body.innerHTML =
    node?.type === "core/rich-text"
      ? `<div data-nx-node="t"><div data-nx-prop="content"><p>Hello</p></div></div>`
      : `<div data-nx-node="t"><p data-nx-prop="text">Hello</p></div>`;
}

/** An editor state that applies what it is handed, and draws the page. */
function liveEditor(start: BlockDocument) {
  const applied: BuilderOp[] = [];
  const editor = {
    document: start,
    selectedId: "t",
    lockRefusalFor: () => undefined,
    apply: vi.fn((op: BuilderOp) => {
      applied.push(op);
      editor.document = applyOp(editor.document, op).document;
      draw(editor.document);
      return editor.document;
    }),
  };
  return { editor: editor as unknown as EditorState, applied };
}

/** One attachment of the fake shared editor, and what it was handed. */
interface Attached {
  readonly value: unknown;
  readonly options: {
    readonly paragraph?: { readonly takeBlocks?: (value: unknown) => boolean };
  };
  readonly session: { focus: ReturnType<typeof vi.fn>; read: () => unknown };
}

/**
 * A block of words held to one paragraph that is not a Text, as a heading's
 * are: it turns into a Rich text from its menu, but a paste keeps to its
 * words.
 */
const TITLE = {
  name: "acme/title",
  version: 1,
  description: "A title.",
  example: { props: {} },
  render: () => null,
  props: {
    text: {
      type: RICH_TEXT_PROP_TYPE,
      inline: true,
      [ONE_PARAGRAPH_OPTION]: true,
    },
  },
  converters: {
    "core/rich-text": {
      carries: { text: "content" },
      convert: () => ({ props: {} }),
    },
  },
};

/** A Text (or another block) on the canvas holding "Hello", opened for typing. */
async function openText(
  type = "core/text",
  more: { readonly classes?: readonly string[] } = {}
) {
  registerBlocks(coreBlocks as never, { source: "core" });
  if (type === TITLE.name) {
    registerBlocks([TITLE] as never, { source: "use-inline-pasted-blocks" });
  }
  const stored = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "t",
        type,
        version: type === TITLE.name ? 1 : 2,
        props: { text: passage(block("paragraph", "Hello")) },
        ...(more.classes === undefined ? {} : { classes: more.classes }),
      },
    ],
  } as BlockDocument;
  const { editor, applied } = liveEditor(stored);
  draw(stored);
  const attached: Attached[] = [];
  let typed: unknown = passage(block("paragraph", "Hello"));
  const attach = vi.fn(
    (_element: HTMLElement, value: unknown, options: Attached["options"]) => {
      const session = {
        focus: vi.fn(),
        read: vi.fn(() => (attached.length === 1 ? typed : value)),
        detach: vi.fn(),
        hold: vi.fn(),
        format: vi.fn(),
        link: vi.fn(),
        selection: vi.fn(() => undefined),
      };
      attached.push({ value, options: options ?? {}, session });
      return { status: "attached" as const, session };
    }
  );
  const load = vi.fn(() => Promise.resolve({ attach }));
  const hook = renderHook(() => useInlineEditing(editor, load as never));
  await act(async () => {
    hook.result.current.onDoubleClick({
      target: document.querySelector("[data-nx-prop]"),
    });
  });
  const paste = async (value: unknown): Promise<boolean | undefined> => {
    typed = value;
    let taken: boolean | undefined;
    await act(async () => {
      taken = attached[0]?.options.paragraph?.takeBlocks?.(value);
      await Promise.resolve();
    });
    // The page draws the new block, and the passage opens again.
    await act(async () => {
      await Promise.resolve();
    });
    return taken;
  };
  return { editor, applied, attached, paste };
}

describe("a paste of headings or lists into a Text", () => {
  it("turns the Text into a Rich text holding them, as one undo step", async () => {
    const { editor, applied, paste } = await openText();

    const taken = await paste(PASTED);

    expect(taken).toBe(true);
    const node = findNode(editor.document.nodes, "t");
    expect(node?.type).toBe("core/rich-text");
    expect(node?.props.content).toEqual(PASTED);
    // One op: the turn, holding the words typed and the paste together.
    expect(applied.map(op => op.kind)).toEqual(["turnInto"]);
  });

  it("opens the Rich text again for typing", async () => {
    const { attached, paste } = await openText();

    await paste(PASTED);

    expect(attached).toHaveLength(2);
    // A whole passage now: not held to one paragraph.
    expect(attached[1]?.options.paragraph).toBeUndefined();
    expect(attached[1]?.value).toEqual(PASTED);
    expect(attached[1]?.session.focus).toHaveBeenCalled();
  });

  it("leaves a paste of paragraphs alone, for the Text to keep as lines", async () => {
    const { editor, applied, paste } = await openText();

    const taken = await paste(
      passage(block("paragraph", "Hello "), block("paragraph", "World"))
    );

    expect(taken).toBe(false);
    expect(findNode(editor.document.nodes, "t")?.type).toBe("core/text");
    expect(applied).toEqual([]);
  });

  it("leaves the paste to be restricted where the Text cannot become a Rich text", async () => {
    const { editor, applied, attached } = await openText();
    // A site whose blocks have no Rich text: "Turn into" offers none.
    clearBlocks();
    registerBlocks(
      (coreBlocks as readonly { name: string }[]).filter(
        definition => definition.name !== "core/rich-text"
      ) as never,
      { source: "core" }
    );

    let taken: boolean | undefined;
    await act(async () => {
      taken = attached[0]?.options.paragraph?.takeBlocks?.(PASTED);
      await Promise.resolve();
    });

    expect(taken).toBe(false);
    expect(findNode(editor.document.nodes, "t")?.type).toBe("core/text");
    expect(applied).toEqual([]);
  });

  it("keeps a paste into other one-paragraph words (a title's) to its words", async () => {
    const { editor, applied, paste } = await openText(TITLE.name);

    const taken = await paste(PASTED);

    expect(taken).toBe(false);
    expect(findNode(editor.document.nodes, "t")?.type).toBe(TITLE.name);
    expect(applied).toEqual([]);
  });

  it("keeps a paste into a Text wearing a style to its words, so the style stays", async () => {
    const { editor, applied, paste } = await openText("core/text", {
      classes: ["lead-text"],
    });

    const taken = await paste(PASTED);

    expect(taken).toBe(false);
    expect(findNode(editor.document.nodes, "t")?.type).toBe("core/text");
    expect(applied).toEqual([]);
  });

  it("opens the Rich text again with the caret in the block the paste left it in", async () => {
    const { attached } = await openText();
    // What the editor shows after the paste: the caret in the empty
    // paragraph after the heading, which has the heading's end's offset.
    const words = document.querySelector<HTMLElement>("[data-nx-prop]");
    if (words === null) throw new Error("no words");
    words.innerHTML = "<p>Hello </p><h2>Privacy policy</h2><p><br></p>";
    const empty = words.children[2];
    if (empty === undefined) throw new Error("no empty paragraph");
    const range = document.createRange();
    range.setStart(empty, 0);
    range.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    await act(async () => {
      attached[0]?.options.paragraph?.takeBlocks?.(PASTED);
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(attached[1]?.session.focus).toHaveBeenCalledWith({
      block: 2,
      offset: 0,
    });
  });
});
