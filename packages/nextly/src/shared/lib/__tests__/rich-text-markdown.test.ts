/**
 * Stored rich text as Markdown: what each node becomes, that a stored text
 * never becomes anything but text, and what malformed values give.
 *
 * Every row states the whole Markdown, so a row fails on anything added to
 * the output as well as on anything missing from it.
 */
import { isRichTextValue, TEXT_FORMAT } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { convertRichTextToHtml } from "../rich-text-html";
import { readRichTextMarkdown } from "../rich-text-from-markdown";
import {
  convertRichTextToMarkdown,
  writeRichTextMarkdown,
} from "../rich-text-markdown";

import { deepFrozen } from "./deep-frozen";
import { EVERY_NODE } from "./rich-text-html.fixture";

type Node = Record<string, unknown>;

const { BOLD, ITALIC, STRIKETHROUGH, CODE, UNDERLINE } = TEXT_FORMAT;

const document = (...children: unknown[]) => ({
  root: { type: "root", children },
});
const text = (value: string, format = 0): Node => ({
  type: "text",
  text: value,
  format,
});
const br: Node = { type: "linebreak" };
const paragraph = (...children: unknown[]): Node => ({
  type: "paragraph",
  children,
});
const heading = (tag: string, ...children: unknown[]): Node => ({
  type: "heading",
  tag,
  children,
});
const quote = (...children: unknown[]): Node => ({ type: "quote", children });
const code = (value: string, language?: string): Node => ({
  type: "code",
  language,
  children: [{ type: "code-highlight", text: value }],
});
const item = (...children: unknown[]): Node => ({ type: "listitem", children });
const checkItem = (checked: boolean, ...children: unknown[]): Node => ({
  ...item(...children),
  checked,
});
const list = (listType: string, ...children: unknown[]): Node => ({
  type: "list",
  listType,
  children,
});
const link = (url: unknown, ...children: unknown[]): Node => ({
  type: "link",
  url,
  children,
});
const autolink = (url: string, label: string, isUnlinked = false): Node => ({
  type: "autolink",
  url,
  isUnlinked,
  children: [text(label)],
});
const image = (src: unknown, altText: string, extra: Node = {}): Node => ({
  type: "image",
  src,
  altText,
  ...extra,
});
const cell = (...children: unknown[]): Node => ({
  type: "tablecell",
  headerState: 0,
  children,
});
const headerCell = (...children: unknown[]): Node => ({
  ...cell(...children),
  headerState: 1,
});
const table = (...rows: Node[][]): Node => ({
  type: "table",
  children: rows.map(children => ({ type: "tablerow", children })),
});

/** A row: what it shows, the document's children, and the whole Markdown. */
type Row = [name: string, children: unknown[], markdown: string];

const lines = (...all: string[]): string => all.join("\n");

function check(rows: Row[]): void {
  it.each(rows)("%s", (_name, children, markdown) => {
    expect(convertRichTextToMarkdown(document(...children))).toBe(markdown);
  });

  // Nothing is lost between the two directions: what is read back is written
  // as the same Markdown. The stored document is only read, never written to.
  it.each(rows)("%s, and back", async (_name, children) => {
    const written = writeRichTextMarkdown(deepFrozen(document(...children)));
    expect(written).not.toBeNull();
    if (!written) return;
    const { markdown, placeholders } = written;
    const reading = await readRichTextMarkdown(markdown, { placeholders });
    expect(reading).toMatchObject({ ok: true, missing: [] });
    if (!reading.ok) return;
    expect(convertRichTextToMarkdown(reading.value)).toBe(markdown);
  });
}

