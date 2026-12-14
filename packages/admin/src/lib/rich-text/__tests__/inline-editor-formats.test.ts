/**
 * The shared inline editor's word formats, as the page builder's canvas draws
 * and clears them: words both bold and italic are drawn with a class the
 * canvas draws italic from (the editor puts both on one `<strong>`, with no
 * `<em>`), lists and quotes are drawn with no classes of the admin's own (so
 * the page's own styles draw them, in the canvas as on the published page),
 * and Clear formatting takes every word format off the selected words and
 * nothing else.
 *
 * Run on the real editor; what is stored is read back in the shape the page
 * saves.
 *
 * @module lib/rich-text/inline-editor-formats.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  loadInlineRichTextEditor,
  type InlineAttachOptions,
  type InlineRichTextSession,
} from "../inline-editor";

// Each case's passage and selection go with it, so a later case's editor is
// not handed a selection left in an earlier case's element.
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

/** The class the canvas draws italic from, on words bold as well. */
const ITALIC_CLASS = "nx-rich-text-italic";

const run = (text: string, format = 0, style = "") => ({
  type: "text",
  text,
  format,
  style,
});

const passage = (...blocks: unknown[]) => ({
  root: { type: "root", children: blocks },
});

const paragraph = (...runs: unknown[]) => ({
  type: "paragraph",
  children: runs,
});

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

/** Let the editor's queued updates land, as an author's own selection would. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * Select characters `start` to `end` of the passage's text, counted across
 * its drawn text nodes, as an author dragging over them does: the DOM's
 * selection, then the `selectionchange` the editor reads it from.
 */
function select(element: HTMLElement, start: number, end: number): void {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, 4);
  const range = doc.createRange();
  let seen = 0;
  let placedStart = false;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const size = node.textContent?.length ?? 0;
    if (!placedStart && start <= seen + size) {
      range.setStart(node, start - seen);
      placedStart = true;
    }
    if (end <= seen + size) {
      range.setEnd(node, end - seen);
      break;
    }
    seen += size;
  }
  const selection = doc.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  doc.dispatchEvent(new Event("selectionchange"));
}

/** Each stored character with the format bits and style of its run. */
function charactersOf(
  session: InlineRichTextSession
): { char: string; format: number; style: string; linked: boolean }[] {
  const out: {
    char: string;
    format: number;
    style: string;
    linked: boolean;
  }[] = [];
  const walk = (node: Record<string, unknown>, linked: boolean): void => {
    if (typeof node.text === "string") {
      for (const char of node.text)
        out.push({
          char,
          format: typeof node.format === "number" ? node.format : 0,
          style: typeof node.style === "string" ? node.style : "",
          linked,
        });
      return;
    }
    const kids = Array.isArray(node.children)
      ? (node.children as Record<string, unknown>[])
      : [];
    for (const kid of kids) walk(kid, linked || node.type === "link");
  };
  walk((session.read() as { root: Record<string, unknown> }).root, false);
  return out;
}

describe("words both bold and italic", () => {
  it("are drawn with the class the canvas draws italic from", async () => {
    const { session, element } = await attach(
      passage(paragraph(run("Both", 3)))
    );
    const strong = element.querySelector("strong");
    expect(strong?.textContent).toBe("Both");
    // One element for both: the editor draws no <em> inside the <strong>.
    expect(element.querySelector("em")).toBeNull();
    expect(strong?.classList.contains(ITALIC_CLASS)).toBe(true);
    session.detach();
  });

  for (const [first, second] of [
    ["italic", "bold"],
    ["bold", "italic"],
  ] as const) {
    it(`stay both when ${first} is pressed and then ${second}, and the selection says both`, async () => {
      const { session, element } = await attach(
        passage(paragraph(run("Hello world")))
      );
      session.focus(0);
      await settle();
      select(element, 0, 5);
      session.format(first);
      session.format(second);
      const chars = charactersOf(session);
      expect(chars.slice(0, 5).map(each => each.format)).toEqual(
        Array(5).fill(3)
      );
      expect(chars[5]?.format).toBe(0);
      expect(session.selection()).toMatchObject({ bold: true, italic: true });
      expect(
        element.querySelector("strong")?.classList.contains(ITALIC_CLASS)
      ).toBe(true);
      session.detach();
    });
  }
});

