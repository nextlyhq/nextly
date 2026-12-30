/**
 * A word style on the selected words, on the real shared editor: what the
 * verb stores (the style's id in the text node's own state, on the selected
 * characters only), what the selection says, and the class the host draws
 * the marked words with while they are edited.
 *
 * @module lib/rich-text/inline-editor-word-style.test
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  loadInlineRichTextEditor,
  type InlineAttachOptions,
  type InlineRichTextSession,
} from "../inline-editor";
import { INLINE_WORD_STYLE_KEY } from "../inline-word-style";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

const words = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "text",
  text,
  format: 0,
  ...extra,
});

const passage = (...children: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

/** The host's drawing: each id as a class of its own, as the builder draws. */
const DRAWN: InlineAttachOptions = {
  wordStyles: { classOf: id => `nx-w-${id}` },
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

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** Select characters `from` to `to` of the passage's first text. */
function select(element: HTMLElement, from: number, to: number): void {
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const text = walker.nextNode();
  if (text === null) throw new Error("the passage drew no text");
  const range = element.ownerDocument.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const selection = element.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  element.ownerDocument.dispatchEvent(new Event("selectionchange"));
}

/** Select every word of the passage, from its first text to its last. */
function selectAll(element: HTMLElement): void {
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const texts: Node[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    texts.push(node);
  const first = texts[0];
  const last = texts.at(-1);
  if (first === undefined || last === undefined)
    throw new Error("the passage drew no text");
  const range = element.ownerDocument.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.textContent?.length ?? 0);
  const selection = element.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  element.ownerDocument.dispatchEvent(new Event("selectionchange"));
}

/** Select from character `from[1]` of text `from[0]` to `to[1]` of text `to[0]`. */
function selectAcross(
  element: HTMLElement,
  from: readonly [number, number],
  to: readonly [number, number]
): void {
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const texts: Node[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    texts.push(node);
  const start = texts[from[0]];
  const end = texts[to[0]];
  if (start === undefined || end === undefined)
    throw new Error("the passage drew too few texts");
  const range = element.ownerDocument.createRange();
  range.setStart(start, from[1]);
  range.setEnd(end, to[1]);
  const selection = element.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  element.ownerDocument.dispatchEvent(new Event("selectionchange"));
}

/** The stored passage's first paragraph's runs. */
function runsOf(session: InlineRichTextSession): Record<string, unknown>[] {
  const read = session.read() as {
    root: { children: { children: Record<string, unknown>[] }[] };
  };
  return read.root.children[0]?.children ?? [];
}

describe("a word style on the selected words", () => {
  it("stores the style's id on the selected characters only", async () => {
    const { session, element } = await attach(
      passage(words("Grow your business"))
    );
    session.focus(0);
    await settle();
    select(element, 5, 9);
    session.wordStyle("accent");
    const runs = runsOf(session);
    expect(runs.map(run => [run.text, run.$])).toEqual([
      ["Grow ", undefined],
      ["your", { wordStyle: "accent" }],
      [" business", undefined],
    ]);
    expect(session.selection()?.wordStyles).toEqual(["accent"]);
    session.detach();
  });

  it("takes the style off with none, joining the words again", async () => {
    const { session, element } = await attach(
      passage(words("Grow "), words("your", { $: { wordStyle: "accent" } }))
    );
    session.focus(0);
    await settle();
    selectAll(element);
    await settle();
    expect(session.selection()?.wordStyles).toEqual([null, "accent"]);
    session.wordStyle(null);
    expect(runsOf(session).map(run => [run.text, run.$])).toEqual([
      ["Grow your", undefined],
    ]);
    expect(session.selection()?.wordStyles).toEqual([null]);
    session.detach();
  });

  it("takes the style off the selected words with Clear formatting, keeping it on the rest", async () => {
    const { session, element } = await attach(
      passage(
        words("Grow "),
        words("your", { $: { wordStyle: "accent" } }),
        words(" and "),
        words("keep", { $: { wordStyle: "accent" } })
      )
    );
    session.focus(0);
    await settle();
    // "Grow your" and the start of " and ": the second marked word is outside.
    selectAcross(element, [0, 0], [2, 2]);
    await settle();
    session.clearFormatting();
    expect(runsOf(session).map(run => [run.text, run.$])).toEqual([
      ["Grow your and ", undefined],
      ["keep", { wordStyle: "accent" }],
    ]);
    session.detach();
  });

  it("names no style for runs the selection only touches at their edge", async () => {
    const { session, element } = await attach(
      passage(
        words("Grow "),
        words("your", { $: { wordStyle: "accent" } }),
        words(" business")
      )
    );
    session.focus(0);
    await settle();
    // From the very end of "Grow " to the very start of " business": only
    // the marked word's characters are selected.
    selectAcross(element, [0, 5], [2, 0]);
    await settle();
    expect(session.selection()?.wordStyles).toEqual(["accent"]);
    session.detach();
  });

  it("changes nothing for a caret alone", async () => {
    const { session } = await attach(passage(words("Hello")));
    session.focus(2);
    await settle();
    session.wordStyle("accent");
    expect(runsOf(session).map(run => run.$)).toEqual([undefined]);
    session.detach();
  });

  it("draws the marked words with the host's class while they are edited", async () => {
    const { session, element } = await attach(
      passage(
        words("Hi "),
        words("there", { $: { wordStyle: "small-print" } })
      ),
      DRAWN
    );
    expect(element.querySelectorAll(".nx-w-small-print")).toHaveLength(1);
    expect(element.querySelector(".nx-w-small-print")?.textContent).toBe(
      "there"
    );
    session.focus(0);
    await settle();
    select(element, 0, 2);
    session.wordStyle("accent");
    expect(element.querySelector(".nx-w-accent")?.textContent).toBe("Hi");
    session.wordStyle(null);
    expect(element.querySelector(".nx-w-accent")).toBeNull();
    session.detach();
  });

  it("nests bold marked words inside the class's element, as the page draws them", async () => {
    const { session, element } = await attach(
      passage(
        words("Bold ", { format: 1 }),
        words("plain", { $: { wordStyle: "accent" } }),
        words(" heavy", { format: 1, $: { wordStyle: "accent" } })
      ),
      DRAWN
    );
    // The page's `<span class="nx-w-accent"><strong>`: the class's own
    // weight, or an override of it, is what the bold words draw bolder than.
    const heavy = [...element.querySelectorAll(".nx-w-accent")].find(
      found => found.textContent === " heavy"
    );
    expect(heavy?.tagName).toBe("SPAN");
    expect(heavy?.firstElementChild?.tagName).toBe("STRONG");
    expect(element.querySelector("strong.nx-w-accent")).toBeNull();
    // Unmarked bold words stay as Lexical draws them.
    expect(element.querySelector("strong")?.textContent).toBe("Bold ");
    session.focus(0);
    await settle();
    // Marking and unmarking bold words moves them in and out of the element.
    select(element, 0, 4);
    session.wordStyle("accent");
    await settle();
    const bold = [...element.querySelectorAll(".nx-w-accent")].find(
      found => found.textContent === "Bold"
    );
    expect(bold?.firstElementChild?.tagName).toBe("STRONG");
    expect(element.querySelector("strong.nx-w-accent")).toBeNull();
    selectAll(element);
    session.wordStyle(null);
    await settle();
    expect(element.querySelector(".nx-w-accent")).toBeNull();
    expect(element.textContent).toBe("Bold plain heavy");
    expect(runsOf(session).map(run => [run.text, run.format, run.$])).toEqual([
      ["Bold ", 1, undefined],
      ["plain", 0, undefined],
      [" heavy", 1, undefined],
    ]);
    session.detach();
  });

  it("draws a marked code token with the host's class, from the first frame", async () => {
    const { session, element } = await attach(
      {
        root: {
          type: "root",
          children: [
            {
              type: "code",
              language: "javascript",
              children: [
                {
                  type: "code-highlight",
                  text: "const",
                  highlightType: "keyword",
                  $: { wordStyle: "accent" },
                },
              ],
            },
          ],
        },
      },
      DRAWN
    );
    await settle();
    expect(element.querySelector(".nx-w-accent")?.textContent).toBe("const");
    session.detach();
  });

  it("keeps the mark, drawn plain, for a host that draws no word styles", async () => {
    const { session, element } = await attach(
      passage(words("there", { $: { wordStyle: "accent" } }))
    );
    expect(element.querySelector("[class*='nx-w-']")).toBeNull();
    expect(runsOf(session)[0]?.$).toEqual({ wordStyle: "accent" });
    session.detach();
  });
});

describe("the word style's key", () => {
  it("is the stored format's own key in the blocks engine", () => {
    const engine = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../blocks-engine/src/rich-text-word-style.ts"
    );
    const source = readFileSync(engine, "utf8");
    expect(source).toContain(
      `export const WORD_STYLE_STATE_KEY = "${INLINE_WORD_STYLE_KEY}";`
    );
  });
});
