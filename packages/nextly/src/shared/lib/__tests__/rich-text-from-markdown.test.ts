/**
 * Markdown as stored rich text: the nodes each construct becomes, what is
 * refused and with which line, and the bounds that keep any text cheap.
 *
 * That the converter's own Markdown comes back whole is tested beside the
 * converter, row by row. Here the stored nodes themselves are stated, in the
 * JSON the editor saves (taken from Lexical 0.54, which hands these documents
 * back unchanged).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  type MarkdownReading,
  type ReadMarkdownOptions,
  readRichTextMarkdown as readMarkdown,
} from "../rich-text-from-markdown";
import {
  createMarkdownBudget,
  MARKDOWN_LIMITS,
} from "../rich-text-from-markdown-parse";
import { convertRichTextToHtml } from "../rich-text-html";
import { writeRichTextMarkdown } from "../rich-text-markdown";

import { deepFrozen } from "./deep-frozen";

type Json = Record<string, unknown>;

/**
 * Stored content that only a placeholder can stand for: an image without an
 * address that may be written, and a text whose words are none.
 */
const KEPT = deepFrozen({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "image", src: "data:a", altText: "b" },
          { type: "linebreak" },
          { type: "text", text: { b: 1 }, format: 0 },
        ],
      },
    ],
  },
});
const { placeholders: KEPT_PLACEHOLDERS = [] } =
  writeRichTextMarkdown(KEPT) ?? {};
const [keptImage = "", keptText = ""] = KEPT_PLACEHOLDERS.map(({ tag }) => tag);

/** Up to this length every text of this file is also read beside stored nodes. */
const READ_AGAIN = 2_000;

/**
 * Reads `markdown`, and once more with each stored node before it, after it
 * and between two of it. They are frozen, so a reader that writes to one fails
 * the row whatever the row is about.
 */
async function readRichTextMarkdown(
  markdown: string,
  options?: ReadMarkdownOptions
): Promise<MarkdownReading> {
  if (options === undefined && markdown.length <= READ_AGAIN) {
    for (const tag of [keptImage, keptText]) {
      for (const beside of [
        `${tag}${markdown}`,
        `${markdown}${tag}`,
        `${markdown}${tag}${markdown}`,
      ]) {
        await readMarkdown(beside, { placeholders: KEPT_PLACEHOLDERS });
      }
    }
  }
  return readMarkdown(markdown, options);
}

const lines = (...all: string[]): string => all.join("\n");

async function nodesOf(markdown: string): Promise<RichTextNode[]> {
  const reading = await readRichTextMarkdown(markdown);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.value.root.children;
}

/** The problems of a refused text as `line code`, with their messages. */
function problemsOf(reading: MarkdownReading): string[] {
  return reading.ok
    ? ["accepted"]
    : reading.problems.map(({ line, code }) => `${line} ${code}`);
}

// The JSON the editor saves, written out so that the reader's own builders
// are not what they are compared with.
const text = (value: string, format = 0): Json => ({
  detail: 0,
  format,
  mode: "normal",
  style: "",
  text: value,
  type: "text",
  version: 1,
});
const code = (value: string): Json => ({
  ...text(value),
  type: "code-highlight",
});
const tab: Json = { ...text("\t"), detail: 2, type: "tab" };
const br: Json = { type: "linebreak", version: 1 };
const element = (type: string, children: Json[], fields: Json = {}): Json => ({
  children,
  direction: null,
  format: "",
  indent: 0,
  type,
  version: 1,
  ...fields,
});
const paragraph = (children: Json[], fields: Json = {}): Json =>
  element("paragraph", children, { textFormat: 0, textStyle: "", ...fields });
const cell = (headerState: number, children: Json[], format = ""): Json =>
  element("tablecell", [paragraph(children, { format })], {
    backgroundColor: null,
    colSpan: 1,
    headerState,
    rowSpan: 1,
  });
const link = (
  url: string,
  children: Json[],
  title: string | null = null
): Json => element("link", children, { rel: null, target: null, title, url });
const autolink = (url: string, label: string): Json =>
  element("autolink", [text(label)], {
    isUnlinked: false,
    rel: null,
    target: null,
    title: null,
    url,
  });
const item = (value: number, children: Json[], fields: Json = {}): Json =>
  element("listitem", children, { value, ...fields });
const bullets = (children: Json[], fields: Json = {}): Json =>
  element("list", children, {
    listType: "bullet",
    start: 1,
    tag: "ul",
    ...fields,
  });