describe("every node the editor stores", () => {
  it("has a decided output", () => {
    expect(convertRichTextToMarkdown(EVERY_NODE)).toBe(
      lines(
        "Plain",
        "",
        "Centred",
        "",
        "Legacy right",
        "",
        "**bold**_italic_~~struck~~<u>underlined</u>`code`<sub>sub</sub><sup>sup</sup><mark>marked</mark>coloured\\",
        "after a break",
        "",
        "# One",
        "",
        "## Two",
        "",
        "###### Six",
        "",
        "> Quoted",
        "",
        "- Bullet",
        "",
        "3. Third",
        "",
        "- [x] Done",
        "- [ ] To do",
        "",
        '[A link](https://example.com/a "Example")',
        "",
        "```ts",
        "const x = 1",
        "```",
        "",
        "***",
        "",
        "![An image](https://example.com/a.png)<figcaption>Its caption</figcaption>",
        "",
        "![Bare](https://example.com/b.png)",
        "",
        '<nextly-block number="1" kind="video" text="A video" />',
        "",
        '<nextly-block number="2" kind="button-link" text="Go" />',
        "",
        '<nextly-block number="3" kind="button-link" text="More" />',
        "",
        '<nextly-block number="4" kind="button-group" text="One Two" />',
        "",
        '<nextly-block number="5" kind="gallery" text="A gallery One Two" />',
        "",
        '<nextly-block number="6" kind="collapsible-container" text="More Hidden" />',
        "",
        "| Head |",
        "| --- |",
        "| Cell |"
      )
    );
  });
});

describe("formats", () => {
  check([
    ["bold", [paragraph(text("a", BOLD))], "**a**"],
    ["italic", [paragraph(text("a", ITALIC))], "*a*"],
    ["strikethrough", [paragraph(text("a", STRIKETHROUGH))], "~~a~~"],
    ["inline code", [paragraph(text("a*b", CODE))], "`a*b`"],
    [
      "a format over inline code",
      [paragraph(text("a", BOLD | CODE))],
      "**`a`**",
    ],
    ["formats together", [paragraph(text("a", BOLD | ITALIC))], "***a***"],
    [
      "one format running past another's end",
      [paragraph(text("a", BOLD), text("b", BOLD | ITALIC), text(" c", BOLD))],
      "**a*b* c**",
    ],
    [
      "formats that overlap, one closed and opened again",
      [paragraph(text("a", BOLD), text("b", BOLD | ITALIC), text("c", ITALIC))],
      "**a*b***_c_",
    ],
    [
      "an italic straight after a bold, in a run of its own",
      [paragraph(text("a", BOLD), text("b", ITALIC))],
      "**a**_b_",
    ],
    [
      "the format that runs longest around the others",
      [paragraph(text("a", BOLD | ITALIC), text("b", ITALIC))],
      "***a**b*",
    ],
    [
      "text stored in pieces, escaped as one",
      [paragraph(text("1"), text(". a"))],
      "1\\. a",
    ],
    [
      "spaces at the ends of a format, outside it",
      [paragraph(text("a"), text(" b ", BOLD), text("c"))],
      "a **b** c",
    ],
    [
      "a format that runs on over a space only, as if it ended before it",
      [
        paragraph(
          text("a", BOLD | UNDERLINE),
          text(" ", BOLD),
          text("b", ITALIC)
        ),
      ],
      "<u>**a**</u> *b*",
    ],
    [
      "a space between two words of one format, inside it",
      [paragraph(text("a ", BOLD), text("b", BOLD | ITALIC))],
      "**a *b***",
    ],
    [
      "a format that ends in punctuation before a letter",
      [paragraph(text("(a)", BOLD), text("bc"))],
      "**(a)**&#98;c",
    ],
    [
      "a format that starts with punctuation after a letter",
      [paragraph(text("ab"), text("(c)", BOLD))],
      "a&#98;**(c)**",
    ],
    [
      "a letter alone between two such formats",
      [paragraph(text("(a", BOLD), text("b"), text("c)", ITALIC))],
      "**(a**b*c)*",
    ],
    [
      "a one-letter format whose letter is written as a reference",
      [paragraph(text("a+", BOLD | ITALIC), text("b", BOLD), text("c"))],
      "***a+*&#98;**&#99;",
    ],
    [
      "a reference that makes the letter before it need one too",
      [paragraph(text("a"), text("b", BOLD), text("(c)", BOLD | ITALIC))],
      "&#97;**&#98;*(c)***",
    ],
    ["a line break", [paragraph(text("a"), br, text("b"))], "a\\\nb"],
    ["a line ending inside a text", [paragraph(text("a\r\nb"))], "a\\\nb"],
    ["a line break that ends a paragraph", [paragraph(text("a"), br)], "a<br>"],
    [
      "a format on both sides of a line break",
      [paragraph(text("a", BOLD), br, text("b", BOLD))],
      "**a**\\\n**b**",
    ],
    [
      "a tab",
      [paragraph(text("a"), { type: "tab", text: "\t" }, text("b"))],
      "a\tb",
    ],
  ]);

  it("reads the format bits the engine defines", () => {
    const written = Object.values(TEXT_FORMAT).map(bit =>
      convertRichTextToMarkdown(document(paragraph(text("a", bit))))
    );
    expect(
      Object.fromEntries(
        Object.keys(TEXT_FORMAT).map((k, i) => [k, written[i]])
      )
    ).toEqual({
      BOLD: "**a**",
      ITALIC: "*a*",
      STRIKETHROUGH: "~~a~~",
      UNDERLINE: "<u>a</u>",
      CODE: "`a`",
      SUBSCRIPT: "<sub>a</sub>",
      SUPERSCRIPT: "<sup>a</sup>",
      HIGHLIGHT: "<mark>a</mark>",
      LOWERCASE: "a",
      UPPERCASE: "a",
      CAPITALIZE: "a",
    });
  });
});

