/**
 * A heading's line breaks, as the page publishes them: each newline in its
 * text drawn as a real line break, while everything that reads the heading
 * as one line (its anchor, the table of contents) reads the break as a
 * space. A heading with no break is drawn exactly as before.
 */
import {
  oneParagraphLines,
  takesLineBreaks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { heading } from "./blocks/heading";
import { headingAnchors } from "./outline";
import { createStandaloneContext } from "./context";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);
const context = createStandaloneContext({});

const block = (
  id: string,
  type: string,
  props: Record<string, unknown>
): BlockNode => ({ id, type, version: 1, props });

function page(...nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes } as BlockDocument;
}

async function markup(document: BlockDocument): Promise<string> {
  const stream = await renderToReadableStream(
    <PageRenderer document={document} blocks={blocks} context={context} />
  );
  return new Response(stream).text();
}

/** The first `h2` the page draws, as published. */
function firstHeading(html: string): string {
  return /<h2[^>]*>.*?<\/h2>/s.exec(html)?.[0] ?? "";
}

describe("a heading with a line break, published", () => {
  it("draws each break as a line break", async () => {
    const html = await markup(
      page(
        block("title", "core/heading", {
          text: "YOUR WORKING\nPARTNER.",
          level: "h2",
        })
      )
    );
    expect(firstHeading(html)).toMatch(/>YOUR WORKING<br\/>PARTNER\.<\/h2>$/);
  });

  it("draws a break written as \\r\\n or \\r as one line break", async () => {
    for (const text of ["YOUR WORKING\r\nPARTNER.", "YOUR WORKING\rPARTNER."]) {
      const html = await markup(
        page(block("title", "core/heading", { text, level: "h2" }))
      );
      expect(firstHeading(html)).toMatch(/>YOUR WORKING<br\/>PARTNER\.<\/h2>$/);
    }
  });

  it("draws a heading of very many lines", async () => {
    // Each line a child of the heading: as many as a stored document's size
    // allows must not run past how many arguments a call can take.
    const text = Array.from({ length: 70_000 }, () => "x").join("\n");
    const html = await markup(
      page(block("title", "core/heading", { text, level: "h2" }))
    );
    expect(firstHeading(html).split("<br/>")).toHaveLength(70_000);
  });

  it("draws every line of a heading of very many lines inside its link", async () => {
    // Inside its own link the heading draws a word's link as its words:
    // taking those out must not cut the lines a heading without a link
    // keeps, however many there are.
    const text = [...Array.from({ length: 70_000 }, () => "x"), "END"].join(
      "\n"
    );
    const html = await markup(
      page(
        block("title", "core/heading", {
          text,
          level: "h2",
          href: "https://example.com",
        })
      )
    );
    const lines = firstHeading(html).split("<br/>");
    expect(lines).toHaveLength(70_001);
    expect(lines.at(-1)).toMatch(/^END<\/a><\/h2>$/);
  });

  it("draws the words its outline reads, for a heading of very many word links inside its link", async () => {
    // Its outline and its anchor read the words through the one restriction
    // with the word links in; the page must draw the same words, not more.
    const links = Array.from({ length: 25_000 }, (_, index) => ({
      type: "link",
      url: "https://example.com/word",
      children: [
        { type: "text", text: index === 24_999 ? "END" : "w", format: 0 },
      ],
    }));
    const text = {
      root: {
        type: "root",
        children: [{ type: "paragraph", children: links }],
      },
    };
    const read = oneParagraphLines(text);
    // The fixture reaches the budget: the outline's words stop before END.
    expect(read.startsWith("w")).toBe(true);
    expect(read.endsWith("END")).toBe(false);
    const html = await markup(
      page(
        block("title", "core/heading", {
          text,
          level: "h2",
          href: "https://example.com",
        })
      )
    );
    expect(firstHeading(html).replace(/<[^>]*>/g, "")).toBe(read);
  });

  it("draws the break inside the heading's link", async () => {
    const html = await markup(
      page(
        block("title", "core/heading", {
          text: "YOUR WORKING\nPARTNER.",
          level: "h2",
          href: "https://example.com",
        })
      )
    );
    expect(firstHeading(html)).toMatch(
      /<a [^>]*href="https:\/\/example\.com"[^>]*>YOUR WORKING<br\/>PARTNER\.<\/a><\/h2>$/
    );
  });

  it("reads the break as a space in its anchor and the table of contents", async () => {
    const html = await markup(
      page(
        block("toc", "core/table-of-contents", {}),
        block("title", "core/heading", {
          text: "YOUR WORKING\nPARTNER.",
          level: "h2",
        })
      )
    );
    expect(firstHeading(html)).toContain('id="your-working-partner"');
    const toc = /<nav[^>]*>.*?<\/nav>/s.exec(html)?.[0] ?? "";
    expect(toc).toContain('href="#your-working-partner"');
    expect(toc).toContain(">YOUR WORKING PARTNER.<");
  });
});

