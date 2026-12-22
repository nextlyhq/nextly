/**
 * Links that move without a reload: where the page's context carries a link
 * component, a block's link to another page of the site is drawn with it, and
 * every other link (another site, a new tab, a file, the API) stays a plain
 * `<a>`. A context with none draws `<a>` everywhere, as before.
 */
import type {
  AnyBlockDefinition,
  BlockDocument,
  BlockNode,
} from "@nextlyhq/blocks-engine";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { createStandaloneContext, type PageContext } from "./context";
import { softNavigable, type LinkComponent } from "./link-element";
import { PageRenderer } from "./page-renderer";
import { createBlockResolver } from "./resolver";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

/** A stand-in for `next/link`: an `<a>` that says it was drawn soft. */
const SoftLink: LinkComponent = props =>
  createElement("a", { ...props, "data-soft": "" });

const block = (
  id: string,
  type: string,
  props: Record<string, unknown>
): BlockNode => ({ id, type, version: 1, props });

async function markup(
  context: PageContext,
  ...nodes: BlockNode[]
): Promise<string> {
  const document = { formatVersion: 1, kind: "page", nodes } as BlockDocument;
  const stream = await renderToReadableStream(
    <PageRenderer document={document} blocks={blocks} context={context} />
  );
  return new Response(stream).text();
}

/** Every `<a ...>` opening tag the page draws. */
const anchors = (html: string): string[] => html.match(/<a [^>]*>/g) ?? [];

const soft = { ...createStandaloneContext({}), link: SoftLink } as PageContext;

describe("softNavigable", () => {
  it.each([
    ["/about", true],
    ["/blog/a-post?page=2#top", true],
    ["/", true],
    ["https://example.com/about", false],
    ["//example.com/about", false],
    ["#section", false],
    ["mailto:hello@example.com", false],
    ["/feed.xml", false],
    ["/files/price-list.pdf", false],
    ["/api/forms/send", false],
    ["/admin", false],
    ["/uploads/photo.jpg", false],
    ["/_next/static/x", false],
    ["/apiary", true],
  ])("%s → %s", (href, expected) => {
    expect(softNavigable({ href })).toBe(expected);
  });

  it("leaves a new tab and a download plain", () => {
    expect(softNavigable({ href: "/about", target: "_blank" })).toBe(false);
    expect(softNavigable({ href: "/about", download: "" })).toBe(false);
    expect(softNavigable({ href: "/about", target: "_self" })).toBe(true);
  });
});

describe("a block's link, with a link component in the context", () => {
  it("draws a link to a page of the site with it", async () => {
    const html = await markup(
      soft,
      block("b", "core/button", { label: "Pricing", href: "/pricing" })
    );
    const [link] = anchors(html);
    expect(link).toContain('href="/pricing"');
    expect(link).toContain("data-soft");
  });

  it("keeps another site, a new tab and a file plain", async () => {
    const html = await markup(
      soft,
      block("x", "core/button", { label: "Out", href: "https://example.com" }),
      block("t", "core/button", {
        label: "Tab",
        href: "/about",
        target: "_blank",
      }),
      block("f", "core/button", { label: "File", href: "/price-list.pdf" })
    );
    const links = anchors(html);
    expect(links).toHaveLength(3);
    for (const link of links) expect(link).not.toContain("data-soft");
  });

  it("draws a heading's link with it", async () => {
    const html = await markup(
      soft,
      block("h", "core/heading", { text: "About", level: "h2", href: "/about" })
    );
    expect(anchors(html).filter(a => a.includes("data-soft"))).toHaveLength(1);
  });
});

describe("a block's link, with no link component", () => {
  it("draws a plain link, as before", async () => {
    const html = await markup(
      createStandaloneContext({}),
      block("b", "core/button", { label: "Pricing", href: "/pricing" })
    );
    const [link] = anchors(html);
    expect(link).toContain('href="/pricing"');
    expect(link).not.toContain("data-soft");
  });
});