describe("inline code", () => {
  check([
    [
      "a fence longer than the backticks inside",
      [paragraph(text("a``b`c", CODE))],
      "```a``b`c```",
    ],
    ["a backtick at the end", [paragraph(text("a`", CODE))], "`` a` ``"],
    ["spaces at both ends", [paragraph(text(" a ", CODE))], "`  a  `"],
    ["nothing but a space", [paragraph(text(" ", CODE))], "` `"],
  ]);
});

describe("headings", () => {
  check([
    [
      "each level",
      [heading("h1", text("a")), heading("h4", text("b"))],
      "# a\n\n#### b",
    ],
    [
      "a line break, on the heading's one line",
      [heading("h2", text("a"), br, text("b"))],
      "## a<br>b",
    ],
    ["a closing run of its own", [heading("h2", text("C #"))], "## C \\#"],
    ["a letter before that run", [heading("h2", text("C#"))], "## C#"],
    ["an empty heading", [heading("h3")], "###"],
    ["a tag that is not a level", [heading("h9", text("a"))], "# a"],
  ]);
});

describe("lists", () => {
  check([
    [
      "a nested list, stored in an item after its own",
      [
        list(
          "bullet",
          item(text("a")),
          item(list("number", item(text("b")), item(text("c")))),
          item(text("d"))
        ),
      ],
      lines("- a", "  1. b", "  2. c", "- d"),
    ],
    [
      "a nested list that no item comes before",
      [list("bullet", item(list("bullet", item(text("a")))))],
      lines("-", "  - a"),
    ],
    [
      "an indent as wide as the number",
      [{ ...list("number", item(text("a"), br, text("b"))), start: 10 }],
      lines("10. a\\", "    b"),
    ],
    [
      "a nested list a line of text would swallow, after a blank line",
      [
        list(
          "bullet",
          item(text("a")),
          item({ ...list("number", item(text("b"))), start: 3 })
        ),
      ],
      lines("- a", "", "  3. b"),
    ],
    [
      "a nested list after a placeholder, after a blank line",
      [
        list(
          "bullet",
          item({ type: "video" }),
          item(list("bullet", item(text("a"))))
        ),
      ],
      lines('- <nextly-block number="1" kind="video" />', "", "  - a"),
    ],
    [
      "a check list that starts with a nested one, whose own item has no box",
      [
        list(
          "check",
          checkItem(false, list("check", checkItem(true, text("a")))),
          checkItem(false, text("b"))
        ),
      ],
      lines("-", "  - [x] a", "- [ ] b"),
    ],
    [
      "a nested check list",
      [
        list(
          "check",
          checkItem(true, text("a")),
          item(list("check", checkItem(false, text("b"))))
        ),
      ],
      lines("- [x] a", "  - [ ] b"),
    ],
    [
      "two lists in a row, kept apart by their markers",
      [
        list("bullet", item(text("a"))),
        list("check", checkItem(false, text("b"))),
        list("number", item(text("c"))),
        list("number", item(text("d"))),
      ],
      lines("- a", "", "* [ ] b", "", "1. c", "", "1) d"),
    ],
    [
      "blocks in an item",
      [
        list(
          "bullet",
          item(paragraph(text("a")), code("x\n\ny"), quote(text("b")))
        ),
      ],
      lines("- a", "", "  ```", "  x", "", "  y", "  ```", "", "  > b"),
    ],
    [
      "an empty item",
      [list("bullet", item(), item(text("a")))],
      lines("-", "- a"),
    ],
    [
      "a number no list can have",
      [{ ...list("number", item(text("a"))), start: 1e12 }],
      "999999999. a",
    ],
  ]);
});

