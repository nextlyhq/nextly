import { describe, expect, it } from "vitest";

import {
  isOneParagraphProp,
  isRichTextValue,
  oneParagraphLines,
  oneParagraphWords,
  richTextToPlainText,
  TEXT_FORMAT,
  toOneParagraph,
  type RichTextNode,
  type RichTextValue,
} from "./rich-text";

const value = (children: RichTextNode[]): RichTextValue => ({
  root: { type: "root", children },
});

const text = (words: string, format = 0): RichTextNode => ({
  type: "text",
  text: words,
  format,
});

const paragraph = (...children: RichTextNode[]): RichTextNode => ({
  type: "paragraph",
  children,
});

/** The one paragraph's children, which is everything a restriction keeps. */
const kept = (input: unknown): unknown =>
  toOneParagraph(input).value.root.children;

describe("isOneParagraphProp", () => {
  it("is true only for an explicit true", () => {
    expect(isOneParagraphProp({ type: "textarea", oneParagraph: true })).toBe(
      true
    );
    for (const other of [
      undefined,
      {},
      { oneParagraph: "true" },
      { oneParagraph: 1 },
    ]) {
      expect(isOneParagraphProp(other)).toBe(false);
    }
  });
});

describe("toOneParagraph: words saved as a string", () => {
  it("reads a string as one paragraph, each \\n a line break", () => {
    expect(kept("First line\nSecond line\r\n\nFourth")).toEqual([
      paragraph(
        text("First line"),
        { type: "linebreak" },
        text("Second line"),
        { type: "linebreak" },
        { type: "linebreak" },
        text("Fourth")
      ),
    ]);
    expect(toOneParagraph("a\nb").dropped).toBe(false);
  });

  it("reads a stored number as its words and anything else as empty", () => {
    expect(kept(2024)).toEqual([paragraph(text("2024"))]);
    for (const other of [undefined, null, true, { nope: true }, []]) {
      expect(kept(other)).toEqual([paragraph()]);
    }
  });

  it("always answers a value every rich-text reader can walk", () => {
    for (const input of ["", "x", null, value([]), { root: {} }]) {
      expect(isRichTextValue(toOneParagraph(input).value)).toBe(true);
    }
  });
});