describe("a heading bound to a field, published", () => {
  it("draws the field's words as before: a newline in them is not a break", async () => {
    // A break is the author's, typed into the heading. A field's value with
    // a newline in it was drawn on one line before breaks, and still is.
    const stream = await renderToReadableStream(
      <PageRenderer
        document={page({
          ...block("title", "core/heading", { text: "Own", level: "h2" }),
          bindings: { text: { $bind: "title" } },
        })}
        blocks={blocks}
        context={context}
        bindings={{ entry: { title: "From the\nentry" } }}
      />
    );
    const html = await new Response(stream).text();
    expect(firstHeading(html)).toMatch(/>From the\nentry<\/h2>$/);
  });
});

/** A stored heading with no break, as the page drew it before breaks. */
const STORED_HEADING =
  '<h2 class="nx-pb-1gso67mluts nx-bt-core--heading" id="a-section-title">A section title</h2>';

describe("a heading's anchor, made on its own", () => {
  it("reads a break as a space, as the outline does", () => {
    const node = block("title", "core/heading", {
      text: "YOUR WORKING\nPARTNER.",
    });
    expect(headingAnchors({}, node, "YOUR WORKING\nPARTNER.")).toEqual([
      "your-working-partner",
    ]);
  });
});

describe("a heading with no break, published", () => {
  it("is drawn exactly as before", async () => {
    const html = await markup(
      page(
        block("title", "core/heading", { text: "A section title", level: "h2" })
      )
    );
    expect(firstHeading(html)).toBe(STORED_HEADING);
  });
});

/**
 * A Text's paragraph as published on dev before headings took breaks: one
 * line, then a break written as \n, \r\n and \r, each drawn as <br/>.
 * Text's split is the same expression it was, now named `textLines`.
 */
const PUBLISHED_PARAGRAPHS = [
  '<p class="nx-pb-2cw6ydp7kll nx-bt-core--text">One line</p>',
  '<p class="nx-pb-2cw6ydp7kll nx-bt-core--text">One<br/>Two</p>',
  '<p class="nx-pb-2cw6ydp7kll nx-bt-core--text">One<br/>Two</p>',
  '<p class="nx-pb-2cw6ydp7kll nx-bt-core--text">One<br/>Two</p>',
];

describe("a Text's lines, published", () => {
  /** The first paragraph the page draws, as published. */
  const firstParagraph = (html: string) =>
    /<p[^>]*>.*?<\/p>/s.exec(html)?.[0] ?? "";

  it("draws as before, whichever way its breaks were written", async () => {
    // Text splits its lines with the same reading as a heading's breaks;
    // these are its words as published before headings took breaks.
    const drawn: string[] = [];
    for (const text of ["One line", "One\nTwo", "One\r\nTwo", "One\rTwo"]) {
      drawn.push(
        firstParagraph(await markup(page(block("p", "core/text", { text }))))
      );
    }
    expect(drawn).toEqual(PUBLISHED_PARAGRAPHS);
  });
});

describe("the heading's text field", () => {
  it("takes line breaks, so its editors break the line on Shift+Enter", () => {
    expect(takesLineBreaks(heading.props?.text)).toBe(true);
  });
});