describe("the stored nodes", () => {
  it.each<[string, string, Json[]]>([
    [
      "a paragraph with every format",
      "**a**_b_~~c~~<u>d</u>`e`<sub>f</sub><sup>g</sup><mark>h</mark>",
      [
        paragraph(
          [
            text("a", 1),
            text("b", 2),
            text("c", 4),
            text("d", 8),
            text("e", 16),
            text("f", 32),
            text("g", 64),
            text("h", 128),
          ],
          { textFormat: 1 }
        ),
      ],
    ],
    [
      "formats inside one another",
      "**a <u>*b*</u>** c",
      [
        paragraph([text("a ", 1), text("b", 11), text(" c")], {
          textFormat: 1,
        }),
      ],
    ],
    [
      "a line break",
      "a\\\nb<br>c",
      [paragraph([text("a"), br, text("b"), br, text("c")])],
    ],
    ["a tab", "a\tb", [paragraph([text("a"), tab, text("b")])]],
    [
      "a heading and a rule",
      "### a\n\n***",
      [
        element("heading", [text("a")], { tag: "h3" }),
        { type: "horizontalrule", version: 1 },
      ],
    ],
    [
      "a quote of one paragraph",
      "> a\\\n> b",
      [element("quote", [text("a"), br, text("b")])],
    ],
    [
      "a quote of blocks, marked as the editor marks one",
      "> a\n>\n> b",
      [
        element("quote", [paragraph([text("a")]), paragraph([text("b")])], {
          shadowRoot: true,
        }),
      ],
    ],
    [
      "a nested list, in an item of its own",
      "- a\n\n  3. b\n- c",
      [
        bullets([
          item(1, [text("a")]),
          item(2, [
            element("list", [item(3, [text("b")], { indent: 1 })], {
              listType: "number",
              start: 3,
              tag: "ol",
            }),
          ]),
          item(2, [text("c")]),
        ]),
      ],
    ],
    [
      "a check list",
      "- [x] a\n- [ ]\n- [ ] b",
      [
        bullets(
          [
            item(1, [text("a")], { checked: true }),
            item(2, [], { checked: false }),
            item(3, [text("b")], { checked: false }),
          ],
          { listType: "check" }
        ),
      ],
    ],
    [
      "code",
      "```ts\na\n\n\tb\n```",
      [
        element("code", [code("a"), br, br, tab, code("b")], {
          language: "ts",
        }),
      ],
    ],
    ["code with no language", "    a", [element("code", [code("a")])]],
    [
      "links",
      '[a](/b "c") <https://d.example> <e@f.example>',
      [
        paragraph([
          link("/b", [text("a")], "c"),
          text(" "),
          autolink("https://d.example", "https://d.example"),
          text(" "),
          autolink("mailto:e@f.example", "e@f.example"),
        ]),
      ],
    ],
    [
      "an image with a title and a caption",
      '![a](/b.png "c")<figcaption>d \\*e\\*&#10;f</figcaption>',
      [
        paragraph([
          {
            type: "image",
            version: 1,
            src: "/b.png",
            altText: "a",
            title: "c",
            caption: "d *e*\nf",
          },
        ]),
      ],
    ],
    [
      "a table with a header row and an aligned column",
      "|a|b|\n|-|:-:|\n|c|",
      [
        element("table", [
          element("tablerow", [
            cell(1, [text("a")]),
            cell(1, [text("b")], "center"),
          ]),
          element("tablerow", [cell(0, [text("c")]), cell(0, [], "center")]),
        ]),
      ],
    ],
    [
      "a table without a header row, and a cell of two paragraphs",
      "| |\n|-|\n|a<br>b<br><br>c|",
      [
        element("table", [
          element("tablerow", [
            {
              ...cell(0, []),
              children: [
                paragraph([text("a"), br, text("b")]),
                paragraph([text("c")]),
              ],
            },
          ]),
        ]),
      ],
    ],
  ])("%s", async (_name, markdown, nodes) => {
    expect(await nodesOf(markdown)).toEqual(nodes);
  });

  it("stand in a document the converters read", async () => {
    const reading = await readRichTextMarkdown("");
    expect(reading).toEqual({
      ok: true,
      value: {
        root: {
          children: [],
          direction: null,
          format: "",
          indent: 0,
          type: "root",
          version: 1,
        },
      },
      places: [],
      missing: [],
    });
  });
});

describe("Markdown as others write it", () => {
  /** A row: the Markdown, and how the converter writes the same document. */
  it.each<[string, string, string]>([
    ["underlined headings", "a\n===\n\nb\n---", "# a\n\n## b"],
    ["a paragraph over several lines", "a\n  b\nc", "a b c"],
    ["two spaces for a line break", "a  \nb", "a\\\nb"],
    ["other signs for a format", "__a__ _b_", "**a** *b*"],
    ["other signs for a list", "* a\n* b\n\n1) c", "- a\n- b\n\n1. c"],
    ["a loose list", "- a\n\n- b", "- a\n- b"],
    ["other fences", "~~~js\na\n~~~", "```js\na\n```"],
    ["one `~` on each side, as text", "~a~ b", "\\~a\\~ b"],
    [
      "addresses apart from their links",
      '[a][b] ![c][b] [B]\n\n[b]: /d "e"',
      '[a](/d "e") ![c](/d "e") [B](/d "e")',
    ],
    [
      "bare addresses, linked as the editor links them",
      "https://a.example, www.b.example c@d.example",
      "<https://a.example>, [www.b.example](https://www.b.example) <c@d.example>",
    ],
    [
      "a bare address inside bold text",
      "**https://a.example**",
      "[**https://a.example**](https://a.example)",
    ],
    [
      "escaped bare addresses, as text",
      "https\\://a.b c\\@d.ee",
      "https\\://a.b c\\@d.ee",
    ],
    [
      "an item that goes on after its nested list",
      "- a\n  - b\n\n  c",
      "- a\n  - b\n\n  c",
    ],
    [
      "line endings of every kind",
      "a\r\n\r\nb\rc\r\n\r\n```\r\nd\r\ne\r\n```",
      "a\n\nb c\n\n```\nd\ne\n```",
    ],
  ])("%s", async (_name, markdown, written) => {
    const reading = await readRichTextMarkdown(markdown);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(writeRichTextMarkdown(reading.value)?.markdown).toBe(written);
  });
});

