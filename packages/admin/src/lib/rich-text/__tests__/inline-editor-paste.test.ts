/**
 * A paste into the shared inline editor, from Google Docs, Microsoft Word and
 * a web page: through Lexical's own clipboard import, on the real editor, read
 * back in the shape the page stores.
 *
 * A passage keeps a paste's headings, lists, quotes, links, line breaks, and
 * its bold and italic words. Everything else a source puts on its words and
 * blocks is its look, not its content, and is dropped: fonts, sizes, colours,
 * highlights, underlines, alignment, indents, spacing, the direction a source
 * wrote down (the words decide it), images and tables (whose words stay).
 *
 * @module lib/rich-text/inline-editor-paste.test
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  loadInlineRichTextEditor,
  type InlineAttachOptions,
  type InlineRichTextSession,
} from "../inline-editor";

import {
  GOOGLE_DOCS,
  WEB_PAGE,
  WORD,
  WORD_FROM_NESTED,
  WORD_NESTED_SIBLINGS,
  WORD_STEPS_FOUR_AND_FIVE,
  type ClipboardFixture,
} from "./paste-fixtures";

/*
 * Lexical tells a paste from a drop and a keypress by the event's class, and
 * jsdom defines neither `DragEvent` nor `ClipboardEvent`: stand-ins, so the
 * check runs as it does in a browser.
 */
beforeAll(() => {
  // Named, as Lexical compares an event's class by its name.
  class DragEvent extends Event {}
  class ClipboardEvent extends Event {}
  if (!("DragEvent" in globalThis)) vi.stubGlobal("DragEvent", DragEvent);
  if (!("ClipboardEvent" in globalThis))
    vi.stubGlobal("ClipboardEvent", ClipboardEvent);
});

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const EMPTY = {
  root: { type: "root", children: [{ type: "paragraph", children: [] }] },
};

async function attach(
  value: unknown,
  options?: InlineAttachOptions
): Promise<{ session: InlineRichTextSession; element: HTMLElement }> {
  const editor = await loadInlineRichTextEditor();
  const element = document.createElement("div");
  document.body.append(element);
  const attachment = editor.attach(element, value, options);
  if (attachment.status === "refused")
    throw new Error(`the editor refused this passage: ${attachment.reason}`);
  return { session: attachment.session, element };
}

/** Let the editor's queued updates land. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Paste `fixture` where the caret is, as the browser hands a paste to the
 * editor: a `paste` event on the editable element carrying the clipboard.
 * jsdom has no `ClipboardEvent` with data, so the clipboard is given to a
 * plain event, which is all Lexical reads of it.
 */
async function paste(
  element: HTMLElement,
  fixture: ClipboardFixture | Readonly<Record<string, string>>
): Promise<void> {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const types = Object.keys(fixture);
  Object.defineProperty(event, "clipboardData", {
    // As a browser's `DataTransfer` holds it: no files, only the types.
    value: {
      types,
      files: [],
      items: [],
      getData: (type: string) =>
        type in fixture ? (fixture as Record<string, string>)[type] : "",
    },
  });
  element.dispatchEvent(event);
  await settle();
}

/**
 * Copy the selected words as the browser hands a copy to the editor: a
 * `copy` event on the editable element whose clipboard records what the
 * editor writes, answered with it.
 */
function copy(element: HTMLElement): Record<string, string> {
  const written: Record<string, string> = {};
  const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      setData: (type: string, data: string) => {
        written[type] = data;
      },
    },
  });
  element.dispatchEvent(event);
  return written;
}

type Json = Record<string, unknown>;

const kidsOf = (node: Json): Json[] =>
  Array.isArray(node.children) ? (node.children as Json[]) : [];

/** A run of inline nodes as text: `**bold**`, `*italic*`, `[words](url)`. */
function inline(nodes: readonly Json[]): string {
  return nodes
    .map(node => {
      if (node.type === "linebreak") return "\\n";
      if (node.type === "link" || node.type === "autolink")
        return `[${inline(kidsOf(node))}](${String(node.url)})`;
      if (typeof node.text === "string") {
        const format = typeof node.format === "number" ? node.format : 0;
        if (format === 1) return `**${node.text}**`;
        if (format === 2) return `*${node.text}*`;
        if (format === 3) return `***${node.text}***`;
        if (format !== 0) return `{format ${format}}${node.text}`;
        return node.text;
      }
      return `{${String(node.type)}}`;
    })
    .join("");
}

