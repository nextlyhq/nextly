/**
 * A route given no `hostPolicy.remotePatterns` or `limits` of its own draws
 * its pages under the ones the page builder offers on the instance
 * (`pageBuilder({ remotePatterns, limits })`), so a site states them once and
 * the editor's canvas and the published page enforce the same values. A
 * route's own value wins, and a route whose value differs is told so once.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { throughBoundary } from "./__tests__/through-boundary";
import { coreBlocks } from "./blocks";
import { createBlocksPage, type DerivedPageSeo } from "./next";
import { blocksRouteConfig } from "./next-blocks-route";
import type { PageRendererProps } from "./page-renderer";
import {
  createBlockResolver,
  offeredSiteRenderOptions,
  SITE_PAGE_DATA_LIMIT_SERVICE,
  SITE_RENDER_OPTIONS_SERVICE,
} from "./resolver";

/** What the process's instance offers its routes, per test. */
let offered: Record<string, Record<string, unknown>> | "no instance" = {};

vi.mock("nextly/runtime", async importOriginal => ({
  ...(await importOriginal<typeof import("nextly/runtime")>()),
  requireNextly: () => {
    if (offered === "no instance") {
      throw new Error("Nextly services not initialized.");
    }
    return { plugins: offered };
  },
}));

afterEach(() => {
  offered = {};
  vi.restoreAllMocks();
});

const document: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [],
};

const reader = {
  find: vi.fn(async () => ({
    items: [{ id: "1", slug: "about", content: document }],
    meta: {},
  })),
  findByID: vi.fn(async () => null),
  media: { findByID: vi.fn(async () => null) },
};

const sitePatterns = [
  { protocol: "https" as const, hostname: "cdn.site.example" },
];
const siteLimits = { maxDepth: 6, maxNodes: 900, maxBytes: 300_000 };

/** The options as the page builder offers them. */
function offerOptions(options: Record<string, unknown>): void {
  offered = {
    [SITE_RENDER_OPTIONS_SERVICE.plugin]: {
      [SITE_RENDER_OPTIONS_SERVICE.service]: options,
    },
  };
}

/** A route over one page, with `config` on top. */
function routeWith(config: Partial<Parameters<typeof createBlocksPage>[0]>) {
  return createBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: reader as never,
    blocks: createBlockResolver([]),
    ...config,
  });
}

/** What the page's renderer is handed, for one render of `route`. */
async function drawnProps(
  route: ReturnType<typeof routeWith>
): Promise<PageRendererProps> {
  const element = (await throughBoundary(
    route.ContentPage({ params: { slug: ["about"] } })
  )) as ReactElement<PageRendererProps>;
  return element.props;
}

describe("a route's remote hosts and document limits", () => {
  it("are the page builder's, where the route states none", async () => {
    offerOptions({ remotePatterns: sitePatterns, limits: siteLimits });
    const props = await drawnProps(routeWith({}));
    expect(props.hostPolicy?.remotePatterns).toEqual(sitePatterns);
    expect(props.limits).toEqual(siteLimits);
  });

  it("keep the route's other host decisions beside the page builder's hosts", async () => {
    offerOptions({ remotePatterns: sitePatterns });
    const props = await drawnProps(
      routeWith({
        hostPolicy: { trustedFrameOrigins: ["https://player.example"] },
      })
    );
    expect(props.hostPolicy).toEqual({
      trustedFrameOrigins: ["https://player.example"],
      remotePatterns: sitePatterns,
    });
  });

  it("are the route's own, where it states them, and it is told once that they differ", async () => {
    offerOptions({ remotePatterns: sitePatterns, limits: siteLimits });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ownPatterns = [{ hostname: "own.example" }];
    const ownLimits = { maxDepth: 4, maxNodes: 50, maxBytes: 10_000 };
    const route = routeWith({
      hostPolicy: { remotePatterns: ownPatterns },
      limits: ownLimits,
    });
    const props = await drawnProps(route);
    expect(props.hostPolicy?.remotePatterns).toEqual(ownPatterns);
    expect(props.limits).toEqual(ownLimits);
    await drawnProps(route);
    const told = warn.mock.calls.map(call => String(call[0]));
    expect(told).toHaveLength(2);
    expect(told.some(line => line.includes("`limits`"))).toBe(true);
    expect(
      told.some(line => line.includes("`hostPolicy.remotePatterns`"))
    ).toBe(true);
  });

  it("are the route's own without a word, where they match the page builder's", async () => {
    offerOptions({ remotePatterns: sitePatterns, limits: siteLimits });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const props = await drawnProps(
      routeWith({
        hostPolicy: { remotePatterns: [...sitePatterns] },
        limits: { ...siteLimits },
      })
    );
    expect(props.limits).toEqual(siteLimits);
    expect(warn).not.toHaveBeenCalled();
  });

  it("are the page builder's of the route's own instance, where its reader is one", async () => {
    // The process's instance offers one site's options; the route reads
    // through another site's instance, which offers its own.
    offerOptions({ limits: siteLimits });
    const ownLimits = { maxDepth: 5, maxNodes: 60, maxBytes: 20_000 };
    const props = await drawnProps(
      routeWith({
        nextly: {
          ...reader,
          plugins: {
            [SITE_RENDER_OPTIONS_SERVICE.plugin]: {
              [SITE_RENDER_OPTIONS_SERVICE.service]: { limits: ownLimits },
            },
          },
        } as never,
      })
    );
    expect(props.limits).toEqual(ownLimits);
  });

  it("come from the same instance as the page data limit", async () => {
    // The process's instance offers one site's limit; the route's own
    // instance offers its own, which the route takes, as for its limits.
    offered = {
      [SITE_PAGE_DATA_LIMIT_SERVICE.plugin]: {
        [SITE_PAGE_DATA_LIMIT_SERVICE.service]: { maxQueries: 20 },
      },
    };
    const props = await drawnProps(
      routeWith({
        nextly: {
          ...reader,
          plugins: {
            [SITE_PAGE_DATA_LIMIT_SERVICE.plugin]: {
              [SITE_PAGE_DATA_LIMIT_SERVICE.service]: { maxQueries: 7 },
            },
          },
        } as never,
      })
    );
    const budget = props.context?.queries as
      | { report(): { cap: number } }
      | undefined;
    expect(budget?.report().cap).toBe(7);
  });

  it("are left unset where the page builder offers none, as before", async () => {
    const props = await drawnProps(routeWith({}));
    expect(props).not.toHaveProperty("hostPolicy");
    expect(props.limits).toBeUndefined();
  });

  it("are left unset where the process has no instance registered", async () => {
    offered = "no instance";
    const props = await drawnProps(routeWith({}));
    expect(props).not.toHaveProperty("hostPolicy");
    expect(props.limits).toBeUndefined();
  });
});

