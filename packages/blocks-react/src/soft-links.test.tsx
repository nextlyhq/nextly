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
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { coreBlocks } from "./blocks";
import { createStandaloneContext, type PageContext } from "./context";
import { ListPages } from "./blocks/list-pages";
import { resolveLucideIcon } from "./icons/lucide";
import { drawLink, softNavigable, type LinkComponent } from "./link-element";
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
    ["/media/photo", false],
    // A relative address, a protocol-relative one and a full address on
    // this very site: plain, as the docs say.
    ["about", false],
    ["//example.com/about", false],
    ["http://localhost/about", false],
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

/** The opening tag of the first `<a>` whose href is `href`. */
const anchorTo = (html: string, href: string): string =>
  anchors(html).find(tag => tag.includes(`href="${href}"`)) ?? "";

describe("each linking block, with a link component in the context", () => {
  it("draws an image's link with it", async () => {
    const html = await markup(
      soft,
      block("i", "core/image", {
        src: "https://example.test/team.png",
        alt: "The team",
        href: "/team",
      })
    );
    expect(anchorTo(html, "/team")).toContain("data-soft");
  });

  it("draws an icon's link with it, keeping its name", async () => {
    const html = await markup(
      { ...soft, resolveIcon: resolveLucideIcon } as PageContext,
      block("c", "core/icon", {
        icon: "lucide:truck",
        label: "Delivery",
        href: "/delivery",
      })
    );
    const link = anchorTo(html, "/delivery");
    expect(link).toContain("data-soft");
    expect(link).toContain('aria-label="Delivery"');
  });

  it("draws a quote's source with it, and another site's plain", async () => {
    const own = await markup(
      soft,
      block("q", "core/quote", {
        text: "Simplicity.",
        source: "Our handbook",
        citeUrl: "/handbook",
      })
    );
    expect(anchorTo(own, "/handbook")).toContain("data-soft");
    const away = await markup(
      soft,
      block("q", "core/quote", {
        text: "Simplicity.",
        source: "The Eye of Osiris",
        citeUrl: "https://example.com/osiris",
      })
    );
    expect(anchorTo(away, "https://example.com/osiris")).not.toContain(
      "data-soft"
    );
  });

  it("draws a linked card's stretched link with it", async () => {
    const html = await markup(
      soft,
      block("k", "core/card", { link: "/pricing" })
    );
    expect(anchorTo(html, "/pricing")).toContain("data-soft");
  });

  it("keeps a new tab's target and rel on a plain link", async () => {
    const html = await markup(
      soft,
      block("b", "core/button", {
        label: "Tab",
        href: "/about",
        target: "_blank",
      })
    );
    const link = anchorTo(html, "/about");
    expect(link).toContain('target="_blank"');
    expect(link).toContain("rel=");
    expect(link).not.toContain("data-soft");
  });

  it("draws a menu's links and its dropdown's with it, the current page still marked", async () => {
    const html = await markup(
      { ...soft, pageAddress: "/services/repairs" } as PageContext,
      block("m", "core/menu", {
        links: [
          {
            id: "services",
            label: "Services",
            href: "/services",
            children: [
              { id: "repairs", label: "Repairs", href: "/services/repairs" },
            ],
          },
          { id: "contact", label: "Contact", href: "/contact" },
        ],
      })
    );
    const repairs = anchorTo(html, "/services/repairs");
    expect(repairs).toContain("data-soft");
    expect(repairs).toContain('aria-current="page"');
    expect(anchorTo(html, "/services")).toContain("data-soft");
    const contact = anchorTo(html, "/contact");
    expect(contact).toContain("data-soft");
    expect(contact).not.toContain("aria-current");
  });

  it("draws a list's page links with it, the current page still marked", async () => {
    const stream = await renderToReadableStream(
      <ListPages
        page={2}
        pages={3}
        href={page => `/blog?page=${String(page)}`}
        parts={{ nav: "nav", link: "link", current: "current", gap: "gap" }}
        linkComponent={SoftLink}
      />
    );
    const html = await new Response(stream).text();
    for (const page of [1, 2, 3]) {
      expect(anchorTo(html, `/blog?page=${String(page)}`)).toContain(
        "data-soft"
      );
    }
    expect(anchorTo(html, "/blog?page=2")).toContain('aria-current="page"');
  });
});

describe("a link component that adds the app's base path itself", () => {
  // Its own component: the shared stand-in is never given a base path.
  const based: LinkComponent = Object.assign(
    (props: Parameters<LinkComponent>[0]) => SoftLink(props),
    { basePath: "/site" }
  );
  const drawn = (href: string) =>
    renderToStaticMarkup(drawLink(based, { href }, "Go"));

  it("is handed an address carrying the base path without it", () => {
    expect(drawn("/site/about")).toBe('<a href="/about" data-soft="">Go</a>');
    expect(drawn("/site")).toBe('<a href="/" data-soft="">Go</a>');
    expect(drawn("/site?x=1")).toBe('<a href="/?x=1" data-soft="">Go</a>');
  });

  it("judges an address without the base path, so its API stays plain", () => {
    expect(drawn("/site/api/forms")).toBe('<a href="/site/api/forms">Go</a>');
  });

  it("leaves an address that only starts with the same letters as it is", () => {
    expect(drawn("/sitemap")).toBe('<a href="/sitemap" data-soft="">Go</a>');
  });
});
