/**
 * The shared inline editor draws a passage being edited as the published page
 * draws it, in a document that carries none of the admin's styles (the canvas
 * frame's): words both bold and italic show both, and a list or a quote is
 * the bare element the page's own styles draw. Its list and quote verbs apply
 * at once to every selected line and, pressed again, take it off. And
 * "Clear formatting" takes every word format off the selected words only,
 * leaving links and the words around them as they were.
 *
 * @module lib/rich-text/inline-editor-formats.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  loadInlineRichTextEditor,
  type InlineRichTextSession,
} from "../inline-editor";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const words = (text: string, format = 0, style = "") => ({
  type: "text",
  text,
  format,
  style,
});

const passage = (...blocks: unknown[]) => ({
  root: { type: "root", children: blocks },
});

const paragraph = (...children: unknown[]) => ({
  type: "paragraph",
  children,
});

async function attach(
  value: unknown
): Promise<{ session: InlineRichTextSession; element: HTMLElement }> {
  const editor = await loadInlineRichTextEditor();
  const element = document.createElement("div");
  document.body.append(element);
  const attachment = editor.attach(element, value);
  if (attachment.status === "refused")
    throw new Error(`the editor refused this passage: ${attachment.reason}`);
  return { session: attachment.session, element };
}

/** Let the editor's queued updates land, as the caret placed by `focus`. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** The passage's drawn text nodes, in reading order. */
function textNodes(element: HTMLElement): Text[] {
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const found: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    found.push(node as Text);
  return found;
}

/**
 * Select from character `from` of drawn text node `first` to character `to`
 * of drawn text node `last`, as an author dragging over them does.
 */
function selectBetween(
  element: HTMLElement,
  first: number,
  from: number,
  last: number,
  to: number
): void {
  const texts = textNodes(element);
  const start = texts[first];
  const end = texts[last];
  if (start === undefined || end === undefined)
    throw new Error("the passage drew fewer texts than asked for");
  const range = element.ownerDocument.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  const selection = element.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  element.ownerDocument.dispatchEvent(new Event("selectionchange"));
}

/** The stored passage's top-level blocks. */
function blocksOf(session: InlineRichTextSession): Record<string, unknown>[] {
  const read = session.read() as {
    root: { children: Record<string, unknown>[] };
  };
  return read.root.children;
}

/** The stored texts of the passage's first block. */
function textsOf(session: InlineRichTextSession): Record<string, unknown>[] {
  return blocksOf(session)[0]?.children as Record<string, unknown>[];
}

/** The element the editor draws the text `text` in. */
function drawnAround(element: HTMLElement, text: string): HTMLElement {
  const node = textNodes(element).find(each => each.data === text);
  const parent = node?.parentElement;
  if (parent == null) throw new Error(`"${text}" is not drawn`);
  return parent;
}

describe("words both bold and italic", () => {
  for (const order of [
    ["italic", "bold"],
    ["bold", "italic"],
  ] as const) {
    it(`stay both, pressed ${order.join(" then ")}, and are drawn both`, async () => {
      const { session, element } = await attach(
        passage(paragraph(words("Hello world")))
      );
      session.focus(0);
      await settle();
      selectBetween(element, 0, 0, 0, 5);
      for (const mark of order) session.format(mark);
      expect(textsOf(session)[0]).toMatchObject({ text: "Hello", format: 3 });
      expect(session.selection()).toMatchObject({ bold: true, italic: true });
      // The page draws `<strong><em>`; the editor one `<strong>`. In a page
      // with none of the admin's styles it must still be drawn italic.
      const drawn = drawnAround(element, "Hello");
      expect(drawn.closest("strong")).not.toBeNull();
      const italic = [drawn, ...ancestorsUpTo(drawn, element)].some(
        each =>
          each.tagName === "EM" || getComputedStyle(each).fontStyle === "italic"
      );
      expect(italic).toBe(true);
      session.detach();
    });
  }
});

/** The elements between `from` and `root`, `root` left out. */
function ancestorsUpTo(from: HTMLElement, root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (
    let at = from.parentElement;
    at !== null && at !== root;
    at = at.parentElement
  )
    found.push(at);
  return found;
}