describe("quotes and code blocks", () => {
  check([
    ["a quote of two lines", [quote(text("a"), br, text("b"))], "> a\\\n> b"],
    [
      "blocks in a quote",
      [quote(paragraph(text("a")), list("bullet", item(text("b"))))],
      lines("> a", ">", "> - b"),
    ],
    ["two quotes in a row", [quote(text("a")), quote(text("b"))], "> a\n\n> b"],
    [
      "a fence longer than the one inside",
      [code("```js\n````\n```")],
      lines("`````", "```js", "````", "```", "`````"),
    ],
    [
      "code with every character as it is",
      [code("  <b> &amp; *a* \\\n", "html")],
      lines("```html", "  <b> &amp; *a* \\", "", "```"),
    ],
    ["empty code", [code("")], "```\n```"],
    [
      "a language that cannot end the fence's line",
      [code("x", "js`\n# y")],
      lines("```js&#96;&#10;#&#32;y", "x", "```"),
    ],
    [
      "code stored as text and line breaks",
      [
        {
          type: "code",
          children: [text("a"), br, { type: "tab", text: "\t" }, text("b")],
        },
      ],
      lines("```", "a", "\tb", "```"),
    ],
  ]);
});

describe("links", () => {
  check([
    ["a link", [paragraph(link("/a?b=1&c=2", text("a")))], "[a](/a?b=1&c=2)"],
    [
      "formats in a link's words",
      [paragraph(link("/a", text("a", BOLD), text(" b")))],
      "[**a** b](/a)",
    ],
    [
      "an address the editor linked as typed",
      [paragraph(autolink("https://a.example/b_c", "https://a.example/b_c"))],
      "<https://a.example/b_c>",
    ],
    [
      "an e-mail address the editor linked as typed",
      [paragraph(autolink("mailto:a.b@c.example", "a.b@c.example"))],
      "<a.b@c.example>",
    ],
    [
      "an e-mail address no reader takes for one",
      [paragraph(autolink("mailto:a@-b.example", "a@-b.example"))],
      "[a@-b.example](mailto:a@-b.example)",
    ],
    [
      "such an address with other words",
      [paragraph(autolink("https://a.example", "a.example"))],
      "[a.example](https://a.example)",
    ],
    [
      "such an address its author unlinked",
      [paragraph(autolink("https://a.example", "https://a.example", true))],
      "https\\://a.example",
    ],
    [
      "a link in a link, as its words",
      [paragraph(link("/a", text("b "), link("/c", text("d"))))],
      "[b d](/a)",
    ],
    [
      "a bracket in the words",
      [paragraph(link("/a", text("b](/evil) [c")))],
      "[b\\](/evil) \\[c](/a)",
    ],
    [
      "a `!` before a link",
      [paragraph(text("Look!"), link("/a", text("b")))],
      "Look\\![b](/a)",
    ],
    [
      "an address with spaces and brackets",
      [paragraph(link("/a (b) <c>\\", text("d")))],
      "[d](</a (b) \\<c\\>\\\\>)",
    ],
    [
      "an address with line endings",
      [paragraph(link("/a\n\n# b", text("c")))],
      "[c](</a&#10;&#10;# b>)",
    ],
    [
      "a title that tries to end itself",
      [paragraph({ ...link("/a", text("b")), title: 'c") [d](/e)\n\n# f' })],
      '[b](/a "c\\") [d](/e)&#10;&#10;# f")',
    ],
  ]);
});