describe("toOneParagraph: rich text", () => {
  it("keeps one paragraph of bold, italic, links and line breaks as it is", () => {
    const stored = value([
      paragraph(
        text("Plain "),
        text("bold", TEXT_FORMAT.BOLD),
        text(" and ", 0),
        text("both", TEXT_FORMAT.BOLD | TEXT_FORMAT.ITALIC),
        { type: "linebreak" },
        {
          type: "link",
          url: "https://example.com/a",
          target: "_blank",
          rel: "nofollow",
          children: [text("a link", TEXT_FORMAT.ITALIC)],
        }
      ),
    ]);
    const restricted = toOneParagraph(stored);
    expect(restricted.dropped).toBe(false);
    expect(restricted.value).toEqual(stored);
  });

  it("keeps an address the editor linked as a link, and one the author unlinked as its words", () => {
    const restricted = toOneParagraph(
      value([
        paragraph(
          {
            type: "autolink",
            url: "https://example.com/a",
            children: [text("example.com/a")],
          },
          text(" and "),
          {
            type: "autolink",
            url: "https://example.com/b",
            isUnlinked: true,
            children: [text("example.com/b")],
          }
        ),
      ])
    );
    // Nothing the author wrote was lost: an unlinked address is only words.
    expect(restricted.dropped).toBe(false);
    const [line] = restricted.value.root.children;
    const links = (line?.children ?? []).filter(node => node.type === "link");
    expect(links.map(node => node.url)).toEqual(["https://example.com/a"]);
    expect(richTextToPlainText(restricted.value)).toBe(
      "example.com/a and example.com/b"
    );
  });

  it("drops marks other than bold and italic, keeping the words and the kept marks", () => {
    const restricted = toOneParagraph(
      value([
        paragraph(
          text("under", TEXT_FORMAT.UNDERLINE | TEXT_FORMAT.BOLD),
          text(" code", TEXT_FORMAT.CODE),
          { type: "text", text: " big", format: 0, style: "font-size: 40px" }
        ),
      ])
    );
    expect(restricted.dropped).toBe(true);
    expect(restricted.value.root.children).toEqual([
      paragraph(text("under", TEXT_FORMAT.BOLD), text(" code big")),
    ]);
  });

  it("reads headings, lists and quotes as their words, one line each", () => {
    const restricted = toOneParagraph(
      value([
        { type: "heading", tag: "h2", children: [text("How we work")] },
        paragraph(text("We start with "), text("a visit", TEXT_FORMAT.BOLD)),
        {
          type: "list",
          listType: "bullet",
          children: [
            { type: "listitem", children: [text("Colorado")] },
            {
              type: "listitem",
              children: [
                text("Wyoming"),
                {
                  type: "list",
                  children: [{ type: "listitem", children: [text("Nested")] }],
                },
              ],
            },
          ],
        },
        { type: "quote", children: [text("Quoted")] },
      ])
    );
    expect(restricted.dropped).toBe(true);
    expect(restricted.value.root.children).toEqual([
      paragraph(
        text("How we work"),
        { type: "linebreak" },
        text("We start with "),
        text("a visit", TEXT_FORMAT.BOLD),
        { type: "linebreak" },
        text("Colorado"),
        { type: "linebreak" },
        text("Wyoming"),
        { type: "linebreak" },
        text("Nested"),
        { type: "linebreak" },
        text("Quoted")
      ),
    ]);
  });

  it("keeps a link's words but never an address this format cannot express", () => {
    for (const url of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "",
      42,
    ]) {
      const restricted = toOneParagraph(
        value([paragraph({ type: "link", url, children: [text("Click")] })])
      );
      expect(restricted.dropped, String(url)).toBe(true);
      expect(restricted.value.root.children).toEqual([
        paragraph(text("Click")),
      ]);
    }
  });

  it("keeps only a new-tab target and a rel of plain words", () => {
    const restricted = toOneParagraph(
      value([
        paragraph({
          type: "link",
          url: "/about",
          target: "parent-frame",
          rel: '" onclick="x',
          children: [text("About")],
        }),
      ])
    );
    expect(restricted.value.root.children).toEqual([
      paragraph({ type: "link", url: "/about", children: [text("About")] }),
    ]);
  });

  it("flattens a link inside a link to its words", () => {
    expect(
      kept(
        value([
          paragraph({
            type: "link",
            url: "/outer",
            children: [
              text("outer "),
              { type: "link", url: "/inner", children: [text("inner")] },
            ],
          }),
        ])
      )
    ).toEqual([
      paragraph({
        type: "link",
        url: "/outer",
        children: [text("outer inner")],
      }),
    ]);
  });

  it("drops media, buttons and unknown nodes, keeping any words they carry", () => {
    const restricted = toOneParagraph(
      value([
        paragraph(
          text("Before "),
          { type: "image", src: "/a.png" },
          { type: "code-highlight", text: "x()" },
          { type: "mystery", children: [text(" inside")] }
        ),
        { type: "horizontalrule" },
      ])
    );
    expect(restricted.dropped).toBe(true);
    // An unknown container is read as a block, as the plain-text reader reads
    // it, so its words start a line of their own.
    expect(restricted.value.root.children).toEqual([
      paragraph(text("Before x()"), { type: "linebreak" }, text(" inside")),
    ]);
  });

  it("survives malformed children without reading them as words", () => {
    const restricted = toOneParagraph(
      value([
        paragraph(
          text("ok"),
          null as never,
          "words" as never,
          {
            type: 5,
          } as never
        ),
      ])
    );
    expect(restricted.dropped).toBe(true);
    expect(restricted.value.root.children).toEqual([paragraph(text("ok"))]);
  });

  it("splits a text leaf's own \\n into line breaks", () => {
    expect(kept(value([paragraph(text("a\nb", TEXT_FORMAT.BOLD))]))).toEqual([
      paragraph(
        text("a", TEXT_FORMAT.BOLD),
        { type: "linebreak" },
        text("b", TEXT_FORMAT.BOLD)
      ),
    ]);
  });

  it("is idempotent, so a saved value reads back as itself", () => {
    const once = toOneParagraph(
      value([
        { type: "heading", children: [text("Title", TEXT_FORMAT.UNDERLINE)] },
        paragraph(text("Body")),
      ])
    ).value;
    const twice = toOneParagraph(once);
    expect(twice.dropped).toBe(false);
    expect(twice.value).toEqual(once);
  });

  it("keeps the words of a value nested too deep to walk whole", () => {
    let node: RichTextNode = text("deep");
    for (let i = 0; i < 60_000; i++) node = { type: "list", children: [node] };
    const restricted = toOneParagraph(value([node]));
    expect(restricted.dropped).toBe(true);
    expect(isRichTextValue(restricted.value)).toBe(true);
  });

  it("reads the words a plain-text reader reads", () => {
    const restricted = toOneParagraph(
      value([paragraph(text("One")), paragraph(text("Two"))])
    ).value;
    expect(richTextToPlainText(restricted)).toBe("One Two");
  });
});

