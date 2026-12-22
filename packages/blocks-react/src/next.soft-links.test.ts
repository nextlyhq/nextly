/**
 * The page route's `links` option: `"soft"` hands the blocks `next/link` for
 * links to the site's own pages, prefetching as `linkPrefetch` says (Next.js's
 * own `"auto"` by default), and never for a page's working draft, which is
 * served to its author alone. Unset, every link stays a plain `<a>`.
 *
 * `next/link` is replaced by a stand-in that marks its `<a>` and writes the
 * prefetch it was handed, so the HTML says which links went through it.
 */
import { DOCUMENT_FORMAT_VERSION } from "@nextlyhq/blocks-engine";
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import type { ContentRouteConfig, RenderContext } from "nextly/runtime";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const handed: ContentRouteConfig<ReactElement>[] = [];

vi.mock("nextly/runtime", async importOriginal => {
  const actual = await importOriginal<typeof import("nextly/runtime")>();
  return {
    ...actual,
    createContentRoute: (config: ContentRouteConfig<ReactElement>) => {
      handed.push(config);
      return actual.createContentRoute(config);
    },
    readPublicSiteSettings: async () => {
      throw new Error("no site settings");
    },
  };
});

vi.mock("next/link", () => ({
  default: ({
    prefetch,
    children,
    ...rest
  }: {
    prefetch?: unknown;
    children?: ReactNode;
  }) =>
    createElement(
      "a",
      { ...rest, "data-next-link": "", "data-prefetch": String(prefetch) },
      children
    ),
}));

const { createBlocksPage } = await import("./next");
const { coreBlocks } = await import("./blocks");
const { createBlockResolver } = await import("./resolver");

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "in",
      type: "core/button",
      version: 1,
      props: { label: "Pricing", href: "/pricing" },
    },
    {
      id: "out",
      type: "core/button",
      version: 1,
      props: { label: "Elsewhere", href: "https://example.com/" },
    },
  ],
};

const ENTRY = { id: "p1", slug: "home", content: PAGE };
const CONTEXT: RenderContext = { collection: "pages", slug: "home" };

function reader() {
  return {
    find: vi.fn(async () => ({
      items: [ENTRY],
      meta: { total: 1, hasNext: false },
    })),
    findByID: vi.fn(async () => null),
    findSingle: vi.fn(async () => null),
    media: { findByID: vi.fn(async () => null) },
  };
}

async function html(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

/** The opening tag of the `<a>` whose href is `href`. */
function anchorTo(markup: string, href: string): string {
  return (
    [...markup.matchAll(/<a [^>]*>/g)]
      .map(match => match[0])
      .find(tag => tag.includes(`href="${href}"`)) ?? ""
  );
}

async function drawn(
  options: Record<string, unknown>,
  entry: Record<string, unknown> = ENTRY
): Promise<string> {
  createBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: reader() as never,
    blocks: createBlockResolver(coreBlocks),
    ...options,
  });
  const config = handed[0];
  return await html(await config!.render(entry as never, CONTEXT));
}

beforeEach(() => {
  handed.length = 0;
});

describe("the page route's links option", () => {
  it('draws a link to a page of the site with next/link under links: "soft"', async () => {
    const markup = await drawn({ links: "soft" });
    const inside = anchorTo(markup, "/pricing");
    expect(inside).toContain("data-next-link");
    expect(inside).toContain('data-prefetch="auto"');
    expect(anchorTo(markup, "https://example.com/")).not.toContain(
      "data-next-link"
    );
  });

  it("prefetches as linkPrefetch says", async () => {
    const markup = await drawn({ links: "soft", linkPrefetch: false });
    expect(anchorTo(markup, "/pricing")).toContain('data-prefetch="false"');
  });

  it("never prefetches from a working draft", async () => {
    const markup = await drawn(
      { links: "soft" },
      { ...ENTRY, _isWorkingDraft: true }
    );
    const inside = anchorTo(markup, "/pricing");
    expect(inside).toContain("data-next-link");
    expect(inside).toContain('data-prefetch="false"');
  });

  it("keeps every link plain without the option", async () => {
    const markup = await drawn({});
    expect(anchorTo(markup, "/pricing")).not.toBe("");
    expect(markup).not.toContain("data-next-link");
  });
});