describe("images", () => {
  check([
    ["at the top of the document", [image("/a.png", "b")], "![b](/a.png)"],
    [
      "in a line of text",
      [paragraph(text("a "), image("/a.png", "b"), text(" c"))],
      "a ![b](/a.png) c",
    ],
    [
      "with a title and a caption",
      [image("/a.png", "b", { title: "c", caption: "d *e* </figcaption>" })],
      '![b](/a.png "c")<figcaption>d \\*e\\* \\</figcaption></figcaption>',
    ],
    [
      "an alt text that tries to end itself",
      [image("/a.png", "b](/c)\n\n# d")],
      "![b\\](/c)&#10;&#10;# d](/a.png)",
    ],
  ]);
});

describe("addresses that may not be written", () => {
  const refused = [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "java\nscript:alert(1)",
    " \tjavascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "data:image/png;base64,AAAA",
  ];

  it.each(refused)("%j leaves a link's words and no address", url => {
    const written = convertRichTextToMarkdown(
      document(paragraph(text("see "), link(url, text("this", BOLD))))
    );
    expect(written).toBe("see **this**");
  });

  it.each(refused)("%j leaves an image's words in a placeholder", src => {
    const written = convertRichTextToMarkdown(
      document(image(src, "A chart", { caption: "2026" }))
    );
    expect(written).toBe(
      '<nextly-block number="1" kind="image" text="A chart 2026" />'
    );
  });

  it("does not let a reference spell a refused scheme", () => {
    expect(
      convertRichTextToMarkdown(
        document(
          paragraph(link("javascript&colon;alert&#40;1&#41;", text("a")))
        )
      )
    ).toBe("[a](javascript\\&colon;alert\\&#40;1\\&#41;)");
  });

  it.each([
    ...refused,
    "ftp://a.example",
    "",
    5,
    null,
    "/a",
    "#a",
    "a/b",
    "https://a.example",
    "mailto:a@b.example",
    "tel:+1",
  ])("%j is a link in Markdown exactly where it is one in HTML", url => {
    const value = document(paragraph(link(url, text("a"))));
    const html = convertRichTextToHtml(value as never);
    const markdown = convertRichTextToMarkdown(value);
    // The HTML converter writes `#` for an address it refuses.
    const isLinkInHtml = url === "#a" || !html?.includes('href="#"');
    expect(markdown !== "a").toBe(isLinkInHtml);
  });
});

describe("tables", () => {
  const placeholder = (words: string) =>
    `<nextly-block number="1" kind="table" text="${words}" />`;
  const a = () => cell(paragraph(text("a")));

  check([
    [
      "a header row",
      [
        table(
          [headerCell(paragraph(text("a"))), headerCell(paragraph(text("b")))],
          [cell(paragraph(text("c", BOLD))), cell()]
        ),
      ],
      lines("| a | b |", "| --- | --- |", "| **c** |  |"),
    ],
    [
      "no header row, as an empty one",
      [table([a()], [a()])],
      lines("|  |", "| --- |", "| a |", "| a |"),
    ],
    [
      "a row longer than the header",
      [table([headerCell(text("a"))], [cell(text("b")), cell(text("c"))])],
      lines("| a |  |", "| --- | --- |", "| b | c |"),
    ],
    [
      "pipes, in text, code and an address",
      [
        table([
          headerCell(
            text("a|b\\|"),
            text("c|d", CODE),
            link("/e|f", text("g|h"))
          ),
        ]),
      ],
      lines("| a\\|b\\\\\\|`c\\|d`[g\\|h](/e\\|f) |", "| --- |"),
    ],
    [
      "breaks and paragraphs in a cell",
      [
        table([
          headerCell(
            paragraph(text("a"), br, text("b")),
            paragraph(text("- c"))
          ),
        ]),
      ],
      lines("| a<br>b<br><br>- c |", "| --- |"),
    ],
    [
      "a merged cell",
      [table([a(), { ...a(), colSpan: 2 }], [{ ...a(), rowSpan: 2 }])],
      placeholder("a a a"),
    ],
    [
      "a block in a cell",
      [table([a(), cell(list("bullet", item(text("b")), item(text("c"))))])],
      placeholder("a b c"),
    ],
    [
      "a backslash and a pipe in a cell's code",
      [table([cell(link("/a", text("b\\|c", CODE)))])],
      placeholder("b&#92;&#124;c"),
    ],
    [
      "a refused table, counted once with what its cells hold",
      [
        table([
          cell({ type: "video", caption: "b" }),
          cell(list("bullet", item(text("c")))),
        ]),
        { type: "video", caption: "d" },
      ],
      lines(
        placeholder("b c"),
        "",
        '<nextly-block number="2" kind="video" text="d" />'
      ),
    ],
  ]);
});