describe("what can't be stored is refused with its line", () => {
  /** A row: the Markdown, each problem as `line code`, words of the first. */
  it.each<[string, string, string[], string]>([
    ["a tag", "a\n\n<div>b</div>", ["3 tag"], "<div>b</div>"],
    ["a tag in a line", "a\nb <b>c</b>", ["2 tag", "2 tag"], "Write Markdown"],
    [
      "a script",
      '<script>alert("a")</script>',
      ["1 tag"],
      "HTML can't be stored",
    ],
    ["a comment", "a\n\n<!-- b -->", ["3 tag"], "HTML can't be stored"],
    ["a comment in a line", "a <!-- b -->", ["1 tag"], "comments"],
    [
      "one of the converter's tags with an attribute",
      '<u class="a">b</u>',
      ["1 tag", "1 tag"],
      "HTML can't be stored",
    ],
    ["a tag that isn't closed", "a <u>b", ["1 tag"], "has no </u>"],
    [
      "a tag closed in another line",
      "<u>a\n\nb</u>",
      ["1 tag", "3 tag"],
      "has no </u>",
    ],
    [
      "a tag closed in another format",
      "**<u>a**</u>",
      ["1 tag", "1 tag"],
      "has no </u>",
    ],
    [
      "a tag alone on its line",
      "<u>\na</u>",
      ["1 tag"],
      "same line as its text",
    ],
    [
      "a caption without an image",
      "a<figcaption>b</figcaption>",
      ["1 tag"],
      "straight after its image",
    ],
    [
      "a caption with a format",
      "![a](/b)<figcaption>c *d*</figcaption>",
      ["1 tag", "1 tag"],
      "plain text",
    ],
    [
      "a link that runs a script",
      "a\n\n[b](javascript:c)",
      ["3 address"],
      "A link can't point at",
    ],
    [
      "a scheme spelled with a reference",
      "[a](javascript&colon;b)",
      ["1 address"],
      "A link can't point at",
    ],
    [
      "an image of inline data",
      "![a](data:image/png;base64,AA)",
      ["1 address"],
      "An image can't point at",
    ],
    ["a link to nothing", "[a]()", ["1 address"], "nothing"],
    [
      "a script address apart from its link",
      "[a][b]\n\n[b]: javascript:c",
      ["1 address"],
      "A link can't point at",
    ],
    [
      "an address no link uses",
      "a\n\n[b]: /c",
      ["3 unsupported"],
      "No link uses",
    ],
    [
      "two addresses of one name",
      "[a]\n\n[a]: /b\n[a]: /c",
      ["4 unsupported"],
      "has an address already",
    ],
    [
      "a footnote",
      "a[^1]\n\n[^1]: b",
      ["1 unsupported", "3 unsupported"],
      "Footnotes",
    ],
    [
      "words after a code block's language",
      '```js title="a"\nb\n```',
      ["1 unsupported"],
      'title="a"',
    ],
    [
      "a row with more cells than the table",
      "|a|\n|-|\n|b|\n|c|d|",
      ["4 unsupported"],
      "2 cells",
    ],
    ["two paragraphs in an item", "- a\n\n  b", ["3 item"], "one paragraph"],
    [
      "an item without a box in a check list",
      "- [ ] a\n- b",
      ["2 item"],
      "has a box",
    ],
    ["a numbered check list", "1. [x] a", ["1 item"], "numbered list"],
  ])("%s", async (_name, markdown, problems, words) => {
    const reading = await readRichTextMarkdown(markdown);
    expect(problemsOf(reading)).toEqual(problems);
    if (!reading.ok) expect(reading.problems[0]?.message).toContain(words);
  });

  it("names every problem at once, in the text's order", async () => {
    const reading = await readRichTextMarkdown(
      "[a](javascript:b)\n\n- c\n\n  d\n\n[e]: /f\n\n<p>"
    );
    expect(problemsOf(reading)).toEqual([
      "1 address",
      "5 item",
      "7 unsupported",
      "9 tag",
    ]);
  });

  it("lists at most twenty", async () => {
    const reading = await readRichTextMarkdown("<b> ".repeat(50));
    expect(problemsOf(reading)).toHaveLength(20);
  });
});