describe("the page builder's offered render options", () => {
  it("keep an empty host list, which allows no remote host", () => {
    offerOptions({ remotePatterns: [] });
    expect(
      offeredSiteRenderOptions(
        offered as Record<string, Record<string, unknown>>
      )
    ).toEqual({ remotePatterns: [] });
  });

  it("read a host list that is not a list as one allowing no remote host", () => {
    // A security control fails toward refusing, as the editor's canvas
    // reads the same value: never toward no policy at all.
    offerOptions({ remotePatterns: "cdn.example" });
    expect(
      offeredSiteRenderOptions(
        offered as Record<string, Record<string, unknown>>
      )
    ).toEqual({ remotePatterns: [] });
  });

  it.each([
    ["limits missing a bound", { limits: { maxDepth: 6, maxNodes: 900 } }],
    [
      "limits that are not numbers",
      { limits: { ...siteLimits, maxBytes: "1" } },
    ],
  ])("leave out %s", (_name, options) => {
    offerOptions(options);
    expect(
      offeredSiteRenderOptions(
        offered as Record<string, Record<string, unknown>>
      )
    ).toEqual({});
  });

  it("are nothing where no page builder offers them", () => {
    expect(offeredSiteRenderOptions({})).toEqual({});
  });
});

/** A route over one stored page, its document `content`, with the core blocks. */
function coreRouteOver(content: BlockDocument) {
  return {
    collections: ["pages"],
    field: "content",
    nextly: {
      ...reader,
      find: vi.fn(async () => ({
        items: [{ id: "1", slug: "about", content }],
        meta: {},
      })),
    } as never,
    blocks: createBlockResolver(coreBlocks),
  };
}

describe("a page's metadata", () => {
  const imageFrom = (src: string): BlockDocument => ({
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "i", type: "core/image", version: 1, props: { src } }],
  });

  /** The share image the route derives for the page. */
  async function derivedImage(content: BlockDocument): Promise<unknown> {
    let seen: DerivedPageSeo | undefined;
    const route = createBlocksPage({
      ...coreRouteOver(content),
      metadata: (_entry, _context, derived) => {
        seen = derived;
        return {};
      },
    });
    await route.generateMetadata({ params: { slug: ["about"] } });
    return seen?.image;
  }

  it("names no share image from a host the page builder does not allow", async () => {
    offerOptions({ remotePatterns: sitePatterns });
    expect(
      await derivedImage(imageFrom("https://cdn.refused.example/a.png"))
    ).toBeUndefined();
  });

  it("names a share image from a host the page builder allows", async () => {
    // The control: the same derivation keeps an allowed host's image.
    offerOptions({ remotePatterns: sitePatterns });
    expect(
      await derivedImage(imageFrom("https://cdn.site.example/a.png"))
    ).toBe("https://cdn.site.example/a.png");
  });
});

describe("a page's list pages", () => {
  /** Two headings, then a list split into pages: the third node. */
  const listThird: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      { id: "h1", type: "core/heading", version: 1, props: { text: "One" } },
      { id: "h2", type: "core/heading", version: 1, props: { text: "Two" } },
      {
        id: "list",
        type: "core/collection-loop",
        version: 1,
        props: { collection: "posts", paginate: true },
      },
    ],
  };

  /** How many pages the route serves the list in, or null for none. */
  async function listPagesOf(): Promise<number | null | undefined> {
    const route = blocksRouteConfig(coreRouteOver(listThird), true);
    return await route.listPages?.(
      { id: "1", slug: "about", content: listThird },
      { collection: "pages", slug: ["about"] } as never
    );
  }

  it("are none where the page builder's limits leave the list undrawn", async () => {
    offerOptions({ limits: { ...siteLimits, maxNodes: 2 } });
    expect(await listPagesOf()).toBeNull();
  });

  it("are counted where the list is within the limits", async () => {
    // The control: under the engine's limits the list is drawn and paged.
    expect(await listPagesOf()).not.toBeNull();
  });
});