describe("placeholders", () => {
  /** What a reader matches a placeholder's line with. */
  const PLACEHOLDER =
    /^<nextly-block number="(\d+)" kind="([^"]*)"(?: text="([^"]*)")? \/>$/;

  check([
    [
      "a node this version does not know, with its words",
      [
        {
          type: "callout",
          children: [paragraph(text("a")), paragraph(text("b", BOLD))],
        },
      ],
      '<nextly-block number="1" kind="callout" text="a b" />',
    ],
    [
      "one in a line of text, where the words around it are still read",
      [paragraph({ type: "video" }, text(" a", BOLD))],
      '<nextly-block number="1" kind="video" /> **a**',
    ],
    [
      "an unknown leaf in an item, in its line",
      [
        list(
          "bullet",
          item(text("a "), { type: "mention", text: "@b" }, text(" c"))
        ),
      ],
      '- a <nextly-block number="1" kind="mention" text="@b" /> c',
    ],
    [
      "code that holds a node",
      [
        {
          type: "code",
          children: [text("a"), { type: "video", caption: "b" }],
        },
      ],
      '<nextly-block number="1" kind="code" text="a b" />',
    ],
    [
      "a kind and words that try to end the tag",
      [{ type: 'a" b="c', text: '" /> <script>\n\n# d -->' }],
      '<nextly-block number="1" kind="a&quot; b=&quot;c" text="&quot; /&gt; &lt;script&gt; # d --&gt;" />',
    ],
  ]);

  it("are numbered in reading order and matched by one pattern", () => {
    const markdown = convertRichTextToMarkdown(
      document(
        { type: "video", caption: "a" },
        paragraph(text("b")),
        quote({ type: "gallery", images: [{ src: "/c.png", alt: 'c "d"' }] }),
        { type: "video" }
      )
    );
    const found = (markdown ?? "")
      .split("\n")
      .map(line => PLACEHOLDER.exec(line.replace(/^> /, "")))
      .filter(match => match !== null)
      .map(match => match.slice(1));
    expect(found).toEqual([
      ["1", "video", "a"],
      ["2", "gallery", "c &quot;d&quot;"],
      ["3", "video", undefined],
    ]);
  });
});

describe("the blocks of a document", () => {
  it("are given with their Markdown and the children they came from", async () => {
    const written = writeRichTextMarkdown(
      document(
        paragraph(),
        paragraph(text("a")),
        list("bullet", item(text("b")), item(text("c"))),
        null,
        paragraph(text("")),
        { type: "video" }
      )
    );
    const { markdown = "", blocks = [], placeholders } = written ?? {};
    expect(
      blocks.map(({ start, end, from, to }) => [
        markdown.slice(start, end),
        from,
        to,
      ])
    ).toEqual([
      ["a", 1, 2],
      ["- b\n- c", 2, 3],
      ['<nextly-block number="1" kind="video" />', 5, 6],
    ]);
    const reading = await readRichTextMarkdown(markdown, { placeholders });
    expect(reading.ok && reading.places).toEqual(
      blocks.map(({ start, end }) => ({ start, end }))
    );
  });
});