describe("addresses", () => {
  // A link is stored exactly where the HTML converter would write it.
  it.each([
    "javascript:a",
    "JAVASCRIPT:a",
    "vbscript:a",
    "data:text/html,a",
    "ftp://a.example",
    "/a",
    "#a",
    "a/b",
    "https://a.example/b?c=d&e=f",
    "mailto:a@b.example",
    "tel:+1",
  ])("%s is accepted exactly where HTML has a link for it", async url => {
    const reading = await readRichTextMarkdown(`[a](${url})`);
    const stored = {
      root: {
        type: "root",
        children: [paragraph([link(url, [text("a")])])],
      },
    };
    const html = convertRichTextToHtml(stored as never) ?? "";
    const isLinkInHtml = url === "#a" || !html.includes('href="#"');
    expect(reading.ok).toBe(isLinkInHtml);
  });
});

describe("placeholders", () => {
  const video = {
    type: "video",
    provider: "vimeo",
    videoId: "1",
    caption: "a",
  };
  const callout = {
    type: "callout",
    tone: "b",
    children: [paragraph([text("c")])],
  };
  const stored = deepFrozen({
    root: {
      type: "root",
      children: [
        paragraph([text("d "), video]),
        callout,
        paragraph([{ ...video, videoId: "2" }]),
        { ...video, videoId: "3" },
      ],
    },
  });
  const written = writeRichTextMarkdown(stored);
  const placeholders = written?.placeholders ?? [];
  const [first, second, third, fourth] = placeholders.map(({ tag }) => tag);
  const read = (...all: (string | undefined)[]) =>
    readRichTextMarkdown(all.join("\n\n"), { placeholders });

  it("come back as the stored nodes, each where it stood", async () => {
    const reading = await readRichTextMarkdown(written?.markdown ?? "", {
      placeholders,
    });
    expect(reading).toMatchObject({ ok: true, missing: [] });
    if (!reading.ok) return;
    expect(reading.value.root.children).toEqual(stored.root.children);
    expect(reading.value.root.children[1]).toBe(callout);
  });

  it("can be moved", async () => {
    const reading = await read(fourth, `- ${third}`, `> ${second}`, first);
    expect(reading).toMatchObject({ ok: true, missing: [] });
    if (!reading.ok) return;
    const [top, bulleted, quoted, alone] = reading.value.root.children;
    expect(top).toMatchObject({ type: "video", videoId: "3" });
    expect(bulleted?.children?.[0]?.children).toMatchObject([{ videoId: "2" }]);
    expect(quoted?.children).toEqual([callout]);
    // It stood in a line of text, so alone it has a paragraph of its own.
    expect(alone).toMatchObject({ type: "paragraph", children: [video] });
  });

  it("are named when the text leaves them out", async () => {
    const reading = await read(first, fourth);
    expect(
      reading.ok && reading.missing.map(({ number, kind }) => [number, kind])
    ).toEqual([
      [2, "callout"],
      [3, "video"],
    ]);
  });

  it.each<[string, (string | undefined)[], string[], string]>([
    ["used twice", [first, first], ["3 placeholder"], "already on line 1"],
    [
      "with other words",
      [first?.replace('"a"', '"b"')],
      ["1 placeholder"],
      "was changed",
    ],
    [
      "with another kind",
      [first?.replace("video", "image")],
      ["1 placeholder"],
      "was changed",
    ],
    [
      "with an unknown number",
      ['<nextly-block number="9" kind="video" />'],
      ["1 placeholder"],
      "no stored block",
    ],
    [
      "with no number",
      ["<nextly-block />"],
      ["1 placeholder"],
      "no stored block",
    ],
    [
      "for a block inside a line",
      [`a ${second}`],
      ["1 placeholder"],
      "a line of its own",
    ],
    [
      "for a block inside a table",
      [`|${second}|\n|-|`],
      ["1 placeholder"],
      "can't stand in a table",
    ],
    [
      "with text on the next line",
      [`${first}\na`],
      ["1 tag"],
      "Leave an empty line",
    ],
    [
      "with text on the next line, after another line ending",
      [`${first}\ra`],
      ["1 tag"],
      "Leave an empty line",
    ],
  ])("are refused %s", async (_name, all, problems, words) => {
    const reading = await read(...all);
    expect(problemsOf(reading)).toEqual(problems);
    if (!reading.ok) expect(reading.problems[0]?.message).toContain(words);
  });

  const [image, words] =
    KEPT.root.children[0]?.children.filter(
      ({ type }) => type !== "linebreak"
    ) ?? [];
  const besideKept = (markdown: string) =>
    readMarkdown(markdown, { placeholders: KEPT_PLACEHOLDERS });

  it.each([
    ["alone", keptImage, "<figcaption>changed</figcaption>"],
    ["in bold", `**${keptImage}`, "<figcaption>changed</figcaption>**"],
    ["in a cell", `|${keptImage}`, "<figcaption>changed</figcaption>|\n|-|"],
    ["before an unclosed caption", keptImage, "<figcaption>changed"],
  ])("keep an image's caption as it is, %s", async (_name, before, after) => {
    const reading = await besideKept(`a\n\n${before}${after}`);
    expect(problemsOf(reading)[0]).toBe("3 placeholder");
    if (reading.ok) return;
    expect(reading.problems[0]?.message).toBe(
      "The image before this <figcaption> is kept as it is, and its caption can't be changed here. Take the <figcaption> out."
    );
  });

  it("take a caption again where the image is written", async () => {
    const reading = await besideKept(
      `${keptImage}![b](/c)<figcaption>d</figcaption>`
    );
    expect(reading.ok && reading.value.root.children[0]?.children).toEqual([
      image,
      { type: "image", version: 1, src: "/c", altText: "b", caption: "d" },
    ]);
  });

  it.each([
    ["after a text", `a${keptText}`, [text("a"), words]],
    ["before a text", `${keptText}a`, [words, text("a")]],
    ["between two", `a${keptText}b`, [text("a"), words, text("b")]],
    // Only its own format counts, so in bold it is alike the text before it.
    [
      "in another format",
      `a **${keptText}** b`,
      [text("a "), words, text(" b")],
    ],
    ["in a link", `[a${keptText}b](/c)`, undefined],
  ])("are joined with no text, %s", async (_name, markdown, nodes) => {
    const reading = await besideKept(markdown);
    if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
    const [only] = reading.value.root.children;
    const children = nodes ? only?.children : only?.children?.[0]?.children;
    expect(children).toEqual(nodes ?? [text("a"), words, text("b")]);
    // The stored node itself, which a change of the document knows it by.
    expect(children).toContain(words);
  });

  it("are refused without the document they stand for", async () => {
    expect(problemsOf(await readRichTextMarkdown(first ?? ""))).toEqual([
      "1 placeholder",
    ]);
  });
});

