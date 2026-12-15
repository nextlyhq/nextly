/**
 * A heading's words with formatting inside them: bold, italic and links on
 * some of its words, stored as a one-paragraph value as a Text's are, and
 * published as ONE heading at its level with the formatting inside it.
 *
 * A heading stored as plain text, as every heading was before, is read as
 * words without formatting and drawn exactly as it was
 * (`heading-line-breaks.test.tsx` pins that markup); nothing rewrites it.
 * Everything that reads a heading's words (its anchor, the table of contents,
 * a linked card's name) reads the same words from a formatted one.
 */
import {
  isOneParagraphProp,
  TEXT_FORMAT,
  takesLineBreaks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
  type RichTextNode,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { heading } from "./blocks/heading";
import { createStandaloneContext } from "./context";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);
const context = createStandaloneContext({});

const words = (text: string, format = 0): RichTextNode => ({
  type: "text",
  text,
  format,
});

const link = (url: string, children: RichTextNode[]): RichTextNode => ({
  type: "link",
  url,
  children,
});

const paragraph = (...children: RichTextNode[]): RichTextValue => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

/** "Ready to take your Business Growth to the next level?", accented. */
const ACCENTED = paragraph(
  words("Ready to take your "),
  words("Business", TEXT_FORMAT.BOLD),
  words(" "),
  words("Growth", TEXT_FORMAT.ITALIC),
  words(" to the "),
  link("https://example.com/next", [words("next level")]),
  words("?")
);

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

/** Every heading element the page draws, as published. */
function headings(html: string): string[] {
  return html.match(/<h[1-6][^>]*>.*?<\/h[1-6]>/gs) ?? [];
}

describe("a heading with formatted words, published", () => {
  it("is one heading at its level with the bold, italic and link inside it", async () => {
    const html = await markup(
      page(block("title", "core/heading", { text: ACCENTED, level: "h3" }))
    );
    const drawn = headings(html);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toMatch(
      /^<h3[^>]*>Ready to take your <strong>Business<\/strong> <em>Growth<\/em> to the <a href="https:\/\/example\.com\/next">next level<\/a>\?<\/h3>$/
    );
  });

  it("draws a line break among formatted words", async () => {
    const html = await markup(
      page(
        block("title", "core/heading", {
          text: paragraph(
            words("YOUR", TEXT_FORMAT.BOLD),
            { type: "linebreak" },
            words("PARTNER.")
          ),
          level: "h2",
        })
      )
    );
    expect(headings(html)[0]).toMatch(
      /><strong>YOUR<\/strong><br\/>PARTNER\.<\/h2>$/
    );
  });

  it("reads the words, not the formatting, in its anchor and the table of contents", async () => {
    const html = await markup(
      page(
        block("toc", "core/table-of-contents", {}),
        block("title", "core/heading", { text: ACCENTED, level: "h2" })
      )
    );
    const id = "ready-to-take-your-business-growth-to-the-next-level";
    expect(headings(html)[0]).toContain(`id="${id}"`);
    const toc = /<nav[^>]*>.*?<\/nav>/s.exec(html)?.[0] ?? "";
    expect(toc).toContain(`href="#${id}"`);
    expect(toc).toContain(
      ">Ready to take your Business Growth to the next level?<"
    );
  });

  it("draws a heading with only formatting and no words as no heading", async () => {
    const html = await markup(
      page(
        block("title", "core/heading", {
          text: paragraph(words("", TEXT_FORMAT.BOLD)),
          level: "h2",
        })
      )
    );
    expect(headings(html)).toEqual([]);
  });
});

describe("a formatted heading with a link of its own", () => {
  it("draws its words inside its one link, a word's own link drawn as its words", async () => {
    // A link inside a link is not HTML: a browser takes the outer one apart.
    // The heading's own link (Content › Link) holds all its words, so a word
    // link inside it is drawn as its words, its bold and italic kept.
    const html = await markup(
      page(
        block("title", "core/heading", {
          text: ACCENTED,
          level: "h2",
          href: "https://example.com/all",
        })
      )
    );
    const drawn = headings(html)[0] ?? "";
    expect(drawn.match(/<a /g)).toHaveLength(1);
    expect(drawn).toMatch(
      /<a [^>]*href="https:\/\/example\.com\/all"[^>]*>Ready to take your <strong>Business<\/strong> <em>Growth<\/em> to the next level\?<\/a><\/h2>$/
    );
  });
});

describe("a heading bound to a field, with formatted words of its own", () => {
  it("draws the field's words, as a bound heading always has", async () => {
    const stream = await renderToReadableStream(
      <PageRenderer
        document={page({
          ...block("title", "core/heading", { text: ACCENTED, level: "h2" }),
          bindings: { text: { $bind: "title" } },
        })}
        blocks={blocks}
        context={context}
        bindings={{ entry: { title: "From the\nentry" } }}
      />
    );
    const html = await new Response(stream).text();
    expect(headings(html)[0]).toMatch(/>From the\nentry<\/h2>$/);
  });
});

describe("where a heading with a word link may go", () => {
  const model = (props: Record<string, unknown>) =>
    heading.contentModel?.(props as never);

  it("is interactive while a word links, as a Text drawing a link is", () => {
    expect(model({ text: ACCENTED })).toEqual({
      is: ["flow", "interactive"],
    });
  });

  it("is plain flow with formatting and no link", () => {
    expect(model({ text: paragraph(words("Bold", TEXT_FORMAT.BOLD)) })).toEqual(
      { is: ["flow"] }
    );
    expect(model({ text: "Plain words" })).toEqual({ is: ["flow"] });
  });

  it("stays a linked heading while it links as a whole", () => {
    expect(model({ text: ACCENTED, href: "https://example.com" })).toEqual({
      is: ["flow", "interactive", "linked-heading"],
    });
  });
});

describe("the heading's text field", () => {
  it("holds words with bold, italic and links, as a Text's does", () => {
    expect(isOneParagraphProp(heading.props?.text)).toBe(true);
  });

  it("still takes line breaks, still a line of text to a binding", () => {
    expect(takesLineBreaks(heading.props?.text)).toBe(true);
    expect(heading.props?.text?.type).toBe("text");
  });

  it("reads every stored heading as it is: no new version, nothing rewritten", () => {
    // Raising the version would run an upgrade over every stored heading;
    // a plain string is already words without formatting.
    expect(heading.version).toBe(1);
    expect(heading.migrate).toBeUndefined();
  });
});
