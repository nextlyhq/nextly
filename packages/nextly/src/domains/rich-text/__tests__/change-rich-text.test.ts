/**
 * Changing a stored rich text through its Markdown: what a change does not
 * touch stays the stored node, what Markdown does not say is carried over or
 * named as lost, and a change that would do more than it says is refused.
 *
 * Every stored document here is frozen, so a change that wrote into it would
 * throw.
 */
import {
  type RichTextNode,
  type RichTextValue,
  TEXT_FORMAT,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { deepFrozen } from "../../../shared/lib/__tests__/deep-frozen";
import { EVERY_NODE } from "../../../shared/lib/__tests__/rich-text-html.fixture";
import {
  createMarkdownBudget,
  MARKDOWN_LIMITS,
} from "../../../shared/lib/rich-text-from-markdown-parse";
import { convertRichTextToMarkdown } from "../../../shared/lib/rich-text-markdown";
import {
  type ChangeOptions,
  editRichText,
  MAX_EDITS,
  replaceRichText,
  type RichTextChange,
} from "../change-rich-text";

type Fields = Record<string, unknown>;

const node = (type: string, children: unknown[], fields: Fields = {}) =>
  ({ type, version: 1, ...fields, children }) as unknown as RichTextNode;
const text = (value: string, fields: Fields = {}) =>
  ({
    type: "text",
    version: 1,
    text: value,
    format: 0,
    style: "",
    mode: "normal",
    detail: 0,
    ...fields,
  }) as unknown as RichTextNode;
const red = (value: string) => text(value, { style: "color: red" });
const paragraph = (children: unknown[], fields: Fields = {}) =>
  node("paragraph", children, { format: "", ...fields });
const document = (...children: unknown[]): RichTextValue =>
  deepFrozen({
    root: { type: "root", version: 1, direction: "ltr", children },
  }) as unknown as RichTextValue;
const video = {
  type: "video",
  provider: "vimeo",
  videoId: "1",
  caption: "Launch film",
};

type Made = Extract<RichTextChange, { ok: true }>;

function made(change: RichTextChange): Made {
  if (!change.ok) throw new Error(JSON.stringify(change.problems));
  return change;
}

const childrenOf = (change: RichTextChange): RichTextNode[] =>
  made(change).value.root.children;

function codesOf(change: RichTextChange): string[] {
  return change.ok
    ? ["made"]
    : change.problems.map(({ line, code }) =>
        line === undefined ? code : `${line} ${code}`
      );
}

const edit = (
  stored: RichTextValue,
  find: string,
  replace: string,
  options?: ChangeOptions
) => editRichText(stored, [{ find, replace }], options);

/** A text with a typo, a video, and a centred paragraph with red words. */
const LAUNCH = document(
  paragraph([text("Our launch is on Munday.")]),
  paragraph([video]),
  paragraph([text("Come and "), red("see us"), text(".")], {
    format: "center",
  })
);
const VIDEO_LINE =
  '<nextly-block number="1" kind="video" text="Launch film" />';

describe("one part of a text", () => {
  it("changes its block and leaves the others the stored nodes", async () => {
    const change = await edit(LAUNCH, "Munday", "Monday");
    const [first, second, third] = childrenOf(change);
    expect(first).toMatchObject({
      type: "paragraph",
      children: [{ text: "Our launch is on Monday." }],
    });
    expect(second).toBe(LAUNCH.root.children[1]);
    expect(third).toBe(LAUNCH.root.children[2]);
    expect(change).toMatchObject({ isChanged: true, lost: [], removed: [] });
    expect(made(change).markdown).toBe(
      `Our launch is on Monday.\n\n${VIDEO_LINE}\n\nCome and see us.`
    );
  });

  it("keeps the settings of its paragraph and the looks of its other words", async () => {
    const change = await edit(LAUNCH, "Come and", "Come by and");
    expect(childrenOf(change)[2]).toMatchObject({
      format: "center",
      children: [
        { text: "Come by and ", style: "" },
        { text: "see us", style: "color: red" },
        { text: ".", style: "" },
      ],
    });
    expect(made(change).lost).toEqual([]);
  });

  it("keeps the document's own settings", async () => {
    const change = await edit(LAUNCH, "Munday", "Monday");
    expect(made(change).value.root).toMatchObject({ direction: "ltr" });
  });

  it("makes several edits in order, each on the text before it", async () => {
    const change = await editRichText(LAUNCH, [
      { find: "Munday", replace: "Monday" },
      { find: "on Monday", replace: "on Tuesday" },
      { find: "Come", replace: "Please come" },
      { find: "us.", replace: "us!" },
    ]);
    expect(childrenOf(change)[2]?.children).toMatchObject([
      { text: "Please come and ", style: "" },
      { text: "see us", style: "color: red" },
      { text: "!", style: "" },
    ]);
    expect(made(change).markdown).toBe(
      `Our launch is on Tuesday.\n\n${VIDEO_LINE}\n\nPlease come and see us!`
    );
  });

  it("can join two blocks, and take one apart", async () => {
    const stored = document(paragraph([text("a")]), paragraph([text("b")]));
    expect(made(await edit(stored, "a\n\nb", "a b")).markdown).toBe("a b");
    expect(made(await edit(stored, "\n\nb", " b")).markdown).toBe("a b");
    expect(made(await edit(stored, "a", "a\r\n\r\nc")).markdown).toBe(
      "a\n\nc\n\nb"
    );
  });

  it("is unchanged when nothing changes", async () => {
    expect(await edit(LAUNCH, "launch", "launch")).toMatchObject({
      isChanged: false,
    });
    const change = await editRichText(LAUNCH, []);
    expect(change).toMatchObject({ isChanged: false });
  });
});

describe("an edit that can't be made", () => {
  it("names the closest line when its words aren't there", async () => {
    const change = await edit(LAUNCH, "launch is on Monday", "x");
    expect(change).toEqual({
      ok: false,
      problems: [
        {
          code: "find",
          edit: 1,
          line: 1,
          message:
            'The text doesn\'t have "launch is on Monday". The closest line is: Our launch is on Munday.',
        },
      ],
    });
  });

  it("has no closest line when nothing is like it", async () => {
    for (const find of [
      "winter sale",
      "our shops start a winter sale in the week after the launch",
    ]) {
      expect(codesOf(await edit(LAUNCH, find, "x"))).toEqual(["find"]);
    }
  });

  it("is refused when its words stand there more than once", async () => {
    const stored = document(
      paragraph([text("a")]),
      paragraph([text("one two one")]),
      paragraph([text("one")])
    );
    const change = await edit(stored, "one", "x");
    expect(codesOf(change)).toEqual(["3 find"]);
    expect(change.ok || change.problems[0]?.message).toContain("3 times");
  });

  it("says how often they stand there, those that overlap included", async () => {
    const change = await edit(document(paragraph([text("aaaa")])), "aa", "x");
    expect(change).toMatchObject({
      problems: [{ message: expect.stringContaining("3 times") as unknown }],
    });
  });

  it("is refused when it looks for nothing", async () => {
    expect(codesOf(await edit(LAUNCH, "", "x"))).toEqual(["find"]);
  });

  it("stops the edits beside it, and is named by its number", async () => {
    const change = await editRichText(LAUNCH, [
      { find: "Munday", replace: "Monday" },
      { find: "Munday", replace: "Tuesday" },
    ]);
    expect(change).toMatchObject({
      ok: false,
      problems: [
        {
          edit: 2,
          message: expect.stringContaining(
            'An edit before this one changed "Munday"'
          ),
        },
      ],
    });
  });

  it.each([
    ["an open code fence", "Munday.", "Munday.\n\n```"],
    ["an open tag", "Our launch", "<br>\nOur launch\n<br>"],
  ])(
    "is refused when %s takes in what stands below",
    async (_n, find, replace) => {
      const change = await edit(LAUNCH, find, replace);
      expect(change.ok).toBe(false);
    }
  );

  it("is refused when its list would grow together with the next", async () => {
    const list = node("list", [node("listitem", [text("b")])], {
      listType: "bullet",
      start: 1,
    });
    const stored = document(paragraph([text("a")]), list);
    const change = await edit(stored, "a", "- a");
    expect(codesOf(change)).toEqual(["3 reach"]);
    expect(change.ok || change.problems[0]?.message).toContain('"- b"');
  });

  it("is refused for what Markdown can't store, with the line it is on", async () => {
    const change = await edit(LAUNCH, "see us", "[see us](javascript:a)");
    expect(codesOf(change)).toEqual(["5 address"]);
  });

  it("is refused where there is no text yet", async () => {
    for (const stored of [
      null,
      undefined,
      document(),
      document(paragraph([])),
    ]) {
      expect(codesOf(await editRichText(stored, []))).toEqual(["empty"]);
    }
  });

  it("is refused as soon as it makes the text too long, and named", async () => {
    const { characters } = MARKDOWN_LIMITS;
    const change = await editRichText(LAUNCH, [
      { find: "Munday", replace: "Monday" },
      { find: "Monday", replace: "a".repeat(characters) },
      { find: "not there", replace: "" },
    ]);
    expect(change).toMatchObject({
      ok: false,
      problems: [{ code: "limit", edit: 2 }],
    });
    expect(change.ok || change.problems[0]?.message).toContain("200,000");
  });

  it("takes what the edits hold off the call's budget", async () => {
    const budget = createMarkdownBudget();
    const text = convertRichTextToMarkdown(LAUNCH) ?? "";
    const one = { find: "Munday", replace: "Monday" };
    // Room for the text once, and for the twelve letters of one edit.
    budget.characters = text.length + 12;
    expect(codesOf(await editRichText(LAUNCH, [one], { budget }))).toEqual([
      "made",
    ]);
    expect(budget.characters).toBe(0);
    budget.characters = 11;
    const refusal = await editRichText(LAUNCH, [one], { budget });
    expect(codesOf(refusal)).toEqual(["limit"]);
    expect(refusal.ok || refusal.problems[0]?.message).toContain(
      "sent together"
    );
  });

  it("is refused beyond a number of edits", async () => {
    const edits = Array.from({ length: MAX_EDITS + 1 }, () => ({
      find: "a",
      replace: "a",
    }));
    expect(codesOf(await editRichText(LAUNCH, edits))).toEqual(["limit"]);
  });
});

describe("the whole text", () => {
  it("written as it is stays every stored node", async () => {
    for (const stored of [LAUNCH, deepFrozen(EVERY_NODE)]) {
      const markdown = convertRichTextToMarkdown(stored) ?? "";
      const change = await replaceRichText(stored, markdown);
      expect(change).toMatchObject({ isChanged: false, lost: [] });
      childrenOf(change).forEach((child, i) => {
        expect(child).toBe(stored.root.children[i]);
      });
    }
  });

  it("keeps a block with the same Markdown, however else it is read", async () => {
    const cell = node("tablecell", [
      paragraph([text("a"), { type: "linebreak" }]),
      paragraph([text(" b")]),
    ]);
    const stored = document(
      node("table", [node("tablerow", [{ ...cell, headerState: 1 }])])
    );
    const markdown = convertRichTextToMarkdown(stored) ?? "";
    const change = await replaceRichText(stored, `${markdown}\n\nc`);
    expect(childrenOf(change)[0]).toBe(stored.root.children[0]);
  });

  it("keeps each of several blocks that say the same, in their order", async () => {
    const plain = paragraph([text("Hello")]);
    const loud = paragraph([red("Hello")]);
    const centred = paragraph([text("Hello")], { format: "center" });
    const other = paragraph([text("Between")]);
    const rewrite = async (stored: RichTextValue, markdown: string) =>
      childrenOf(await replaceRichText(stored, markdown));

    const apart = document(loud, other, plain);
    const [first, middle, last] = await rewrite(apart, "Hello\n\nNew\n\nHello");
    expect(first).toBe(loud);
    expect(middle).toMatchObject({ children: [{ text: "New" }] });
    expect(last).toBe(plain);

    const together = document(plain, loud, centred);
    const more = await rewrite(together, "Hello\n\nHello\n\nHello\n\nHello");
    expect(more.slice(0, 3)).toEqual([plain, loud, centred]);
    // The fourth is new: a stored block is never used twice.
    expect(new Set(more).size).toBe(4);
    expect(more[3]).toMatchObject({ format: "" });

    // Nothing in the text says which of three alike went, so it is the last.
    const fewer = await rewrite(together, "Hello\n\nHello");
    expect(fewer[0]).toBe(plain);
    expect(fewer[1]).toBe(loud);
    // Words beside them do say it.
    const beside = document(plain, other, loud, centred);
    const kept = await rewrite(beside, "Between\n\nHello\n\nHello");
    expect(kept).toEqual([other, loud, centred]);
  });

  it("an edit says which of several alike it means", async () => {
    const stored = document(
      paragraph([text("Hello")]),
      paragraph([text("Between")]),
      paragraph([red("Hello")])
    );
    const change = await edit(stored, "Hello\n\nBetween", "Between");
    expect(childrenOf(change)[1]).toBe(stored.root.children[2]);
  });

  it("keeps a block that says the same, wherever it goes", async () => {
    const change = await replaceRichText(
      LAUNCH,
      `Come and see us.\n\nWe open on Monday.\n\n${VIDEO_LINE}`
    );
    const [first, second, third] = childrenOf(change);
    expect(first).toBe(LAUNCH.root.children[2]);
    expect(second).toMatchObject({
      children: [{ text: "We open on Monday." }],
    });
    expect(third).toBe(LAUNCH.root.children[1]);
  });

  it("starts a text where there is none", async () => {
    const change = await replaceRichText(null, "# a");
    expect(made(change).value.root).toMatchObject({
      type: "root",
      children: [{ type: "heading", tag: "h1" }],
    });
  });

  it("is refused where something else is stored", async () => {
    const stored = { root: { type: "paragraph", children: [] } };
    const change = await replaceRichText(
      stored as unknown as RichTextValue,
      "a"
    );
    expect(codesOf(change)).toEqual(["empty"]);
  });

  it("counts towards the bound of its call", async () => {
    const budget = createMarkdownBudget();
    budget.characters = 5;
    expect(codesOf(await replaceRichText(null, "12345", { budget }))).toEqual([
      "made",
    ]);
    expect(codesOf(await replaceRichText(null, "6", { budget }))).toEqual([
      "1 limit",
    ]);
    expect(MARKDOWN_LIMITS.callCharacters).toBeGreaterThan(5);
  });
});

describe("blocks Markdown can't hold", () => {
  const without = "Our launch is on Monday.\n\nCome and see us.";

  it("are not left out unless they are named", async () => {
    const change = await replaceRichText(LAUNCH, without);
    expect(codesOf(change)).toEqual(["placeholder"]);
    expect(change.ok || change.problems[0]?.message).toBe(
      `Block 1 (video, "Launch film") is missing. Put its line back, or name it for removal: ${VIDEO_LINE}`
    );
  });

  it("are removed when they are named, and the answer says so", async () => {
    const change = await replaceRichText(LAUNCH, without, {
      removeBlocks: [1],
    });
    expect(childrenOf(change)).toHaveLength(2);
    expect(made(change).removed).toEqual([
      { number: 1, kind: "video", words: "Launch film" },
    ]);
  });

  it("are not cut out by an edit either", async () => {
    expect(codesOf(await edit(LAUNCH, `\n\n${VIDEO_LINE}`, ""))).toEqual([
      "placeholder",
    ]);
    const change = await edit(LAUNCH, `\n\n${VIDEO_LINE}`, "", {
      removeBlocks: [1],
    });
    expect(childrenOf(change)).toHaveLength(2);
  });

  it("are not changed by an edit", async () => {
    expect(codesOf(await edit(LAUNCH, "Launch film", "A film"))).toEqual([
      "3 placeholder",
    ]);
  });

  it.each([
    ["is still in the text", 1, "is still in the text"],
    ["was never there", 7, "has no such block"],
  ])("can't be named for removal when one %s", async (_n, number, words) => {
    const change = await replaceRichText(
      LAUNCH,
      convertRichTextToMarkdown(LAUNCH) ?? "",
      { removeBlocks: [number] }
    );
    expect(codesOf(change)).toEqual(["placeholder"]);
    expect(change.ok || change.problems[0]?.message).toContain(words);
  });

  it("stay apart when two look the same", async () => {
    const other = { ...video, videoId: "2" };
    const stored = document(video, other);
    const markdown = convertRichTextToMarkdown(stored) ?? "";
    const change = await replaceRichText(
      stored,
      markdown.split("\n\n").reverse().join("\n\n")
    );
    expect(childrenOf(change)).toEqual([other, video]);
  });
});

describe("the looks of words", () => {
  const words = (...children: RichTextNode[]) => document(paragraph(children));

  it.each<[string, RichTextValue, string, string, Fields[], Fields[]]>([
    [
      "stay on words typed over those that had one look",
      words(text("a "), red("Munday"), text(" b")),
      "Munday",
      "Monday",
      [{ text: "a " }, { text: "Monday", style: "color: red" }, { text: " b" }],
      [],
    ],
    [
      "stay on words typed between two that have it",
      words(red("a c")),
      "a c",
      "a b c",
      [{ text: "a b c", style: "color: red" }],
      [],
    ],
    [
      "are lost, and named, on words that take the place of several looks",
      words(text("Come and "), red("see us"), text(" now")),
      "Come and see us",
      "Visit",
      [{ text: "Visit now", style: "" }],
      [{ formatting: "text colour", count: 1 }],
    ],
    [
      "are named each by its own name",
      words(
        text("a", { style: "font-size: 2em; background-color: red" }),
        text(" "),
        text("b", { style: "font-family: x; letter-spacing: 1px" }),
        text(" "),
        text("c", { format: TEXT_FORMAT.UPPERCASE }),
        text(" "),
        text("d", { $: { wordStyle: "accent" } })
      ),
      "a b c d",
      "x",
      [{ text: "x", style: "" }],
      [
        { formatting: "text size", count: 1 },
        { formatting: "background colour", count: 1 },
        { formatting: "font", count: 1 },
        { formatting: "text style", count: 1 },
        { formatting: "letter case", count: 1 },
        { formatting: "word style", count: 1 },
      ],
    ],
    [
      "are not named as lost with words that only went",
      words(text("a "), red("b"), text(" c")),
      "a b c",
      "a c",
      [{ text: "a c", style: "" }],
      [],
    ],
    [
      "stay when a format is put on their words",
      words(red("a b")),
      "a b",
      "a **b**",
      [
        { text: "a ", format: 0, style: "color: red" },
        { text: "b", format: 1, style: "color: red" },
      ],
      [],
    ],
    [
      "stay on a space that a format covers, which Markdown writes outside it",
      words(text("a"), text(" b", { format: 1, style: "color: red" })),
      "a",
      "x",
      [{ text: "x" }, { text: " b", format: 1, style: "color: red" }],
      [],
    ],
    [
      "that are a letter case and a word style stay beside a new format",
      words(
        text("a", { format: TEXT_FORMAT.UPPERCASE, $: { wordStyle: "accent" } })
      ),
      "a",
      "*a*",
      [
        {
          text: "a",
          format: TEXT_FORMAT.UPPERCASE | TEXT_FORMAT.ITALIC,
          $: { wordStyle: "accent" },
        },
      ],
      [],
    ],
  ])("%s", async (_name, stored, find, replace, children, lost) => {
    const change = await edit(stored, find, replace);
    expect(childrenOf(change)[0]?.children).toMatchObject(children);
    expect(childrenOf(change)[0]?.children).toHaveLength(children.length);
    expect(made(change).lost).toEqual(lost);
  });

  it("keep a paragraph's own note of its first text", async () => {
    const stored = document(
      paragraph([red("a b")], { textFormat: 0, textStyle: "color: red" })
    );
    const change = await edit(stored, "a", "**a**");
    expect(childrenOf(change)[0]).toMatchObject({
      textFormat: 1,
      textStyle: "color: red",
    });
  });
});

describe("words of a script without spaces", () => {
  it.each<[string, RichTextNode[], string, string, Fields[]]>([
    [
      "Chinese",
      [red("你好"), text("世界")],
      "世界",
      "中国",
      [red("你好"), text("中国")],
    ],
    [
      "Japanese",
      [red("今日は"), text("晴れです")],
      "晴れ",
      "雨",
      [red("今日は"), text("雨です")],
    ],
    [
      "Thai, with its marks",
      [red("สวัสดี"), text("ชาวโลก")],
      "ชาวโลก",
      "ทุกคน",
      [red("สวัสดี"), text("ทุกคน")],
    ],
    [
      "Latin letters beside it",
      [red("你好"), text("world"), red("再见")],
      "world",
      "earth",
      [red("你好"), text("earth"), red("再见")],
    ],
    [
      "words put between two looks",
      [red("你好"), text("世界")],
      "你好世",
      "你好大世",
      [red("你好"), text("大世界")],
    ],
  ] as never)("%s", async (_, line, find, replace, expected) => {
    const stored = document(paragraph(line as never));
    const change = made(await edit(stored, find, replace));
    const [block] = change.value.root.children;
    expect(block?.children).toEqual(expected);
    expect(change.lost).toEqual([]);
    const whole = await replaceRichText(stored, change.markdown);
    expect(made(whole).value).toEqual(change.value);
  });

  it("finds the closest line by them", async () => {
    const stored = document(
      paragraph([text("你好世界")]),
      paragraph([text("今天天气很好")])
    );
    expect(await edit(stored, "今天天气不好", "x")).toMatchObject({
      problems: [{ code: "find", line: 3 }],
    });
  });
});

describe("a character that is more than one sign", () => {
  it.each([
    ["an accent of its own", "cafe\u0301", "cafe\u0300"],
    ["a skin colour", "\u{1F44D}\u{1F3FD}", "\u{1F44D}\u{1F3FF}"],
    [
      "people in one picture",
      "\u{1F469}\u200D\u{1F4BB}",
      "\u{1F469}\u200D\u{1F52C}",
    ],
    ["a flag", "\u{1F1F5}\u{1F1F0}", "\u{1F1F5}\u{1F1F9}"],
  ])("changes whole: %s", async (_, old, now) => {
    // Beside words of another look, so that a part left over would stand by itself.
    const stored = document(paragraph([red(old), text(" and "), red("x")]));
    const change = made(await edit(stored, old, now));
    expect(change.value.root.children[0]?.children).toEqual([
      red(now),
      text(" and "),
      red("x"),
    ]);
  });
});

describe("a line that stands in the document by itself", () => {
  const hello = paragraph([red("Hello")]);

  it("is told from others by all that is in it", async () => {
    const stored = document(text("Hello"), text(" Alice"), hello);
    const change = made(await replaceRichText(stored, "Hello"));
    expect(change.value.root.children).toEqual([hello]);
    expect(change.lost).toEqual([]);
  });

  it("stays the stored nodes beside a change, and moves whole", async () => {
    const stored = document(
      text("Hello"),
      red(" Alice"),
      hello,
      paragraph([text("Last")])
    );
    const beside = made(await edit(stored, "Last", "The end"));
    expect(beside.value.root.children.slice(0, 3)).toEqual(
      stored.root.children.slice(0, 3)
    );
    const moved = made(
      await replaceRichText(stored, "Hello\n\nLast\n\nHello Alice")
    );
    expect(moved.lost).toEqual([]);
    expect(moved.value.root.children.slice(-2)).toEqual([
      text("Hello"),
      red(" Alice"),
    ]);
  });

  it("doesn't run on with the next when what stood between them goes", async () => {
    const stored = document(red("One"), hello, text("Two"), red(" three"));
    for (const change of [
      await edit(stored, "\n\nHello", ""),
      await replaceRichText(stored, "One\n\nTwo three"),
    ]) {
      expect(made(change).markdown).toBe("One\n\nTwo three");
      expect(made(change).lost).toEqual([]);
      expect(childrenOf(change)).toMatchObject([
        red("One"),
        { type: "paragraph", children: [text("Two"), red(" three")] },
      ]);
    }
  });
});

describe("the settings of blocks", () => {
  it("stay with the paragraph most of whose words they had", async () => {
    const stored = document(
      paragraph([text("We open at nine every morning.")], { format: "right" })
    );
    const change = await replaceRichText(
      stored,
      "A new first line.\n\nWe open at ten every morning.\n\nAnd a last."
    );
    expect(childrenOf(change).map(({ format }) => format)).toEqual([
      "",
      "right",
      "",
    ]);
  });

  it("are named when a rewritten block has nothing to give them to", async () => {
    const stored = document(
      paragraph([red("one two")], { format: "center" }),
      paragraph([text("three four")], { indent: 1 })
    );
    const change = await replaceRichText(
      stored,
      "Something else.\n\n- x\n\n***"
    );
    expect(made(change).lost).toEqual([
      { formatting: "alignment", count: 1 },
      { formatting: "text colour", count: 1 },
      { formatting: "indent", count: 1 },
    ]);
  });

  it("are not named for a block that was only removed", async () => {
    const change = await replaceRichText(
      LAUNCH,
      `Our launch is on Munday.\n\n${VIDEO_LINE}`
    );
    expect(made(change).lost).toEqual([]);
  });

  it("are named when a paragraph becomes a heading, whose words keep theirs", async () => {
    const change = await edit(LAUNCH, "Come and", "## Come and");
    expect(childrenOf(change)[2]).toMatchObject({
      type: "heading",
      tag: "h2",
      format: "",
      children: [
        { text: "Come and " },
        { text: "see us", style: "color: red" },
        { text: "." },
      ],
    });
    expect(made(change).lost).toEqual([
      {
        formatting: "alignment",
        count: 1,
        words: "Come and see us.",
        line: 5,
      },
    ]);
  });

  it("of an empty paragraph stay beside the block it stands next to", async () => {
    const space = paragraph([], { format: "right" });
    const stored = document(
      space,
      paragraph([text("a")]),
      space,
      paragraph([text("b")]),
      space
    );
    const kept = await replaceRichText(stored, "a\n\nnew\n\nb c");
    expect(convertRichTextToMarkdown(made(kept).value)).toBe("a\n\nnew\n\nb c");
    expect(childrenOf(kept).filter(child => child === space)).toHaveLength(3);
    const edited = await edit(stored, "a", "x");
    expect(childrenOf(edited)[0]).toBe(space);
    expect(childrenOf(edited).slice(2)).toEqual(stored.root.children.slice(2));
    const rewritten = await replaceRichText(stored, "***");
    expect(made(rewritten).lost).toEqual([
      { formatting: "empty paragraphs", count: 3 },
    ]);
  });

  it("of a code block stay, and so do the tokens of its other words", async () => {
    const stored = document(
      node(
        "code",
        [
          { type: "code-highlight", text: "const", highlightType: "keyword" },
          { type: "code-highlight", text: " x = 1" },
        ],
        { language: "ts", theme: "dark" }
      )
    );
    const change = await edit(stored, "x = 1", "y = 1");
    expect(childrenOf(change)[0]).toMatchObject({
      theme: "dark",
      language: "ts",
      children: [
        { text: "const", highlightType: "keyword" },
        { text: " y = 1" },
      ],
    });
    const plain = await edit(stored, "```ts", "```");
    expect(childrenOf(plain)[0]).not.toHaveProperty("language");
  });
});

describe("links and images", () => {
  const link = (url: string, label: string, fields: Fields = {}) =>
    node("link", [text(label)], {
      url,
      title: null,
      rel: null,
      target: "_blank",
      ...fields,
    });
  const lineOf = async (change: Promise<RichTextChange>) =>
    childrenOf(await change)[0]?.children;

  const stored = document(
    paragraph([text("See "), link("/a", "our page"), text(".")])
  );

  it.each([
    ["other words around it", "See", "Look at"],
    ["other words in it", "our page", "the page"],
    ["another address", "(/a)", "(/b)"],
  ])("a link keeps where it opens with %s", async (_n, find, replace) => {
    const line = await lineOf(edit(stored, find, replace));
    expect(line?.[1]).toMatchObject({ type: "link", target: "_blank" });
  });

  it("two links to one address keep each its own", async () => {
    const two = document(
      paragraph([
        link("/a", "one"),
        text(" "),
        link("/a", "two", { target: "_top" }),
      ])
    );
    const line = await lineOf(edit(two, "[one](/a) ", ""));
    expect(line).toMatchObject([{ target: "_top" }]);
  });

  it("where a link opened is named when the link went", async () => {
    const change = await edit(stored, "[our page](/a)", "our site");
    expect(made(change).lost).toEqual([
      { formatting: "link target", count: 1, words: "our", line: 1 },
    ]);
  });

  it("a link Markdown shows as plain words stays while its words do", async () => {
    const old = document(
      paragraph([text("Get "), link("ftp://a.example", "the file"), text(".")])
    );
    const line = await lineOf(edit(old, "Get", "Fetch"));
    expect(line?.[1]).toMatchObject({ type: "link", url: "ftp://a.example" });
    const change = await edit(old, "the file", "the film");
    expect(childrenOf(change)[0]?.children).toMatchObject([
      { text: "Get the film." },
    ]);
    expect(made(change).lost).toEqual([
      { formatting: "link address", count: 1, words: "the", line: 1 },
    ]);
  });

  const image = {
    type: "image",
    src: "/a.png",
    altText: "a",
    width: 5,
    height: 6,
  };

  it("an image keeps its size, and its place, with other words", async () => {
    const top = await edit(document(image), "![a]", "![b]");
    expect(childrenOf(top)).toEqual([{ ...image, altText: "b" }]);
    const inLine = await lineOf(
      edit(document(paragraph([text("x "), image])), "![a]", "![b]")
    );
    expect(inLine?.[1]).toEqual({ ...image, altText: "b" });
  });

  const beside = { ...image, src: "/b.png", altText: "b", width: 7 };
  const captioned = { ...image, caption: "Our house" };
  const CAPTIONED = "![a](/a.png)<figcaption>Our house</figcaption>";

  it.each<[string, RichTextValue, string, unknown[]]>([
    [
      "words beside one that stood alone",
      document(image),
      "See ![a](/a.png) here",
      [paragraph([text("See "), image, text(" here")])],
    ],
    [
      "words beside one that stood alone, taken away again",
      document(paragraph([text("See "), image, text(" here")])),
      "![a](/a.png)",
      [paragraph([image])],
    ],
    [
      "words beside one with a caption",
      document(captioned),
      `See ${CAPTIONED}`,
      [paragraph([text("See "), captioned])],
    ],
    [
      "a new caption and words beside one that stood alone",
      document(image),
      `See ${CAPTIONED}`,
      [paragraph([text("See "), captioned])],
    ],
    [
      "another image beside one that stood alone",
      document(image),
      "![c](/c.png) ![a](/a.png)",
      [
        paragraph([
          expect.not.objectContaining({ width: expect.anything() as unknown }),
          text(" "),
          image,
        ]),
      ],
    ],
    [
      "two that stood alone in one line",
      document(image, beside),
      "![a](/a.png) ![b](/b.png)",
      [paragraph([image, text(" "), beside])],
    ],
    [
      "two of one line, each alone",
      document(paragraph([image, text(" "), beside])),
      "![a](/a.png)\n\n![b](/b.png)",
      [paragraph([image]), paragraph([beside])],
    ],
    [
      "one that stood alone joined to the line above it",
      document(paragraph([text("See")]), image),
      "See ![a](/a.png)",
      [paragraph([text("See "), image])],
    ],
    [
      "one that went into a list",
      document(paragraph([text("See "), image]), paragraph([text("x")])),
      "See\n\nx\n\n- ![a](/a.png)",
      [
        paragraph([text("See")]),
        paragraph([text("x")]),
        expect.objectContaining({
          children: [expect.objectContaining({ children: [image] })],
        }),
      ],
    ],
  ])("an image keeps its size with %s", async (_, stored, markdown, blocks) => {
    const change = made(await replaceRichText(stored, markdown));
    expect(change.lost).toEqual([]);
    expect(change.value.root.children).toMatchObject(blocks);
  });

  it("each of two images with one address keeps its own size", async () => {
    const large = { ...image, altText: "large", width: 90 };
    const change = made(
      await replaceRichText(
        document(image, large),
        "x ![large](/a.png) ![a](/a.png) ![new](/a.png)"
      )
    );
    expect(change.lost).toEqual([]);
    const line = change.value.root.children[0]?.children ?? [];
    const images = line.filter(({ type }) => type === "image");
    expect(images.map(({ altText, width }) => [altText, width])).toEqual([
      ["large", 90],
      ["a", 5],
      ["new", undefined],
    ]);
  });

  describe("moved by two edits, across a block neither touches", () => {
    const centred = paragraph([text("Come and "), red("see us")], {
      format: "center",
    });
    const cells = node(
      "table",
      [
        node("tablerow", [
          node("tablecell", [paragraph([text("c")])], { headerState: 1 }),
        ]),
      ],
      { colWidths: [90] }
    );
    const items = node(
      "list",
      [node("listitem", [red("one")], { value: 1, indent: 0 })],
      { listType: "bullet", start: 1, tag: "ul" }
    );
    const opened = paragraph([
      node("link", [text("our page")], { url: "/p", target: "_blank" }),
    ]);
    const between = paragraph([text("Between")], { format: "right" });

    it.each<[string, RichTextNode]>([
      ["an image alone", image as unknown as RichTextNode],
      ["an image with a caption", captioned as unknown as RichTextNode],
      ["a centred paragraph with red words", centred],
      [
        "a paragraph with an image among its words",
        paragraph([text("See "), image]),
      ],
      ["a link that opens in a new tab", opened],
      ["a list", items],
      ["a table", cells],
    ])("%s is the one that was stored", async (_, moving) => {
      const stored = document(
        paragraph([text("First")]),
        moving,
        between,
        paragraph([text("Last")])
      );
      const words = convertRichTextToMarkdown(document(moving)) ?? "";
      for (const edits of [
        [
          { find: `First\n\n${words}`, replace: "First" },
          { find: "Last", replace: `Last\n\n${words}` },
        ],
        // Written there first: it stands in the text twice for a while.
        [
          { find: "Last", replace: `Last\n\n${words}` },
          { find: `First\n\n${words}`, replace: "First" },
        ],
      ]) {
        const change = made(await editRichText(stored, edits));
        expect(change.lost).toEqual([]);
        const [first, second, last, moved] = change.value.root.children;
        expect(first).toMatchObject({ children: [{ text: "First" }] });
        expect(second).toBe(stored.root.children[2]);
        expect(last).toMatchObject({ children: [{ text: "Last" }] });
        expect(moved).toEqual(
          moving.type === "image" ? moving : stored.root.children[1]
        );
        // As the whole text says it, too.
        const whole = await replaceRichText(stored, change.markdown);
        expect(made(whole).value).toEqual(change.value);
      }
    });

    it("a block is told from an untouched one that says the same", async () => {
      const stored = document(
        paragraph([red("Same")], { format: "center" }),
        paragraph([text("Between")]),
        paragraph([text("Same")]),
        paragraph([text("Last")])
      );
      const change = made(
        await editRichText(stored, [
          { find: "Same\n\nBetween", replace: "Between" },
          { find: "Last", replace: "Last\n\nSame" },
        ])
      );
      expect(change.lost).toEqual([]);
      expect(change.value.root.children[1]).toBe(stored.root.children[2]);
      expect(change.value.root.children[3]).toEqual(stored.root.children[0]);
    });

    it("an image goes from the words of one block to those of another", async () => {
      const stored = document(
        paragraph([text("See "), image, text(" here")]),
        between,
        paragraph([text("Last")])
      );
      const change = made(
        await editRichText(stored, [
          { find: "See ![a](/a.png) here", replace: "See here" },
          { find: "Last", replace: "Last ![a](/a.png)" },
        ])
      );
      expect(change.lost).toEqual([]);
      expect(change.value.root.children[2]?.children).toEqual([
        text("Last "),
        image,
      ]);
    });
  });

  it.each([
    [
      "beside the stored one",
      "![a](/a.png)\n\nBetween\n\nLast ![a](/a.png)",
      [5, undefined],
    ],
    [
      "in place of it, twice",
      "Between\n\n![a](/a.png)\n\nLast ![a](/a.png)",
      [5, undefined],
    ],
  ])(
    "an image that is copied keeps its size once: %s",
    async (_, markdown, widths) => {
      const stored = document(
        image,
        paragraph([text("Between")]),
        paragraph([text("Last")])
      );
      const isMoved = markdown.startsWith("Between");
      const edits = isMoved
        ? [
            { find: "![a](/a.png)\n\nBetween", replace: "Between" },
            { find: "Last", replace: "![a](/a.png)\n\nLast ![a](/a.png)" },
          ]
        : [{ find: "Last", replace: "Last ![a](/a.png)" }];
      for (const change of [
        made(await replaceRichText(stored, markdown)),
        made(await editRichText(stored, edits)),
      ]) {
        expect(change.markdown).toBe(markdown);
        const images = change.value.root.children
          .flatMap(block =>
            block.type === "image" ? [block] : (block.children ?? [])
          )
          .filter(({ type }) => type === "image");
        expect(images.map(({ width }) => width)).toEqual(widths);
        if (!isMoved) expect(images[0]).toBe(stored.root.children[0]);
      }
    }
  );

  it("the size of another image is not taken over", async () => {
    for (const old of [
      document(image),
      document(paragraph([text("x "), image])),
    ]) {
      const change = await edit(old, "/a.png", "/b.png");
      expect(JSON.stringify(made(change).value)).not.toContain("width");
      expect(made(change).lost).toEqual([
        { formatting: "image size", count: 1 },
      ]);
    }
  });
});

describe("lists, quotes and tables", () => {
  const item = (value: number, ...children: unknown[]) =>
    node("listitem", children, { value, indent: 0 });

  it("an item that isn't touched stays the stored one", async () => {
    const list = node(
      "list",
      [item(1, text("one")), item(2, red("two")), item(3, red("three"))],
      { listType: "number", start: 1, tag: "ol", marker: "roman" }
    );
    const stored = document(list);
    const change = await edit(stored, "one", "none");
    const [after] = childrenOf(change);
    expect(after).toMatchObject({ marker: "roman" });
    expect(after?.children?.[1]).toBe(list.children?.[1]);
    const longer = await edit(stored, "2. two", "2. new\n3. two");
    expect(childrenOf(longer)[0]?.children).toMatchObject([
      { value: 1 },
      { value: 2, children: [{ text: "new", style: "" }] },
      { value: 3, children: [{ text: "two", style: "color: red" }] },
      { value: 4, children: [{ text: "three", style: "color: red" }] },
    ]);
    expect(made(longer).lost).toEqual([]);
  });

  it("an item loses its box with its list", async () => {
    const nested = node(
      "list",
      [node("listitem", [text("b")], { checked: true })],
      { listType: "check" }
    );
    const stored = document(
      node(
        "list",
        [
          node("listitem", [text("a")], { checked: true }),
          node("listitem", [nested], { checked: false }),
        ],
        { listType: "check" }
      )
    );
    const change = await edit(stored, "[x] a", "a");
    const [first, second] = childrenOf(change)[0]?.children ?? [];
    expect(first).not.toHaveProperty("checked");
    expect(second).not.toHaveProperty("checked");
    expect(second?.children).toEqual([nested]);
  });

  it("a quote keeps how it was stored", async () => {
    const quote = (children: unknown[], fields: Fields = {}) =>
      document(node("quote", children, fields));
    const inOne = quote([paragraph([red("a b")], { format: "right" })]);
    expect(childrenOf(await edit(inOne, "b", "c"))[0]?.children).toMatchObject([
      { type: "paragraph", format: "right", children: [{ text: "a c" }] },
    ]);
    const plain = quote([red("a")]);
    const grown = childrenOf(await edit(plain, "a", "a\n>\n> b"))[0];
    expect(grown).toMatchObject({
      shadowRoot: true,
      children: [
        { children: [{ style: "color: red" }] },
        { type: "paragraph" },
      ],
    });
    const blocks = quote([paragraph([text("a")]), paragraph([text("b")])], {
      shadowRoot: true,
    });
    const shrunk = childrenOf(await edit(blocks, "\n>\n> b", ""))[0];
    expect(convertRichTextToMarkdown(document(shrunk))).toBe("> a");
    const line = childrenOf(
      await edit(
        document(node("quote", [text("a")], { shadowRoot: true })),
        "a",
        "b"
      )
    )[0];
    expect(line).not.toHaveProperty("shadowRoot");
  });

  it("a table keeps its header column and what its cells look like", async () => {
    const cell = (headerState: number, value: string, fields: Fields = {}) =>
      node("tablecell", [paragraph([text(value)], { format: "right" })], {
        headerState,
        colSpan: 1,
        rowSpan: 1,
        ...fields,
      });
    const row = (...cells: unknown[]) => node("tablerow", cells);
    const stored = document(
      node(
        "table",
        [
          row(cell(3, "a"), cell(1, "b")),
          row(cell(2, "c"), cell(0, "d", { backgroundColor: "#eee" })),
          row(cell(2, "e"), cell(0, "f")),
        ],
        { colWidths: [10, 20] }
      )
    );
    const change = await edit(stored, "| c | d |", "| c | x |\n| new | row |");
    const [table] = childrenOf(change);
    expect(table).toMatchObject({ colWidths: [10, 20] });
    const cells = table?.children?.map(({ children }) => children ?? []) ?? [];
    expect(cells[1]?.[0]).toMatchObject({ headerState: 2 });
    expect(cells[1]?.[1]).toMatchObject({
      backgroundColor: "#eee",
      children: [{ format: "right", children: [{ text: "x" }] }],
    });
    expect(cells[2]).toMatchObject([{ headerState: 0 }, { headerState: 0 }]);
    expect(table?.children?.[3]).toBe(stored.root.children[0]?.children?.[2]);
    const column = await edit(stored, "| c |", "| z |");
    expect(childrenOf(column)[0]?.children?.[1]?.children?.[0]).toMatchObject({
      headerState: 2,
      children: [{ children: [{ text: "z" }] }],
    });
    const centred = await edit(stored, "| --- | --- |", "| :-: | --- |");
    expect(
      childrenOf(centred)[0]?.children?.[1]?.children?.map(
        ({ children }) => children?.[0]?.format
      )
    ).toEqual(["center", "right"]);
  });
});