describe("the bounds", () => {
  const { characters, callCharacters, depth, emphasis, brackets, cells } =
    MARKDOWN_LIMITS;
  const pairs = (sign: string, count: number): string =>
    `${sign}a${sign} `.repeat(count / 2);

  it.each<[string, string, string, number]>([
    [
      "characters",
      "word ".repeat(characters / 5),
      `${"word ".repeat(characters / 5)}a`,
      1,
    ],
    [
      "lines with something on them",
      "a\n\n".repeat(MARKDOWN_LIMITS.lines),
      "a\n\n".repeat(MARKDOWN_LIMITS.lines + 1),
      MARKDOWN_LIMITS.lines * 2 + 1,
    ],
    [
      "quotes inside one another",
      `a\n\n${"> ".repeat(depth)}b`,
      `a\n\n${"> ".repeat(depth + 1)}b`,
      3,
    ],
    [
      "emphasis signs in one paragraph",
      `${pairs("*", emphasis)}\n\n${pairs("_", emphasis)}`,
      `${pairs("*", emphasis)}\n\n${pairs("_", emphasis + 2)}`,
      3,
    ],
    [
      "brackets in one paragraph",
      `a\n\n${"[b](/c) ".repeat(brackets / 2)}`,
      `a\n\n${"[b](/c) ".repeat(brackets / 2)}\nd]`,
      4,
    ],
    [
      "cells in the text's tables",
      `|a|\n|-|\n${"|b|\n".repeat(cells / 2 - 2)}`,
      `|a|\n|-|\n${"|b|\n".repeat(cells / 2)}`,
      cells / 2 + 1,
    ],
  ])("%s", async (_name, most, over, line) => {
    expect(problemsOf(await readRichTextMarkdown(most))).toEqual(["accepted"]);
    expect(problemsOf(await readRichTextMarkdown(over))).toEqual([
      `${line} limit`,
    ]);
  });

  /** A table whose first row has `columns` cells, and each other row one. */
  const wide = (columns: number, rows: number): string =>
    `|${"a|".repeat(columns)}\n|${"-|".repeat(columns)}\n${"|b|\n".repeat(rows - 1)}`;

  it("cells are counted as they are stored, which is as many as in the first row", async () => {
    const most = await nodesOf(wide(100, cells / 100));
    expect(JSON.stringify(most).split('"tablecell"')).toHaveLength(cells + 1);
    const half = wide(100, cells / 200 + 1);
    expect(problemsOf(await readRichTextMarkdown(half))).toEqual(["accepted"]);
    for (const [over, line] of [
      [wide(1_000, 1_000), 3],
      [wide(100, cells / 100 + 1), 3],
      // Neither alone, but the two together.
      [`${half}\n${half}`, cells / 200 + 6],
      [`${half}\n> ${half.replaceAll("\n", "\n> ")}`, cells / 200 + 6],
    ] as const) {
      const reading = await readRichTextMarkdown(`a\n\n${over}`);
      expect(problemsOf(reading)).toEqual([`${line} limit`]);
    }
    const budget = createMarkdownBudget();
    expect((await readRichTextMarkdown(half, { budget })).ok).toBe(true);
    for (const again of [half, wide(1, 1)]) {
      expect((await readRichTextMarkdown(again, { budget })).ok).toBe(false);
    }
  });

  const LONG = "x".repeat(1_000);

  it.each([
    ["a link's address", `[a]: /${LONG}`, "[a] "],
    ["a link's title", `[a]: /x "${LONG}"`, "[a] "],
    ["an image's address", `[a]: /${LONG}`, "![a] "],
    ["an image's title", `[a]: /x "${LONG}"`, "![a] "],
  ])("%s is counted each time it is used", async (_name, definition, use) => {
    const used = (times: number): string =>
      `${definition}\n\n${`${use.repeat(10)}\n\n`.repeat(times / 10)}`;
    const most = callCharacters / LONG.length - 10;
    const reading = await readRichTextMarkdown(used(most));
    expect(problemsOf(reading)).toEqual(["accepted"]);
    expect(JSON.stringify(reading).split(LONG)).toHaveLength(most + 1);
    const over = await readRichTextMarkdown(used(most + 20));
    expect(problemsOf(over)).toEqual(["81 limit"]);
  });

  // Everything else a text holds grows with its length alone.
  it.each([
    ["tabs", "\t", "```\n"],
    ["tabs between letters", "a\t", "```\n"],
    ["empty lines in code", "\n", "```\n"],
    ["quotes", `${">".repeat(depth - 1)}\n\n`],
    ["lists", "-\n*\n"],
    ["list items", "-\n"],
    ["tables", "|a|\n|-|\n\n"],
    ["headings", "#\n"],
    ["rules", "***\n"],
    ["code blocks", "```\n```\n"],
    ["bold letters", "**a**b\n\n"],
    ["links", "[](/a)"],
    ["images", "![](/a)"],
    ["typed addresses", "www.a "],
    ["entities", "&quot;"],
  ])(
    "%s are stored in at most 150 times their size",
    async (_name, one, start = "") => {
      const markdown = `${start}${one.repeat(1_000 / one.length)}`;
      const nodes = await nodesOf(markdown);
      expect(JSON.stringify(nodes).length / markdown.length).toBeLessThan(150);
    }
  );

  it("nesting is refused by signs and by indent", async () => {
    const nested = (levels: number): string =>
      Array.from({ length: levels }, (_, i) => `${"  ".repeat(i)}- a`).join(
        "\n"
      );
    expect(problemsOf(await readRichTextMarkdown(nested(depth)))).toEqual([
      "accepted",
    ]);
    for (const over of [`${"> ".repeat(depth + 1)}a`, nested(depth + 1)]) {
      const reading = await readRichTextMarkdown(over);
      // The reader has a bound of its own, one less, for what it would build.
      expect(reading.ok || reading.problems.map(p => p.message)).toEqual([
        `Lists and quotes are more than ${depth} levels deep here.`,
      ]);
    }
  });

  // What stands in a code block, one level deeper than lists and quotes may.
  const DEEP = `${"> ".repeat(depth + 1)}text`;
  const LOOKS_DEEP = [
    DEEP,
    ...Array.from({ length: depth + 1 }, (_, i) => `${"  ".repeat(i)}- item`),
    "| a | b |",
    "| - | - |",
    "~~~",
    DEEP,
  ];

  it.each<[string, (block: Json) => Json]>([
    ["at the top", block => block],
    [
      "in a quote",
      block =>
        element("quote", [paragraph([text("Look:")]), block], {
          shadowRoot: true,
        }),
    ],
    ["in a list item", block => bullets([item(1, [text("Look:"), block])])],
  ])(
    "lists, quotes and tables in a stored code block come back, %s",
    async (_name, around) => {
      const block = element(
        "code",
        LOOKS_DEEP.flatMap((line, i) =>
          (i === 0 ? [] : [br]).concat(code(line))
        ),
        { language: "md" }
      );
      const stored = {
        root: element("root", [around(block), paragraph([text("End")])]),
      };
      const markdown = writeRichTextMarkdown(stored)?.markdown ?? "";
      expect(markdown).toContain(DEEP);
      const reading = await readRichTextMarkdown(markdown);
      expect(problemsOf(reading)).toEqual(["accepted"]);
      if (reading.ok) {
        expect(writeRichTextMarkdown(reading.value)?.markdown).toBe(markdown);
      }
    }
  );

  it.each<[string, string]>([
    ["a fence that is never closed", `~~~\n${DEEP}`],
    ["a shorter fence in a longer one", `\`\`\`\`\n\`\`\`\n${DEEP}\n\`\`\`\``],
    ["tildes in a fence of backticks", `\`\`\`\n~~~\n${DEEP}\n\`\`\``],
    ["a fence in a quote that goes on", `> \`\`\`\n> ${DEEP}\n> \`\`\``],
    ["code by its indent", `a\n\n    ${DEEP}`],
    ["a paragraph's next line, indented like code", `a\n    ${DEEP}`],
  ])("nothing is nested in %s", async (_name, markdown) => {
    expect(problemsOf(await readRichTextMarkdown(markdown))).toEqual([
      "accepted",
    ]);
  });

  /** Beginnings that look like code, after which lists and quotes are real, and the line they are on. */
  const NO_COVER: [string, string, number][] = [
    ["a closed fence", "```\na\n```\n", 4],
    ["a longer fence that closes a shorter one", "```\na\n`````\n", 4],
    ["a fence in a quote that has ended", "> ```\n\n", 3],
    ["a fence in a list item that has ended", "- ```\n", 2],
    ["a fence whose words hold a backtick", "``` a`b\n\n", 3],
    ["a fence of two signs", "``\n\n", 3],
    ["a fence set in like code", "    ```\n", 2],
    ["code by its indent", "    a\n", 2],
    ["a paragraph", "a\n", 2],
    ["three spaces", "   ", 1],
    ["one list item", "- ", 1],
  ];
  it.each(NO_COVER)("%s hides no nesting", async (_name, start, line) => {
    expect(problemsOf(await readRichTextMarkdown(`${start}${DEEP}`))).toEqual([
      `${line} limit`,
    ]);
  });

  it("nothing is built that the converter would write as a placeholder", async () => {
    const quotes = "> ".repeat(depth);
    const reading = await readRichTextMarkdown(
      `${quotes}a\n${quotes}\n${quotes}b`
    );
    expect(problemsOf(reading)).toEqual(["1 limit"]);
  });

  it("signs in code are not counted", async () => {
    const source = "a_b = *c; /***/ [d] || <e>;\n".repeat(emphasis * 3);
    const reading = await readRichTextMarkdown("```c\n" + source + "```");
    expect(problemsOf(reading)).toEqual(["accepted"]);
  });

  it("the texts of one call have a bound together", async () => {
    const budget = createMarkdownBudget();
    const most = "word ".repeat(characters / 5);
    for (let sent = 0; sent < callCharacters; sent += characters) {
      const reading = await readRichTextMarkdown(most, { budget });
      expect(problemsOf(reading)).toEqual(["accepted"]);
    }
    const reading = await readRichTextMarkdown("a", { budget });
    expect(problemsOf(reading)).toEqual(["1 limit"]);
    if (!reading.ok) {
      expect(reading.problems[0]?.message).toContain("sent together");
    }
  });
});

