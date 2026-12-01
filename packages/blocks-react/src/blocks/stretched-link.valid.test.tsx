/**
 * The published HTML of linked containers stays valid: no link or button
 * inside a link, whatever a linked Box, Card or Column holds.
 *
 * Judged by an HTML validator (`html-validate`) over the pages the render
 * tests draw, with the rules about what an element may hold and the names
 * links and buttons need, so a finding outside them never floods the result.
 * The control: the old markup, a link wrapping a Button, is refused by the
 * same rules, so a clean result means the rules looked.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { HtmlValidate } from "html-validate";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from "./index";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

const validator = new HtmlValidate({
  root: true,
  rules: {
    // What an element may hold, and where it may sit: a link or a button
    // inside a link, a block inside a phrase.
    "element-permitted-content": "error",
    "element-permitted-parent": "error",
    "element-permitted-occurrences": "error",
    "element-required-content": "error",
    // Every link and button has a name a screen reader reads.
    "wcag/h30": "error",
    "text-content": "error",
    "no-dup-id": "error",
  },
});

const node = (
  id: string,
  type: string,
  props: Record<string, unknown>,
  children: BlockNode[] = []
): BlockNode => ({
  id,
  type,
  version: 1,
  props,
  ...(children.length === 0 ? {} : { slots: { children } }),
});

/** A paragraph of rich text holding one link. */
const LINKED_PASSAGE = {
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "link",
            url: "/terms",
            children: [{ type: "text", text: "Read the terms" }],
          },
        ],
      },
    ],
  },
};

/**
 * A page's markup as a visitor's document holds it: React's streaming
 * scripts set aside, and the stylesheet React hoists into the head taken out
 * of the body it is streamed beside.
 */
async function documentOf(nodes: BlockNode[]): Promise<string> {
  const stream = await renderToReadableStream(
    <PageRenderer
      document={{ formatVersion: DOCUMENT_FORMAT_VERSION, kind: "page", nodes }}
      blocks={blocks}
      context={createStandaloneContext({
        resolveEntryPath: async () => "/pricing",
      })}
    />
  );
  await stream.allReady;
  const html = (await new Response(stream).text())
    .replace(/<script>[\s\S]*?<\/script>/g, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/g, "")
    .replace(/<link rel="preload"[^>]*>/g, "");
  return `<!doctype html><html lang="en"><head><title>Page</title></head><body>${html}</body></html>`;
}

/** Each finding as `rule: message`, for a readable failure. */
async function findings(html: string): Promise<string[]> {
  const report = await validator.validateString(html);
  return report.results.flatMap(result =>
    result.messages.map(message => `${message.ruleId}: ${message.message}`)
  );
}

const PAGES: readonly (readonly [string, BlockNode[]])[] = [
  [
    "a linked Card holding a heading, words and a Button",
    [
      node("k", "core/card", { as: "article", link: "/pricing" }, [
        node("h", "core/heading", { text: "Pricing plans", level: "h3" }),
        node("t", "core/text", { text: "Simple monthly plans." }),
        node("b", "core/button", {
          label: "Start free trial",
          href: "/signup",
        }),
      ]),
    ],
  ],
  [
    "a linked Box holding a Rich text with a link",
    [
      node("x", "core/box", { link: "/about" }, [
        node("r", "core/rich-text", { content: LINKED_PASSAGE }),
      ]),
    ],
  ],
  [
    "a linked Box inside a linked Card",
    [
      node("k", "core/card", { link: "/outer" }, [
        node("h", "core/heading", { text: "Outer", level: "h3" }),
        node("x", "core/box", { link: "/inner" }, [
          node("i", "core/heading", { text: "Inner", level: "h4" }),
        ]),
      ]),
    ],
  ],
  [
    "linked Columns",
    [
      node("row", "core/columns", {}, [
        node("c1", "core/column", { link: "/fast" }, [
          node("h1", "core/heading", { text: "Fast", level: "h3" }),
        ]),
        node("c2", "core/column", { link: "/secure" }, [
          node("h2", "core/heading", { text: "Secure", level: "h3" }),
        ]),
      ]),
    ],
  ],
  [
    "a linked Card linking to an entry, with no heading",
    [
      node("k", "core/card", { entryCollection: "pages", entryId: "p-1" }, [
        node("t", "core/text", { text: "No heading" }),
      ]),
    ],
  ],
];

describe("linked containers publish valid HTML", () => {
  it.each(PAGES)("for %s", async (_, nodes) => {
    expect(await findings(await documentOf(nodes))).toEqual([]);
  });

  // Why a linked container counts as interactive content for what may hold
  // it: it holds a link, so a block drawn as a link around it would nest one
  // link in another. The placement rule refuses that pair
  // (`placement.test.tsx`), and this is the markup it would have made.
  it("refuses a linked Box drawn inside a link, and passes the same Box unlinked", async () => {
    const inLink = async (props: Record<string, unknown>) => {
      const page = await documentOf([
        node("x", "core/box", props, [
          node("h", "core/heading", { text: "Inner", level: "h3" }),
        ]),
      ]);
      return findings(
        page.replace(
          /<body>([\s\S]*)<\/body>/,
          '<body><a href="/outer">$1</a></body>'
        )
      );
    };
    expect(await inLink({ link: "/inner" })).toContainEqual(
      expect.stringMatching(/^element-permitted-content: /)
    );
    // The control: the same Box with no link sits in a link validly, so the
    // refusal above is the Box's own link.
    expect(await inLink({})).toEqual([]);
  });

  // The control: the markup a linked Card was drawn with before, its root a
  // link around a Button, is refused by the same rules.
  it("refuses a link wrapping a link, as the old markup did", async () => {
    const old =
      '<!doctype html><html lang="en"><head><title>Page</title></head><body>' +
      '<a class="nx-card" href="/pricing"><h3>Pricing plans</h3>' +
      '<a href="/signup">Start free trial</a></a></body></html>';
    expect(await findings(old)).toContainEqual(
      expect.stringMatching(/^element-permitted-content: /)
    );
  });
});