describe("a stored text stays text", () => {
  check([
    ["a heading", [paragraph(text("# a"))], "\\# a"],
    ["a hashtag, as it is", [paragraph(text("#a"))], "#a"],
    ["a quote", [paragraph(text("> a"))], "\\> a"],
    ["bullets", [paragraph(text("- a\n+ b\n* c"))], "\\- a\\\n\\+ b\\\n\\* c"],
    ["a numbered item", [paragraph(text("1. a\n2) b"))], "1\\. a\\\n2\\) b"],
    ["a number, as it is", [paragraph(text("1.5 and 2) b"))], "1.5 and 2) b"],
    [
      "a rule",
      [paragraph(text("---\n***\n___"))],
      "\\---\\\n\\*\\*\\*\\\n\\_\\_\\_",
    ],
    ["the line under a heading", [paragraph(text("a\n==="))], "a\\\n\\==="],
    ["a table", [paragraph(text("a|b\n-|-\n|c|"))], "a|b\\\n\\-|-\\\n\\|c|"],
    ["a table of one column", [paragraph(text("a\n:-:"))], "a\\\n\\:-:"],
    [
      "a fence",
      [paragraph(text("```\na\n~~~"))],
      "\\`\\`\\`\\\na\\\n\\~\\~\\~",
    ],
    ["code by its indent", [paragraph(text("    a"))], "&#32;   a"],
    ["spaces at the end", [paragraph(text("a  "))], "a &#32;"],
    [
      "emphasis",
      [paragraph(text("*a* _b_ ~~c~~"))],
      "\\*a\\* \\_b\\_ \\~\\~c\\~\\~",
    ],
    ["an underscore inside a word, as it is", [paragraph(text("a_b"))], "a_b"],
    ["code", [paragraph(text("`a`"))], "\\`a\\`"],
    ["a link", [paragraph(text("[a](/b)"))], "\\[a](/b)"],
    ["an image", [paragraph(text("![a](/b)"))], "!\\[a](/b)"],
    ["a link's definition", [paragraph(text("[a]: /b"))], "\\[a]: /b"],
    ["a check box", [list("bullet", item(text("[x] a")))], "- \\[x] a"],
    ["a backslash", [paragraph(text("\\*a\\"))], "\\\\\\*a\\\\"],
    [
      "references",
      [paragraph(text("&lt; &#60; &#x3c; a & b &c"))],
      "\\&lt; \\&#60; \\&#x3c; a & b &c",
    ],
    [
      "raw HTML",
      [paragraph(text('<script>alert("a")</script><!-- b --><img src=x>'))],
      '\\<script>alert("a")\\</script>\\<!-- b -->\\<img src=x>',
    ],
    ["a comparison, as it is", [paragraph(text("a < b"))], "a < b"],
    [
      "a `<` that the next text would complete",
      [paragraph(text("a<"), text("b>", BOLD))],
      "a\\<**b>**",
    ],
    [
      "an address in angle brackets",
      [paragraph(text("<https://a.b>"))],
      "\\<https\\://a.b>",
    ],
    [
      "bare addresses",
      [paragraph(text("HTTP://a.b www.a.b c.d@a.b note: //x awww.y"))],
      "HTTP\\://a.b www\\.a.b c.d\\@a.b note: //x awww.y",
    ],
    [
      "a placeholder",
      [paragraph(text('<nextly-block number="1" kind="video" />'))],
      '\\<nextly-block number="1" kind="video" />',
    ],
    [
      "the converter's own tags",
      [paragraph(text("<u>a</u><br>", UNDERLINE))],
      "<u>\\<u>a\\</u>\\<br></u>",
    ],
  ]);
});