describe("a text at full size is read or refused in time", () => {
  const SIZE = MARKDOWN_LIMITS.characters;
  /** `part` over and over, as long as a text may be, or as `size` says. */
  const full = (part: string, start = "", size: number = SIZE): string =>
    (start + part.repeat(Math.ceil(size / part.length))).slice(0, size);
  /** Paragraphs that each hold as many of `part` as the bounds allow. */
  const allowed = (part: string, count: number): string =>
    full(`${part.repeat(count)}\n\n`);
  const everyLine = (line: string): string =>
    full(`${line}${"a ".repeat(8)}\n`)
      .split("\n")
      .slice(0, 9_990)
      .join("\n");

  /** Runs of backticks, no two as long, so that none is closed. */
  const runs = (size: number): string => {
    let text = "";
    for (let i = 1; text.length < size; i++) text += `${"`".repeat(i)}a`;
    return text.slice(0, size);
  };

  /** Texts that are gone over again and again: each at the size it is asked at. */
  const REPEATED: readonly [string, (size: number) => string][] = [
    ["runs of backticks, each longer", runs],
    [
      "titles that never close, before a long text",
      size => full("a ", "[a](b (".repeat(199), size),
    ],
    [
      "lines that go on a quote without its sign",
      size => full("b\n", "> a\n", Math.min(size, 19_900)),
    ],
    [
      "lines that go on an item without its indent",
      size => full("b\n", "- a\n", Math.min(size, 19_900)),
    ],
    ["plain text between other tokens", size => full("&\\;@", "", size)],
    ["items in items", size => full("1. 1. - \n", "", Math.min(size, 89_000))],
  ];
  /** Texts that are read whole, however long. */
  const READ_WHOLE: readonly [string, (size: number) => string][] = [
    ["words", size => full("word ", "", size)],
    ["words after a bracket", size => full("a ", "[a", size)],
    [
      "words after brackets and code",
      size => full("a ", "[`a".repeat(199), size),
    ],
    [
      "paragraphs",
      size => full('The *quick* [fox](https://a.b "T") `jumps`.\n\n', "", size),
    ],
    ["bare web addresses", size => full("http://a.b ", "", size)],
  ];
  /** The answer to `markdown`, and the steps it took. */
  const stepsOf = async (markdown: string) => {
    const budget = createMarkdownBudget();
    const reading = await readRichTextMarkdown(markdown, { budget });
    return { reading, steps: MARKDOWN_LIMITS.steps - budget.steps };
  };

  // Counted and not timed, so that a slow machine gives the same answer.
  it.each(REPEATED)("stops at the bound on steps: %s", async (_name, text) => {
    const { reading } = await stepsOf(text(SIZE));
    expect(reading).toMatchObject({
      ok: false,
      problems: [
        {
          code: "limit",
          message: expect.stringContaining("too much work to read") as string,
        },
      ],
    });
    // One a person might write is read.
    expect((await stepsOf(text(2_000))).reading.ok).toBe(true);
  });

  // The bound is far from what a person writes. Lowering it, or making a step dearer, is seen here.
  it("reads a page of the documentation, ten times over, for less than a tenth of the bound", async () => {
    const page = readFileSync(
      fileURLToPath(new URL("./a-docs-page.md", import.meta.url)),
      "utf8"
    );
    const times = Math.floor(SIZE / (page.length + 1));
    const text = `${page}\n`.repeat(times);
    expect(text.length).toBeGreaterThan(SIZE * 0.9);
    const once = await stepsOf(page);
    const whole = await stepsOf(text);
    if (!once.reading.ok || !whole.reading.ok) throw new Error("not read");
    expect(whole.reading.value.root.children).toHaveLength(
      once.reading.value.root.children.length * times
    );
    expect(whole.steps).toBeGreaterThan(SIZE * 5);
    expect(whole.steps).toBeLessThan(MARKDOWN_LIMITS.steps / 10);
  });

  it.each(READ_WHOLE)(
    "takes twice the steps for twice the text: %s",
    async (_name, text) => {
      const half = await stepsOf(text(SIZE / 2));
      const whole = await stepsOf(text(SIZE));
      expect(whole.reading.ok).toBe(true);
      expect(whole.steps).toBeGreaterThan(SIZE);
      expect(whole.steps / half.steps).toBeLessThan(2.2);
      expect(whole.steps).toBeLessThan(MARKDOWN_LIMITS.steps / 5);
    }
  );

  it.each<[string, string]>([
    ["open brackets", full("[")],
    ["closing brackets", full("]")],
    ["open brackets, as many as allowed", allowed("[", 399)],
    ["closing brackets, as many as allowed", allowed("]", 399)],
    ["brackets in pairs", allowed("[a]", 199)],
    ["links", full("[a](b)")],
    ["links that never close", full("[a](<b")],
    ["such links, as many as allowed", allowed('[a](b "', 199)],
    ["images", full("![")],
    ["single backticks", full("` ")],
    ...REPEATED.map(([name, text]): [string, string] => [name, text(SIZE)]),
    ...READ_WHOLE.map(([name, text]): [string, string] => [name, text(SIZE)]),
    ["emphasis", full("*a **a ")],
    ["emphasis, as much as allowed", allowed("*a **a ", 99)],
    ["strikethrough, as much as allowed", allowed("~~a", 199)],
    [
      "a very wide table",
      `${full("a|").slice(1, SIZE / 2)}\n${full("-|").slice(1, SIZE / 2)}`,
    ],
    [
      "a table of many columns and rows",
      `${"a|".repeat(70)}\n${"-|".repeat(70)}\n${`${"b|".repeat(70)}\n`.repeat(68)}`,
    ],
    ["a very long table", full("|b|\n", "|a|\n|-|\n")],
    ["bare hosts", full("www.a.b/(((( ")],
    ["bare e-mail addresses", full("a@a.a ")],
    ["an address that never ends", full("(", "http://a.b/")],
    ["starts of a tag", full("<a ", "b")],
    ["starts of an attribute", allowed('<a b="', 399)],
    ["starts of a comment", full("<!--", "a")],
    ["starts of a declaration", full("<!A", "a")],
    ["starts of an instruction", full("<?", "a")],
    ["starts of a comment, each on its line", full("<!--\n")],
    ["quotes", full("> ")],
    ["quotes that go on without a sign", full("> a\nb\n")],
    ["quotes after a closed fence", full("> ", "```\na\n```\n")],
    ["quotes after a fence in a quote", full("> ", "> ```\n\n")],
    ["quotes after a fence in a list item", full("> ", "- ```\n")],
    ["quotes in a fence that never closes", full("> ", "~~~\n")],
    ["lines of quotes in a fence", full(`${"> ".repeat(99)}\n`, "```\n")],
    ["quotes in code by its indent", full("> ", "    ")],
    ["list items in a fence in a quote", full("> - - a\n", "> ```\n")],
    ["fences in quotes, each ended", full("> ```\n\n")],
    ["quotes as deep as allowed", full(`${"> ".repeat(32)}a\n`)],
    [
      "lists as deep as allowed, by their indent",
      full(
        Array.from({ length: 31 }, (_, i) => `${"  ".repeat(i)}- a\n`).join("")
      ),
    ],
    ["list items on one line", full("- ")],
    ["bullets", everyLine("- ")],
    ["numbers", everyLine("1. ")],
    ["check boxes", everyLine("- [ ] ")],
    ["definitions", everyLine("[a]: b")],
    ["a definition that never comes", full("[a]: ")],
    ["empty lines", full("\n")],
    ["lines of one paragraph", full(`${"word ".repeat(16)}\n`)],
    ["backslashes", full("\\")],
    ["references", full("&a")],
  ])(
    "%s",
    async (_name, markdown) => {
      expect(markdown.length).toBeLessThanOrEqual(SIZE);
      await readRichTextMarkdown(markdown);
    },
    // The slowest take well under a second on a developer's machine; without
    // their bound, some go on for minutes.
    20_000
  );
});