/** A list as text: its kind, each item's words, a nested list indented. */
function list(node: Json, depth: number): string[] {
  const kind =
    node.listType === "number"
      ? `number${typeof node.start === "number" && node.start !== 1 ? ` from ${node.start}` : ""}`
      : String(node.listType);
  const lines = [`${"  ".repeat(depth)}${kind}:`];
  for (const item of kidsOf(node)) {
    const nested = kidsOf(item).filter(kid => kid.type === "list");
    const words = inline(kidsOf(item).filter(kid => kid.type !== "list"));
    if (words !== "") lines.push(`${"  ".repeat(depth + 1)}- ${words}`);
    for (const inner of nested) lines.push(...list(inner, depth + 2));
  }
  return lines;
}

/**
 * The passage as lines of text, one per block, an empty paragraph left out:
 * what was kept, readable at a glance in a failure.
 */
function outline(session: InlineRichTextSession): string[] {
  const read = session.read() as { root: Json };
  const lines: string[] = [];
  for (const block of kidsOf(read.root)) {
    if (block.type === "list") {
      lines.push(...list(block, 0));
      continue;
    }
    const words = inline(kidsOf(block));
    if (block.type === "paragraph" && words === "") continue;
    const name =
      block.type === "heading"
        ? String(block.tag)
        : block.type === "paragraph"
          ? "p"
          : block.type;
    lines.push(`${String(name)}: ${words}`);
  }
  return lines;
}

/**
 * Every look the passage holds after the paste: a text's style, an element's
 * alignment, indent or style, and a direction written down rather than read
 * from the words. Empty when only content is left.
 */
function looks(session: InlineRichTextSession): string[] {
  const found: string[] = [];
  const stack: Json[] = [(session.read() as { root: Json }).root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) continue;
    const name = String(node.type);
    if (typeof node.style === "string" && node.style !== "")
      found.push(`${name} style ${node.style}`);
    if (typeof node.textStyle === "string" && node.textStyle !== "")
      found.push(`${name} textStyle ${node.textStyle}`);
    if (
      node.type !== "text" &&
      typeof node.format === "string" &&
      node.format !== ""
    )
      found.push(`${name} align ${node.format}`);
    if (
      node.type !== "listitem" &&
      typeof node.indent === "number" &&
      node.indent !== 0
    )
      found.push(`${name} indent ${node.indent}`);
    if (node.direction === "ltr" || node.direction === "rtl")
      found.push(`${name} dir ${node.direction}`);
    stack.push(...kidsOf(node));
  }
  return found;
}

const SENTENCE =
  "p: **Bold words**, then *italic words*, underlined, and [a link](https://example.com/terms).";

