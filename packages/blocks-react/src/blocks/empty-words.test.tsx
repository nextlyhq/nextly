/**
 * A Heading, List or Quote with no words draws nothing on a page a visitor
 * is served or a preview, as an Image with no picture does, and on the
 * editor's canvas still draws, so its author can click it and type.
 *
 * - A Heading with no words is no element: an empty heading is announced by a
 *   screen reader as a heading with nothing in it.
 * - A List draws only its items with words, and nothing when none has any.
 * - A Quote with no words is nothing; a citation with no words is no
 *   citation element.
 * - Words that only spaces fill count as none, and so does a bound value
 *   that came to nothing.
 * - A Text is not changed: its published render stays as it was.
 *
 * @module blocks/empty-words.test
 */
import {
  DOCUMENT_FORMAT_VERSION,
  itemPropName,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext, type PageBindings } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from "./index";

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

const resolver = createBlockResolver(coreBlocks);

function page(...nodes: BlockNode[]): BlockDocument {
  return { formatVersion: DOCUMENT_FORMAT_VERSION, kind: "page", nodes };
}

/**
 * The page as a visitor is served it (a preview draws the same way, with no
 * author looking), or as the editor's canvas draws it.
 */
async function draw(
  document: BlockDocument,
  where: "published" | "canvas",
  bindings?: PageBindings
): Promise<string> {
  return await renderToHtml(
    <PageRenderer
      document={document}
      blocks={resolver}
      siteStyles={false}
      {...(bindings === undefined ? {} : { bindings })}
      {...(where === "canvas" ? { nodeAttribute: true } : {})}
      context={createStandaloneContext({
        resolveEntryPath: () => Promise.resolve("/posts/first"),
        ...(where === "canvas" ? { diagnostics: true } : {}),
      })}
    />
  );
}

function heading(
  props: Record<string, unknown>,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return {
    id: "h",
    type: "core/heading",
    version: 1,
    props: { level: "h2", ...props },
    ...extra,
  };
}

function list(props: Record<string, unknown>): BlockNode {
  return { id: "l", type: "core/list", version: 1, props };
}

function quote(
  props: Record<string, unknown>,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return { id: "q", type: "core/quote", version: 2, props, ...extra };
}

/** Every list item's words, in order. */
function itemsIn(html: string): string[] {
  return [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(
    match => match[1] ?? ""
  );
}

describe("a Heading with no words, published", () => {
  it.each([
    ["empty", ""],
    ["only spaces", "  \n\t "],
    ["absent", undefined],
  ])("draws no heading element when its words are %s", async (_, words) => {
    const html = await draw(
      page(heading(words === undefined ? {} : { text: words })),
      "published"
    );
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).not.toContain("nx-bt-core--heading");
  });

  it("draws no heading or link when it links by address", async () => {
    const html = await draw(
      page(heading({ text: "", href: "/docs" })),
      "published"
    );
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).not.toContain("<a");
  });

  it("draws no heading or link when it links to an entry", async () => {
    const html = await draw(
      page(heading({ text: " ", entryCollection: "posts", entryId: "1" })),
      "published"
    );
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).not.toContain("<a");
  });

  it("still draws a heading with words", async () => {
    // The control: the same path draws one that has them.
    const html = await draw(page(heading({ text: "Our work" })), "published");
    expect(html).toMatch(/<h2[^>]*>Our work<\/h2>/);
  });

  it("draws nothing when its bound value comes to nothing", async () => {
    const bound = { bindings: { text: { $bind: "title" } } };
    for (const title of ["", "   "]) {
      const html = await draw(page(heading({ text: "" }, bound)), "published", {
        entry: { title },
      });
      expect(html).not.toMatch(/<h[1-6]/);
    }
    // The control: the binding fills it.
    const filled = await draw(page(heading({ text: "" }, bound)), "published", {
      entry: { title: "From the entry" },
    });
    expect(filled).toMatch(/<h2[^>]*>From the entry<\/h2>/);
  });
});