describe("values that are not a document", () => {
  const values: unknown[] = [
    null,
    undefined,
    "text",
    5,
    [],
    {},
    { root: null },
    { root: { type: "root" } },
    { root: { type: "root", children: {} } },
    { root: { type: "paragraph", children: [] } },
  ];

  it.each(values)("%j gives null", value => {
    expect(convertRichTextToMarkdown(value)).toBeNull();
  });

  it("are the ones the engine says are not rich text", () => {
    for (const value of [...values, document(), document(paragraph())]) {
      expect(convertRichTextToMarkdown(value) !== null).toBe(
        isRichTextValue(value)
      );
    }
  });
});

describe("malformed and empty content", () => {
  check([
    ["an empty document", [], ""],
    [
      "empty paragraphs",
      [paragraph(), paragraph(text("a")), paragraph(text(""))],
      "a",
    ],
    [
      "missing children",
      [{ type: "paragraph" }, { type: "list" }, { type: "quote" }],
      ">",
    ],
    ["holes", [null, paragraph(null, text("a"), undefined)], "a"],
    [
      "values that are not nodes",
      [paragraph(5, "a"), { text: "b" }],
      lines(
        '<nextly-block number="1" kind="unknown" text="5" /><nextly-block number="2" kind="unknown" text="a" />',
        "",
        '<nextly-block number="3" kind="unknown" text="b" />'
      ),
    ],
    [
      "children that are not a list",
      [{ type: "paragraph", children: "a" }],
      '<nextly-block number="1" kind="unknown" text="a" />',
    ],
    [
      "fields of another type",
      [
        paragraph(
          { type: "text", text: 5, format: "bold" },
          { type: "text", text: {} }
        ),
      ],
      '5<nextly-block number="1" kind="text" />',
    ],
    [
      "a table of nothing",
      [{ type: "table", children: [null] }],
      '<nextly-block number="1" kind="table" />',
    ],
  ]);

  const nest = (depth: number, wrap: (inner: Node) => Node): Node => {
    let node = text("deep");
    for (let i = 0; i < depth; i++) node = wrap(node);
    return node;
  };
  const DEPTH = 100_000;

  it.each<[string, Node]>([
    ["quotes", nest(DEPTH, inner => quote(inner))],
    ["lists", nest(DEPTH, inner => list("bullet", item(inner)))],
    ["links", paragraph(nest(DEPTH, inner => link("javascript:a", inner)))],
    [
      "unknown nodes",
      nest(DEPTH, inner => ({ type: "box", children: [inner] })),
    ],
  ])(
    "%s nested far too deep keep their words in one placeholder",
    (_name, node) => {
      const markdown = convertRichTextToMarkdown(document(node)) ?? "";
      expect(markdown.match(/<nextly-block /g)).toHaveLength(1);
      expect(markdown).toMatch(/ text="deep" \/>$/);
      expect(markdown.length).toBeLessThan(5_000);
    }
  );

  it("writes a nesting an author can reach in full", () => {
    const markdown = convertRichTextToMarkdown(
      document(nest(12, inner => quote(inner)))
    );
    expect(markdown).toBe(`${"> ".repeat(12)}deep`);
  });
});

describe("the size of the input", () => {
  // Each repeats what an expression could try again from every character. A
  // quadratic one takes over a minute at this size, a linear one well under a
  // second.
  const SIZE = 200_000;
  it.each<[string, Node]>([
    ["references that never end", paragraph(text("&a".repeat(SIZE)))],
    ["spaces before a word", paragraph(text(`${" ".repeat(SIZE)}a`, BOLD))],
    ["a heading's closing runs", heading("h1", text(` ${"#".repeat(SIZE)}a`))],
    ["code of single backticks", paragraph(text("` ".repeat(SIZE), CODE))],
    [
      "one-letter formats",
      paragraph(
        ...Array.from({ length: SIZE / 10 }, (_, i) => text("+", 1 + (i % 7)))
      ),
    ],
    [
      "an address of brackets",
      paragraph(link(`/${"(\\&".repeat(SIZE)}`, text("a"))),
    ],
  ])(
    "%s are written in linear time",
    (_name, node) => {
      const markdown = convertRichTextToMarkdown(document(node));
      expect(markdown?.length).toBeGreaterThan(SIZE / 10);
    },
    10_000
  );
});