describe("a paste into a whole passage keeps its structure and drops its looks", () => {
  it("from Google Docs", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, GOOGLE_DOCS);

    expect(outline(session)).toEqual([
      "h1: Privacy policy",
      SENTENCE,
      "bullet:",
      "  - First point",
      "  - Second point",
      "number:",
      "  - Step one",
    ]);
    expect(looks(session)).toEqual([]);
    session.detach();
  });

  it("from Microsoft Word, whose lists are paragraphs with a marker", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, WORD);

    expect(outline(session)).toEqual([
      "h1: Privacy policy",
      SENTENCE,
      "bullet:",
      "  - First point",
      "  - Second point",
      "    bullet:",
      "      - A point under it",
      "number:",
      "  - Step one",
    ]);
    expect(looks(session)).toEqual([]);
    session.detach();
  });

  it("from Microsoft Word, starting inside a nested list, losing no item", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, WORD_FROM_NESTED);

    expect(outline(session)).toEqual([
      "bullet:",
      "  - A point under it",
      "  - Second point",
      "  - Third point",
    ]);
    session.detach();
  });

  it("from Microsoft Word, keeping sub-points copied alone as siblings", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, WORD_NESTED_SIBLINGS);

    expect(outline(session)).toEqual([
      "bullet:",
      "  - First sub-point",
      "  - Second sub-point",
      "  - Third sub-point",
    ]);
    session.detach();
  });

  it("from Microsoft Word, keeping where a copied numbered list starts", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, WORD_STEPS_FOUR_AND_FIVE);

    expect(outline(session)).toEqual([
      "number from 4:",
      "  - Step four",
      "  - Step five",
    ]);
    session.detach();
  });

  it("from a web page, without its image and with its table's words", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();

    await paste(element, WEB_PAGE);

    expect(outline(session)).toEqual([
      "h2: Privacy policy",
      "p: **Bold words**, then *italic words*, underlined, highlighted in another font, and [a link](https://example.com/terms).",
      "bullet:",
      "  - First point",
      "  - Second point",
      "number from 3:",
      "  - Step one",
      "p: A cell",
    ]);
    expect(looks(session)).toEqual([]);
    session.detach();
  });

  it("starts a pasted heading on a line of its own after the words typed", async () => {
    const { session, element } = await attach({
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Start", format: 0 }],
          },
        ],
      },
    });
    session.focus(5);
    await settle();

    await paste(element, GOOGLE_DOCS);

    expect(outline(session).slice(0, 2)).toEqual([
      "p: Start",
      "h1: Privacy policy",
    ]);
    session.detach();
  });

  it("splits the words around a heading pasted in their middle", async () => {
    const { session, element } = await attach({
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Before after", format: 0 }],
          },
        ],
      },
    });
    session.focus(7);
    await settle();

    await paste(element, {
      "text/html": "<h2>Title</h2>",
      "text/plain": "Title",
    });

    expect(outline(session)).toEqual(["p: Before ", "h2: Title", "p: after"]);
    session.detach();
  });

  it("pastes a heading's words at a list item's end, keeping the list in place", async () => {
    const item = (text: string) => ({
      type: "listitem",
      children: [{ type: "text", text, format: 0 }],
    });
    const { session, element } = await attach({
      root: {
        type: "root",
        children: [
          {
            type: "list",
            listType: "bullet",
            tag: "ul",
            children: [item("One"), item("Two")],
          },
        ],
      },
    });
    session.focus(6);
    await settle();

    await paste(element, {
      "text/html": "<h2>Title</h2>",
      "text/plain": "Title",
    });

    // The list stays first with its items in order, and the pasted words
    // join the item at the caret: a list item holds words, not a heading.
    expect(outline(session)).toEqual(["bullet:", "  - One", "  - TwoTitle"]);
    session.detach();
  });

  it("keeps a pasted run inside the line the caret is in", async () => {
    // Words copied from within a line come as inline HTML: they join the
    // author's line rather than starting a paragraph of their own.
    const { session, element } = await attach({
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Hello ", format: 0 }],
          },
        ],
      },
    });
    session.focus(6);
    await settle();

    await paste(element, {
      "text/html":
        '<meta charset="utf-8"><span style="color: rgb(220, 38, 38); font-size: 24px;"><b>big</b> and <i>red</i></span>',
      "text/plain": "big and red",
    });

    expect(outline(session)).toEqual(["p: Hello **big** and *red*"]);
    expect(looks(session)).toEqual([]);
    session.detach();
  });
});

/** Every word of a node and its children, in order. */
function wordsOf(node: Json): string {
  if (typeof node.text === "string") return node.text;
  return kidsOf(node).map(wordsOf).join(" ");
}

/**
 * A restriction to one paragraph, as a Text's is: a value of more than one
 * paragraph becomes one paragraph of its words, and says so.
 */