describe("oneParagraphWords", () => {
  it("reads a Text's words, its marks left out and its line breaks as spaces", () => {
    expect(
      oneParagraphWords(
        value([
          paragraph(
            text("Bold", TEXT_FORMAT.BOLD),
            { type: "linebreak" },
            { type: "link", url: "/a", children: [text("linked")] }
          ),
        ])
      )
    ).toBe("Bold linked");
    expect(oneParagraphWords("Old\nstring")).toBe("Old string");
    expect(oneParagraphWords({ nope: true })).toBe("");
  });
});

describe("toOneParagraph: links nested very deep", () => {
  it("flattens thousands of links inside links without running out of stack", () => {
    let node: RichTextNode = text("deep words");
    for (let i = 0; i < 5_000; i++) {
      node = { type: "link", url: `/l${i}`, children: [node] };
    }
    const restricted = toOneParagraph(value([paragraph(node)]));
    expect(restricted.dropped).toBe(true);
    expect(richTextToPlainText(restricted.value)).toBe("deep words");
  });
});

describe("toOneParagraph: one leaf with very many lines", () => {
  it("keeps every line without passing them as call arguments", () => {
    const restricted = toOneParagraph(
      value([paragraph(text("a\n".repeat(150_000)))])
    );
    const kids = restricted.value.root.children[0]?.children ?? [];
    expect(kids.filter(kid => kid.type === "linebreak")).toHaveLength(150_000);
  });
});

describe("oneParagraphLines", () => {
  it("reads a Text's words with its lines kept, and back to the same lines", () => {
    const stored = value([
      paragraph(
        text("First", TEXT_FORMAT.BOLD),
        { type: "linebreak" },
        { type: "link", url: "/a", children: [text("Second")] }
      ),
    ]);
    expect(oneParagraphLines(stored)).toBe("First\nSecond");
    expect(oneParagraphLines(oneParagraphLines(stored))).toBe("First\nSecond");
    expect(oneParagraphLines("Old\nstring")).toBe("Old\nstring");
  });
});

describe("toOneParagraph: words in a colour", () => {
  const styled = (words: string, style: string, format = 0): RichTextNode => ({
    ...text(words, format),
    style,
  });
  const BRAND = "color: site-color(color.brand);";
  const SUN = "background-color: site-color(sun);";

  it("keeps a text colour and a highlight, and drops nothing", () => {
    const stored = value([
      paragraph(text("Plain "), styled("brand", BRAND, TEXT_FORMAT.BOLD), {
        type: "link",
        url: "/a",
        children: [styled("lit", `${BRAND}${SUN}`)],
      }),
    ]);
    const restricted = toOneParagraph(stored);
    expect(restricted.dropped).toBe(false);
    expect(restricted.value).toEqual(stored);
    // Restricting what was restricted changes nothing more.
    expect(toOneParagraph(restricted.value)).toEqual(restricted);
  });

  it("keeps a colour that is not the site's as it is, and drops nothing", () => {
    const stored = value([
      paragraph(
        styled("red", "color: #ff0000;", TEXT_FORMAT.BOLD),
        styled("both", `${BRAND}background-color: #ffee00;`)
      ),
    ]);
    const restricted = toOneParagraph(stored);
    expect(restricted.dropped).toBe(false);
    expect(restricted.value).toEqual(stored);
  });

  it("keeps only the colours of a style, and says what went", () => {
    const restricted = toOneParagraph(
      value([
        paragraph(
          styled("a", `font-size: 40px; ${BRAND}`),
          styled("b", "color: #ff0000; position: fixed"),
          styled("c", "background-color: url(https://example.test/x)")
        ),
      ])
    );
    expect(restricted.dropped).toBe(true);
    expect(restricted.value.root.children).toEqual([
      paragraph(styled("a", BRAND), styled("b", "color: #ff0000;"), text("c")),
    ]);
  });

  it("joins neighbours only when their colours are the same too", () => {
    expect(
      kept(
        value([
          paragraph(
            styled("a", BRAND),
            // The same colour, written with other spacing.
            styled("b", "color:site-color(color.brand)"),
            styled("c", SUN),
            text("d")
          ),
        ])
      )
    ).toEqual([paragraph(styled("ab", BRAND), styled("c", SUN), text("d"))]);
  });

  it("gives words in no colour no style of their own", () => {
    const [line] = toOneParagraph(value([paragraph(styled("a", ""))])).value
      .root.children;
    expect(line?.children).toEqual([text("a")]);
    expect(line?.children?.[0]).not.toHaveProperty("style");
  });
});