describe("a List, published", () => {
  it("draws only its items with words", async () => {
    const html = await draw(
      page(list({ kind: "unordered", items: ["One", "", "  ", "Two"] })),
      "published"
    );
    expect(itemsIn(html)).toEqual(["One", "Two"]);
  });

  it("counts a numbered list's items with words only", async () => {
    const html = await draw(
      page(list({ kind: "ordered", items: ["", "First", "Second"], start: 3 })),
      "published"
    );
    expect(html).toMatch(
      /<ol[^>]*start="3"[^>]*><li>First<\/li><li>Second<\/li><\/ol>/
    );
  });

  it.each([
    ["one empty item, as a new List is placed", [""]],
    ["items of only spaces", [" ", "\n"]],
    ["no items", []],
    ["a stored value that is not a list", "one, two"],
  ])("draws nothing for %s", async (_, items) => {
    for (const kind of ["unordered", "ordered", "checks", "none"]) {
      const html = await draw(page(list({ kind, items })), "published");
      expect(html).not.toMatch(/<[ou]l/);
      expect(html).not.toContain("<li");
      expect(html).not.toContain("nx-bt-core--list");
    }
  });
});

describe("a Quote, published", () => {
  it.each([
    ["empty", ""],
    ["only spaces", "   "],
  ])("draws nothing when its words are %s", async (_, words) => {
    const html = await draw(page(quote({ text: words })), "published");
    expect(html).not.toContain("<blockquote");
    expect(html).not.toContain("nx-bt-core--quote");
  });

  it("draws nothing for an empty quote even with someone to attribute it to", async () => {
    const html = await draw(
      page(quote({ text: "", attribution: "Ada", source: "A Book" })),
      "published"
    );
    expect(html).not.toContain("<blockquote");
    expect(html).not.toContain("<figure");
    expect(html).not.toContain("Ada");
  });

  it("draws no citation when its citation has no words", async () => {
    const html = await draw(
      page(quote({ text: "Words", attribution: "  ", source: " " })),
      "published"
    );
    expect(html).toMatch(/<blockquote[^>]*><p>Words<\/p><\/blockquote>/);
    expect(html).not.toContain("<figure");
    expect(html).not.toContain("<figcaption");
    expect(html).not.toContain("<cite");
    expect(html).not.toContain("data-nx-quote-dash");
  });

  it("draws only the part of its citation with words", async () => {
    const named = await draw(
      page(quote({ text: "Words", attribution: "Ada", source: "  " })),
      "published"
    );
    expect(named).toMatch(
      /<figcaption[^>]*><span[^>]*><\/span>Ada<\/figcaption>/
    );
    expect(named).not.toContain("<cite");

    const sourced = await draw(
      page(quote({ text: "Words", attribution: " ", source: "A Book" })),
      "published"
    );
    expect(sourced).toMatch(
      /<figcaption[^>]*><cite>A Book<\/cite><\/figcaption>/
    );
    expect(sourced).not.toContain("data-nx-quote-dash");
  });

  it("draws nothing when its bound words come to nothing", async () => {
    const html = await draw(
      page(
        quote(
          { text: "", attribution: "Ada" },
          { bindings: { text: { $bind: "summary" } } }
        )
      ),
      "published",
      { entry: { summary: "" } }
    );
    expect(html).not.toContain("<blockquote");
  });
});

describe("a Text with no words, published", () => {
  it("is drawn as it was", async () => {
    const text: BlockNode = {
      id: "t",
      type: "core/text",
      version: 2,
      props: {
        text: {
          root: {
            type: "root",
            children: [{ type: "paragraph", children: [] }],
          },
        },
      },
    };
    const html = await draw(page(text), "published");
    expect(html).toContain("nx-bt-core--text");
  });
});

describe("text blocks with no words, on the canvas", () => {
  it("draws an empty Heading, addressed as the node", async () => {
    const html = await draw(page(heading({ text: "" })), "canvas");
    expect(html).toMatch(/<h2[^>]*data-nx-node="h"[^>]*>/);
  });

  it("draws a new List's one empty item, so it can be typed in", async () => {
    const html = await draw(page(list({ items: [""] })), "canvas");
    expect(html).toContain(`<li data-nx-prop="${itemPropName("items", 0)}">`);
  });

  it("draws every item of a List, each at its own address", async () => {
    const html = await draw(
      page(list({ items: ["One", "", "Two"] })),
      "canvas"
    );
    expect(itemsIn(html)).toEqual(["One", "", "Two"]);
    expect(html).toContain(
      `<li data-nx-prop="${itemPropName("items", 2)}">Two</li>`
    );
  });

  it("draws an empty Quote", async () => {
    const html = await draw(page(quote({ text: "" })), "canvas");
    expect(html).toMatch(/<blockquote[^>]*data-nx-node="q"[^>]*>/);
  });

  it("draws a Quote's citation as it is stored", async () => {
    const html = await draw(
      page(quote({ text: "", attribution: " " })),
      "canvas"
    );
    expect(html).toContain("<figcaption");
  });
});