function oneParagraph(value: unknown): { value: unknown; dropped: boolean } {
  const blocks = kidsOf((value as { root: Json }).root);
  const plain = blocks.length <= 1 && blocks.every(b => b.type === "paragraph");
  if (plain) return { value, dropped: false };
  const text = blocks.map(wordsOf).join(" ");
  return {
    value: {
      root: {
        type: "root",
        children: [
          { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
        ],
      },
    },
    dropped: true,
  };
}

describe("a paste into a passage held to one paragraph", () => {
  it("offers headings and lists to the host, which may take the whole passage", async () => {
    const takeBlocks = vi.fn(() => true);
    const onDropped = vi.fn();
    const { session, element } = await attach(EMPTY, {
      paragraph: { restrict: oneParagraph, onDropped, takeBlocks },
    });
    session.focus(0);
    await settle();

    await paste(element, GOOGLE_DOCS);

    expect(takeBlocks).toHaveBeenCalled();
    const [offered] = takeBlocks.mock.calls.at(-1) as unknown as [
      { root: Json },
    ];
    expect(kidsOf(offered.root).map(block => block.type)).toContain("heading");
    expect(kidsOf(offered.root).map(block => block.type)).toContain("list");
    // Taken, so not restricted to its words, and nothing said was lost.
    expect(onDropped).not.toHaveBeenCalled();
    expect(outline(session)[0]).toBe("h1: Privacy policy");
    session.detach();
  });

  it("restricts the paste as before when the host does not take it", async () => {
    const onDropped = vi.fn();
    const restrict = vi.fn(oneParagraph);
    const { session, element } = await attach(EMPTY, {
      paragraph: {
        restrict,
        onDropped,
        takeBlocks: () => false,
      },
    });
    session.focus(0);
    await settle();

    await paste(element, GOOGLE_DOCS);

    expect(onDropped).toHaveBeenCalled();
    session.detach();
  });

  it("keeps a styled run's bold and italic, and loses nothing worth saying", async () => {
    const onDropped = vi.fn();
    const { session, element } = await attach(EMPTY, {
      paragraph: { restrict: oneParagraph, onDropped },
    });
    session.focus(0);
    await settle();

    await paste(element, {
      "text/html":
        '<span style="color: red; font-family: Georgia; text-decoration: underline;"><b>Bold</b> and <i>italic</i></span>',
      "text/plain": "Bold and italic",
    });

    expect(outline(session)).toEqual(["p: **Bold** and *italic*"]);
    expect(looks(session)).toEqual([]);
    expect(onDropped).not.toHaveBeenCalled();
    session.detach();
  });
});

/** The stored passage's runs of words, each with its own state. */
function statesOf(session: InlineRichTextSession): [unknown, unknown][] {
  const found: [unknown, unknown][] = [];
  const stack: Json[] = [(session.read() as { root: Json }).root];
  while (stack.length > 0) {
    const node = stack.shift();
    if (node === undefined) continue;
    if (typeof node.text === "string") found.push([node.text, node.$]);
    stack.unshift(...kidsOf(node));
  }
  return found;
}

describe("a paste of words wearing a word style", () => {
  const MARKED = {
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Grow ", format: 0 },
            {
              type: "text",
              text: "your",
              format: 0,
              $: { wordStyle: "accent" },
            },
          ],
        },
      ],
    },
  };

  it("keeps the style on a copy made in this editor", async () => {
    const source = await attach(MARKED);
    source.session.focus(0);
    await settle();
    const walker = document.createTreeWalker(source.element, 4);
    const texts: Node[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
      texts.push(node);
    const range = document.createRange();
    range.setStart(texts[0] as Node, 0);
    range.setEnd(texts[1] as Node, 4);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await settle();
    const clipboard = copy(source.element);
    expect(Object.keys(clipboard)).toContain("application/x-lexical-editor");
    source.session.detach();
    source.element.remove();

    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();
    await paste(element, clipboard);

    expect(statesOf(session)).toEqual([
      ["Grow ", undefined],
      ["your", { wordStyle: "accent" }],
    ]);
    session.detach();
  });

  it("drops a style named by content from outside the editor", async () => {
    const { session, element } = await attach(EMPTY);
    session.focus(0);
    await settle();
    // Another Lexical editor's copy, and the published page's own markup:
    // neither is this editor's, so the words come as words alone.
    await paste(element, {
      "application/x-lexical-editor": JSON.stringify({
        namespace: "another-editor",
        nodes: [
          {
            type: "text",
            text: "your",
            format: 0,
            detail: 0,
            mode: "normal",
            style: "",
            version: 1,
            $: { wordStyle: "accent" },
          },
        ],
      }),
      "text/html": '<span class="nx-w-accent">your</span>',
      "text/plain": "your",
    });

    expect(statesOf(session)).toEqual([["your", undefined]]);
    session.detach();
  });
});