describe("lists and quotes", () => {
  it("are drawn with no classes of the editor's own, so the page's styles draw them", async () => {
    const { session, element } = await attach(
      passage(
        {
          type: "list",
          listType: "bullet",
          start: 1,
          tag: "ul",
          children: [{ type: "listitem", value: 1, children: [run("One")] }],
        },
        {
          type: "list",
          listType: "number",
          start: 1,
          tag: "ol",
          children: [{ type: "listitem", value: 1, children: [run("Two")] }],
        },
        { type: "quote", children: [run("Said")] }
      )
    );
    for (const selector of ["ul", "ol", "li", "blockquote"]) {
      const drawn = element.querySelector(selector);
      expect(drawn, selector).not.toBeNull();
      expect(drawn?.classList.length, selector).toBe(0);
    }
    session.detach();
  });
});

describe("a nested list", () => {
  it("draws the item holding it with the class the canvas hides its marker by", async () => {
    const { session, element } = await attach(
      passage({
        type: "list",
        listType: "bullet",
        start: 1,
        tag: "ul",
        children: [
          { type: "listitem", value: 1, children: [run("Top")] },
          {
            type: "listitem",
            value: 2,
            children: [
              {
                type: "list",
                listType: "bullet",
                start: 1,
                tag: "ul",
                children: [
                  { type: "listitem", value: 1, children: [run("Inner")] },
                ],
              },
            ],
          },
        ],
      })
    );
    const holder = element.querySelector("li:has(> ul)");
    expect(holder).not.toBeNull();
    expect(holder?.classList.contains("nx-rich-text-nested-item")).toBe(true);
    // An item with words of its own carries none.
    const top = element.querySelector("li");
    expect(top?.textContent).toBe("Top");
    expect(top?.classList.length).toBe(0);
    session.detach();
  });
});

describe("Clear formatting", () => {
  it("takes every word format and style off the selected words, and only them", async () => {
    const { session, element } = await attach(
      passage(
        paragraph(
          run("Hello", 3),
          run(" big", 8 | 4, "color: red;"),
          run(" world", 1)
        )
      )
    );
    session.focus(0);
    await settle();
    // "Hello big": the bold italic word and the underlined, struck, red one.
    select(element, 0, 9);
    session.clearFormatting();
    const chars = charactersOf(session);
    expect(chars.map(each => each.char).join("")).toBe("Hello big world");
    for (const each of chars.slice(0, 9)) {
      expect(each).toMatchObject({ format: 0, style: "" });
    }
    // The words outside the selection keep theirs.
    for (const each of chars.slice(9)) expect(each.format).toBe(1);
    expect(session.selection()).toMatchObject({ bold: false, italic: false });
    session.detach();
  });

  it("clears part of a word, leaving the rest of it formatted", async () => {
    const { session, element } = await attach(
      passage(paragraph(run("Hello", 1)))
    );
    session.focus(0);
    await settle();
    select(element, 1, 4);
    session.clearFormatting();
    expect(charactersOf(session).map(each => each.format)).toEqual([
      1, 0, 0, 0, 1,
    ]);
    session.detach();
  });

  it("keeps a link, taking only the formats off its words", async () => {
    const { session, element } = await attach(
      passage(
        paragraph(run("See "), {
          type: "link",
          url: "https://example.com/",
          children: [run("our site", 1)],
        })
      )
    );
    session.focus(0);
    await settle();
    select(element, 0, 12);
    session.clearFormatting();
    const chars = charactersOf(session);
    expect(chars.every(each => each.format === 0)).toBe(true);
    expect(chars.slice(4).every(each => each.linked)).toBe(true);
    session.detach();
  });

  it("with only a caret, leaves the words and clears what is typed next", async () => {
    const { session } = await attach(passage(paragraph(run("Bold", 1))));
    session.focus(4);
    await settle();
    expect(session.selection()?.bold).toBe(true);
    session.clearFormatting();
    expect(session.selection()?.bold).toBe(false);
    expect(charactersOf(session).every(each => each.format === 1)).toBe(true);
    session.detach();
  });

  it("clears a passage held to one paragraph too", async () => {
    const { session, element } = await attach(
      passage(paragraph(run("Hello", 3))),
      { paragraph: { restrict: value => ({ value, dropped: false }) } }
    );
    session.focus(0);
    await settle();
    select(element, 0, 5);
    session.clearFormatting();
    expect(charactersOf(session).every(each => each.format === 0)).toBe(true);
    session.detach();
  });

  it("does nothing once the session has been superseded", async () => {
    const first = await attach(passage(paragraph(run("Hello", 1))));
    first.session.focus(0);
    await settle();
    select(first.element, 0, 5);
    const second = await attach(passage(paragraph(run("Other", 1))));
    // Words selected in the live passage, which a stale call must not reach.
    second.session.focus(0);
    await settle();
    select(second.element, 0, 5);
    first.session.clearFormatting();
    expect(charactersOf(second.session).every(each => each.format === 1)).toBe(
      true
    );
    second.session.detach();
  });
});