describe("lists and quotes on the selected lines", () => {
  it("makes every selected line an item of one list at once, drawn as the page draws one, and takes it off again", async () => {
    for (const [kind, tag] of [
      ["bullet", "UL"],
      ["number", "OL"],
    ] as const) {
      const { session, element } = await attach(
        passage(paragraph(words("One")), paragraph(words("Two")))
      );
      session.focus(0);
      await settle();
      selectBetween(element, 0, 0, 1, 3);
      session.block(kind);
      expect(blocksOf(session)).toHaveLength(1);
      expect(blocksOf(session)[0]).toMatchObject({
        type: "list",
        listType: kind,
        children: [
          { type: "listitem", children: [{ text: "One" }] },
          { type: "listitem", children: [{ text: "Two" }] },
        ],
      });
      const list = element.firstElementChild as HTMLElement;
      expect(list.tagName).toBe(tag);
      expect(list.querySelectorAll("li")).toHaveLength(2);
      // Bare, as the page draws it, so the page's own styles draw it.
      expect(list.getAttribute("class")).toBeNull();
      session.block(kind);
      expect(blocksOf(session).map(block => block.type)).toEqual([
        "paragraph",
        "paragraph",
      ]);
      session.detach();
      element.remove();
    }
  });

  it("makes every selected line a quote at once, drawn as the page draws one, and takes it off again", async () => {
    const { session, element } = await attach(
      passage(paragraph(words("One")), paragraph(words("Two")))
    );
    session.focus(0);
    await settle();
    selectBetween(element, 0, 0, 1, 3);
    session.block("quote");
    expect(blocksOf(session).map(block => block.type)).toEqual([
      "quote",
      "quote",
    ]);
    const quotes = element.querySelectorAll("blockquote");
    expect(quotes).toHaveLength(2);
    for (const quote of quotes) expect(quote.getAttribute("class")).toBeNull();
    session.block("quote");
    expect(blocksOf(session).map(block => block.type)).toEqual([
      "paragraph",
      "paragraph",
    ]);
    session.detach();
  });
});

describe("Clear formatting", () => {
  /** Bold, italic, underline, strikethrough and code: format bits 1 to 16. */
  const EVERY_MARK = 1 | 2 | 4 | 8 | 16;
  const WORD_STYLE = "color: red; background-color: yellow; font-size: 20px;";

  it("takes every word format off the selected words, and only them", async () => {
    const { session, element } = await attach(
      passage(
        paragraph(words("Hello", EVERY_MARK, WORD_STYLE), words(" world", 1))
      )
    );
    session.focus(0);
    await settle();
    // "llo wo": from inside the first text to inside the second.
    selectBetween(element, 0, 2, 1, 3);
    session.clearFormatting();
    const texts = textsOf(session);
    expect(texts.map(text => text.text)).toEqual(["He", "llo wo", "rld"]);
    expect(texts[0]).toMatchObject({ format: EVERY_MARK });
    expect(String(texts[0]?.style)).toContain("color: red");
    expect(texts[1]).toMatchObject({ format: 0, style: "" });
    expect(texts[2]).toMatchObject({ format: 1 });
    expect(session.selection()).toMatchObject({ bold: false, italic: false });
    session.detach();
  });

  it("leaves a link on the words it clears", async () => {
    const { session, element } = await attach(
      passage(
        paragraph({
          type: "link",
          url: "https://example.com/",
          children: [words("Linked", 1)],
        })
      )
    );
    session.focus(0);
    await settle();
    selectBetween(element, 0, 0, 0, 6);
    session.clearFormatting();
    expect(textsOf(session)[0]).toMatchObject({
      type: "link",
      url: "https://example.com/",
      children: [{ text: "Linked", format: 0 }],
    });
    session.detach();
  });

  it("adds nothing to what is stored", async () => {
    const { session, element } = await attach(
      passage(paragraph(words("Bold", 1)))
    );
    session.focus(0);
    await settle();
    selectBetween(element, 0, 0, 0, 4);
    const before = Object.keys(textsOf(session)[0] ?? {}).sort();
    session.clearFormatting();
    expect(Object.keys(textsOf(session)[0] ?? {}).sort()).toEqual(before);
    session.detach();
  });
});
