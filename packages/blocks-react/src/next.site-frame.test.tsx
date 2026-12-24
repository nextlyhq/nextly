/**
 * The site frame draws the site's own header and footer around a page
 * written in code, through the page route's own drawing, and the page route
 * and the frame both draw one main landmark with a skip link to it.
 *
 * Driven as the route's tests drive it (`next.layouts.test.ts`): a reader
 * over a Layout store and a component store, the real content route and the
 * real cached reads, observed.
 */
import { createRequire } from "node:module";

import {
  DOCUMENT_FORMAT_VERSION,
  defineBlock,
  defineNamedQuery,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { coreBlocks } from "./blocks";
import { createBlockResolver } from "./resolver";
import { throughBoundary } from "./__tests__/through-boundary";

const cached = vi.fn();

/** Next.js's record of the render under way, as its server code sets it. */
const { workUnitAsyncStorage } = createRequire(import.meta.url)(
  "next/dist/server/app-render/work-unit-async-storage.external.js"
) as { workUnitAsyncStorage: { run<T>(store: unknown, run: () => T): T } };

vi.mock("nextly/runtime", async importActual => {
  const actual = await importActual<typeof import("nextly/runtime")>();
  return {
    ...actual,
    cachedFind: vi.fn(
      async (reader: () => Promise<unknown>, options: unknown) => {
        cached(options);
        return await workUnitAsyncStorage.run(
          { type: "cache" },
          async () => await reader()
        );
      }
    ),
    releaseBoundedRevalidate: vi.fn(async () => 42),
    // A site whose languages other than its default are served under a
    // prefix, as its i18n settings would make the address.
    servedAddress: vi.fn(
      async (
        path: string,
        language: { locale?: string; fromSegment: boolean }
      ) =>
        language.fromSegment && language.locale !== undefined
          ? `/${language.locale}${path}`
          : path
    ),
    // The start a frame waits for where its route reads through no reader of
    // its own; a case stands in a failing one.
    requireNextlyOnceStarted: vi.fn(async () => ({})),
    bindingFieldShapes: vi.fn(async () => [{ name: "title", type: "text" }]),
    createPublicReader: (
      ...[source, binding]: Parameters<typeof actual.createPublicReader>
    ) =>
      actual.createPublicReader(source, {
        ...binding,
        declarations: { hiddenFields: () => [] },
      }),
  };
});

// `next/link` marks the links it draws, so the frame can be read for which
// moved softly. Only a route given `links: "soft"` draws any.
vi.mock("next/link", () => ({
  default: ({
    prefetch: _prefetch,
    children,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("a", { ...rest, "data-next-link": "" }, children),
}));

/** What each routed page's forms were worked out as, in drawing order. */
const formsDrawn: { page: { returnTo: string } }[] = [];

vi.mock("./next-forms", async importActual => {
  const actual = await importActual<typeof import("./next-forms")>();
  return {
    ...actual,
    routedFormsFor: async (
      ...args: Parameters<typeof actual.routedFormsFor>
    ) => {
      const forms = await actual.routedFormsFor(...args);
      if (forms !== undefined) formsDrawn.push(forms);
      return forms;
    },
  };
});

const { createBlocksPage, createSiteFrame } = await import("./next");
const { SITE_FORMS_SERVICE } = await import("./resolver");
const { resetFrameWarnings } = await import("./next-frame-warnings");
const { nextlyTags, requireNextlyOnceStarted } = await import("nextly/runtime");

const SETTINGS = "page-builder-settings";
const LAYOUTS = "layouts";

const doc = (nodes: unknown[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: nodes as BlockDocument["nodes"],
});

const definition = (nodes: unknown[]): unknown => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes,
});

const heading = (id: string, text: string, extra: object = {}) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
  ...extra,
});

/** A block whose render throws: a bug in a header block, not an outage. */
const boom = defineBlock({
  name: "test/boom",
  version: 1,
  description: "Throws.",
  example: { props: {} },
  render: () => {
    throw new Error("header block failure");
  },
});

const COMPONENTS: Record<string, unknown> = {
  "main-header": definition([heading("mh", "Main header")]),
  "main-footer": definition([heading("mf", "Main footer")]),
  "promo-header": definition([heading("ph", "Promo header")]),
  "draft-header": definition([heading("dh", "Draft header")]),
  "broken-header": definition([
    { id: "bx", type: "test/boom", version: 1, props: {} },
    heading("bh", "Still drawn"),
  ]),
  // A menu with typed links to the account's pages.
  "menu-header": definition([
    {
      id: "menu",
      type: "core/menu",
      version: 1,
      props: {
        links: [
          { id: "orders", label: "Orders", href: "/account/orders" },
          { id: "account", label: "Account", href: "/account" },
          { id: "shop", label: "Shop", href: "/shop" },
        ],
      },
    },
  ]),
  // A header with a list whose rows come from a named query.
  "query-header": definition([
    {
      id: "ql",
      type: "core/collection-loop",
      version: 1,
      props: {
        namedQuery: { name: "promotions.current", params: {} },
        limit: 3,
      },
      slots: {
        children: [heading("qi", "A promotion")],
        empty: [heading("qe", "No promotions now")],
      },
    },
  ]),
  // A header whose own Section is set to draw a `main`.
  "main-section-header": definition([
    {
      id: "hs",
      type: "core/section",
      version: 1,
      props: { as: "main" },
      slots: { default: [heading("hh", "Header in a main")] },
    },
  ]),
  // The same heading with no binding: its stored words are drawn.
  "unbound-header": definition([heading("tu", "Literal title")]),
  // A heading bound to the page's title: a page written in code has none.
  "bound-header": definition([
    heading("tb", "Literal title", {
      bindings: { text: { $bind: "title", fallback: "Untitled page" } },
    }),
  ]),
  // The same binding with no fallback.
  "bound-no-fallback-header": definition([
    heading("tn", "Literal title", {
      bindings: { text: { $bind: "title" } },
    }),
  ]),
};

/** Components with no published row. */
const DRAFT_ONLY = ["draft-header"];

interface FindArgs {
  collection: string;
  where?: Record<string, { equals?: unknown; in?: unknown }>;
  status?: string;
}

/** A reader over the site's Layouts and components; a slug is a component's id here. */
function siteReader(defaultHeader = "main-header") {
  const published = (id: string, status: string | undefined) =>
    Object.hasOwn(COMPONENTS, id) &&
    (status !== "published" || !DRAFT_ONLY.includes(id));
  return {
    find: vi.fn(async (args: FindArgs) => {
      if (args.collection === "components") {
        const slug = args.where?.slug?.equals;
        if (typeof slug === "string") {
          return {
            items: published(slug, args.status) ? [{ id: slug }] : [],
            meta: {},
          };
        }
        const ids = (args.where?.id?.in ?? []) as string[];
        return {
          items: ids
            .filter(id => published(id, args.status))
            .map(id => ({ id, content: COMPONENTS[id] })),
          meta: {},
        };
      }
      // A collection with no entries, for a list that draws its empty state.
      if (args.collection === "posts") return { items: [], meta: {} };
      if (args.collection === LAYOUTS) {
        const ids = (args.where?.id?.in ?? []) as string[];
        return {
          items: ids
            .filter(id => id === "main")
            .map(id => ({
              id,
              areas: [
                { area: "header", component: defaultHeader },
                { area: "footer", component: "main-footer" },
              ],
            })),
          meta: {},
        };
      }
      return {
        items: [
          {
            id: "p1",
            slug: "about",
            title: "Entry title",
            content: doc([heading("p", "Page body")]),
          },
        ],
        meta: {},
      };
    }),
    findByID: vi.fn(async () => null),
    media: { findByID: vi.fn(async () => null) },
  };
}

const PAGES = (reader = siteReader(), extra: Record<string, unknown> = {}) => ({
  collections: ["pages"],
  field: "content",
  nextly: reader as never,
  blocks: createBlockResolver([
    ...coreBlocks,
    boom as AnyBlockDefinition,
  ] as AnyBlockDefinition[]),
  styleContext: { breakpoints: { viewport: [], container: [] } },
  layouts: { readDefault: vi.fn(async () => "main"), singles: [SETTINGS] },
  ...extra,
});

/** The frame around a page written in code, as HTML. */
async function framed(
  props: Record<string, unknown> = {},
  pages = PAGES()
): Promise<string> {
  cached.mockClear();
  const { SiteFrame } = createSiteFrame(pages as never);
  const element = await SiteFrame({
    children: <p id="coded">Coded page</p>,
    ...props,
  });
  return renderToStaticMarkup(element as ReactElement);
}

/**
 * The frame as HTML, waiting for blocks that draw asynchronously (a menu
 * reading its links), as a server streams them.
 */
async function framedStreamed(
  props: Record<string, unknown>,
  pages = PAGES()
): Promise<string> {
  const { SiteFrame } = createSiteFrame(pages as never);
  const element = await SiteFrame({
    children: <p id="coded">Coded page</p>,
    ...props,
  });
  const stream = await renderToReadableStream(element as ReactElement, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

/** A page of the route, as HTML; `streamed`, waiting for blocks that draw asynchronously. */
async function routed(
  content: BlockDocument,
  extra: Record<string, unknown> = {},
  defaultHeader = "main-header",
  streamed = false
): Promise<string> {
  const reader = siteReader(defaultHeader);
  reader.find.mockImplementation(async (args: FindArgs) => {
    if (args.collection === "pages") {
      return {
        items: [{ id: "p1", slug: "about", title: "Entry title", content }],
        meta: {},
      };
    }
    return await siteReader(defaultHeader).find(args);
  });
  const route = createBlocksPage(PAGES(reader, extra) as never);
  const element = await throughBoundary(
    route.ContentPage({ params: { slug: ["about"] } })
  );
  if (!streamed) return renderToStaticMarkup(element as ReactElement);
  const stream = await renderToReadableStream(element as ReactElement, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return await new Response(stream).text();
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

const MAIN = '<main id="main-content" tabindex="-1">';
const SKIP = '<a class="nx-skip-link" href="#main-content">Skip to content</a>';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetFrameWarnings();
});

/** The degraded render's own read: the one that keeps it for a minute. */
const keptBriefly = () =>
  cached.mock.calls
    .map(call => call[0] as { keyParts: string[]; revalidate?: number })
    .filter(options => options.keyParts.includes("nextly-frame-degraded"));

describe("the site frame around a page written in code", () => {
  it("draws the site's header, the page inside one main with the skip link first, then the footer", async () => {
    const html = await framed({ main: true });
    expect(count(html, MAIN)).toBe(1);
    expect(count(html, SKIP)).toBe(1);
    const skip = html.indexOf(SKIP);
    const header = html.indexOf('<header data-nextly-region="header">');
    const main = html.indexOf(MAIN);
    const footer = html.indexOf('<footer data-nextly-region="footer">');
    // The skip link is the first focusable element: before the header's links.
    expect(skip).toBeGreaterThanOrEqual(0);
    expect(skip).toBeLessThan(header);
    expect(header).toBeLessThan(main);
    expect(main).toBeLessThan(footer);
    expect(html).toContain("Main header");
    expect(html).toContain("Main footer");
    expect(html).toMatch(
      /<main id="main-content" tabindex="-1"><p id="coded">Coded page<\/p><\/main>/
    );
  });

  it("leaves the main landmark and the skip link to the site's layout with main={false}", async () => {
    const html = await framed({ main: false });
    expect(html).not.toContain("<main");
    expect(html).not.toContain("nx-skip-link");
    expect(html).toContain("Coded page");
  });

  it("follows the route's own main, off unless it is on, so a layout's own main is the only one", async () => {
    // The blog template's shape: the route's main off, the layout's own
    // `<main id="main-content">` around the page.
    const { SiteFrame } = createSiteFrame(PAGES() as never);
    const inLayout = renderToStaticMarkup(
      <main id="main-content">
        {(await SiteFrame({ children: <p>Coded page</p> })) as ReactElement}
      </main>
    );
    expect(count(inLayout, "<main")).toBe(1);
    expect(count(inLayout, 'id="main-content"')).toBe(1);
    expect(inLayout).not.toContain("nx-skip-link");
    // A route with main on turns it on for the frame too.
    const routeOn = await framed({}, PAGES(siteReader(), { main: true }));
    expect(count(routeOn, MAIN)).toBe(1);
  });

  it("says the skip link in the page's language where given one per language", async () => {
    const html = await framed({
      main: true,
      locale: "de",
      skipLinkLabel: { en: "Skip to content", de: "Zum Inhalt springen" },
    });
    expect(html).toContain(">Zum Inhalt springen</a>");
  });

  it('draws no header for header="none", and the site\'s footer', async () => {
    const html = await framed({ header: "none" });
    expect(html).not.toContain("<header");
    expect(html).toContain("Main footer");
  });

  it("draws the component a slug names, read under the components' tag", async () => {
    const html = await framed({ header: { component: "promo-header" } });
    expect(html).toContain("Promo header");
    expect(html).not.toContain("Main header");
    const tags = cached.mock.calls.flatMap(
      call => (call[0] as { tags: string[] }).tags
    );
    expect(tags).toEqual(expect.arrayContaining(nextlyTags("components")));
  });

  it.each([
    ["unknown", "no-such-header"],
    ["unpublished", "draft-header"],
  ])(
    "draws the site's default for an %s slug and says so once",
    async (_, slug) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const html = await framed({ header: { component: slug } });
      expect(html).toContain("Main header");
      expect(html).not.toContain("Draft header");
      const lines = warn.mock.calls
        .map(call => String(call[0]))
        .filter(line => line.includes(`"${slug}"`));
      expect(lines).toHaveLength(1);
    }
  );

  it("falls back for a broken header block alone: the page and the other blocks are whole", async () => {
    const html = await framed({ header: { component: "broken-header" } });
    expect(html).toContain("Still drawn");
    expect(html).toContain("Coded page");
    expect(html).toContain("Main footer");
  });

  it("sends a header's forms back to the page's own path, its language prefix as given", async () => {
    formsDrawn.length = 0;
    const reader = Object.assign(siteReader(), {
      plugins: {
        [SITE_FORMS_SERVICE.plugin]: {
          [SITE_FORMS_SERVICE.service]: {
            action: "/forms/send",
            documentOf: () => "page:none",
            componentDocument: (id: string) => `component:${id}`,
            describe: async () => ({ unavailable: "missing" }),
          },
        },
      },
    });
    await framed({ locale: "de", path: "/de/account" }, PAGES(reader));
    expect(formsDrawn.map(forms => forms.page.returnTo)).toEqual([
      "/de/account",
    ]);
  });

  it("moves a header's links to the site's pages without a reload where the route turned it on", async () => {
    const html = await framedStreamed(
      { header: { component: "menu-header" }, path: "/account/orders" },
      PAGES(siteReader(), { links: "soft" })
    );
    const orders =
      html.match(/<a [^>]*href="\/account\/orders"[^>]*>/)?.[0] ?? "";
    expect(orders).toContain("data-next-link");
    expect(orders).toContain('aria-current="page"');
  });

  it("draws a header block bound to the page as for an empty field, since a coded page is no entry", async () => {
    // Bound with a fallback: the fallback, and the stored words withheld.
    const html = await framed({ header: { component: "bound-header" } });
    expect(html).toContain("Untitled page");
    expect(html).not.toContain("Literal title");
    expect(html).toContain("Coded page");
    // Bound with none: the block's own stored words, as on any page.
    const bare = await framed({
      header: { component: "bound-no-fallback-header" },
    });
    expect(bare).toContain("Literal title");
    // The control: unbound, the stored words, and no fallback.
    const unbound = await framed({ header: { component: "unbound-header" } });
    expect(unbound).toContain("Literal title");
    expect(unbound).not.toContain("Untitled page");
  });

  it("marks the menu's link to the page's own path as the current page, by the menu's one rule", async () => {
    const html = await framedStreamed({
      header: { component: "menu-header" },
      path: "/account/orders",
    });
    expect(html).toMatch(
      /<a[^>]*aria-current="page"[^>]*>(?:(?!<\/a>).)*Orders/s
    );
    expect(count(html, 'aria-current="page"')).toBe(1);
    // Without a path, nothing is marked.
    const unmarked = await framedStreamed({
      header: { component: "menu-header" },
    });
    expect(unmarked).not.toContain("aria-current");
  });

  it("places the site sheet once, with a header, a footer and the page", async () => {
    // A site style of its own, so the sheet has CSS to place: missing, or
    // drawn twice, its value is not there exactly once.
    const html = await framed(
      {},
      PAGES(siteReader(), {
        siteStyles: {
          tokens: {
            tokens: [
              {
                name: "color.primary",
                kind: "color",
                values: { light: "#a1b2c3" },
              },
            ],
          },
        },
      })
    );
    expect(count(html, "data-nx-site-sheet")).toBe(1);
    expect(count(html, "#a1b2c3")).toBe(1);
  });
});

describe("the site frame while Nextly is unavailable", () => {
  /** What a read of the settings throws when the database ends its connection. */
  const outage = () =>
    Object.assign(new Error("terminating connection"), { code: "57P01" });

  const failingPages = () =>
    PAGES(siteReader(), {
      layouts: {
        readDefault: vi.fn(async () => {
          throw outage();
        }),
        singles: [SETTINGS],
      },
    });

  it("never takes the page down: it draws the content without the frame, kept for a minute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    const html = await framed({ main: true }, failingPages());
    expect(html).toContain(`${MAIN}<p id="coded">Coded page</p></main>`);
    expect(html).not.toContain("<header");
    expect(html).not.toContain("<footer");
    expect(keptBriefly().map(read => read.revalidate)).toEqual([60]);
    expect(
      warn.mock.calls
        .map(call => String(call[0]))
        .filter(line => line.includes("[site frame]"))
    ).toHaveLength(1);
  });

  it("keeps the last good page with keep-last-good, failing a production render Next.js may keep", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    await expect(
      framed({ whenUnavailable: "keep-last-good" }, failingPages())
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("never fails a build with keep-last-good: next build draws the content", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const html = await framed(
      { whenUnavailable: "keep-last-good" },
      failingPages()
    );
    expect(html).toContain("Coded page");
    expect(html).not.toContain("<header");
  });

  it("draws the content of a render for one visit with keep-last-good, which has no last good page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    const html = await workUnitAsyncStorage.run({ type: "request" }, () =>
      framed({ whenUnavailable: "keep-last-good" }, failingPages())
    );
    expect(html).toContain("Coded page");
  });

  it("draws the content when the component lookup itself meets the outage", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    const reader = siteReader();
    reader.find.mockImplementation(async (args: FindArgs) => {
      if (args.collection === "components" && args.where?.slug !== undefined) {
        throw outage();
      }
      return await siteReader().find(args);
    });
    const html = await framed(
      { header: { component: "promo-header" } },
      PAGES(reader)
    );
    expect(html).toContain("Coded page");
    expect(keptBriefly()).toHaveLength(1);
  });

  it("draws the content when Nextly never started, rather than crashing the page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(requireNextlyOnceStarted).mockRejectedValueOnce(
      new Error("Nextly services not initialized")
    );
    const pages = { ...PAGES(), nextly: undefined };
    const html = await framed({}, pages as never);
    expect(html).toContain("Coded page");
    expect(
      warn.mock.calls.some(call =>
        String(call[0]).includes("Nextly services not initialized")
      )
    ).toBe(true);
  });

  it("leaves Next.js's own control flow to Next.js: a dynamic bail-out rejects, never degrades", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bailOut = Object.assign(new Error("Dynamic server usage"), {
      digest: "DYNAMIC_SERVER_USAGE",
    });
    // Thrown from inside the frame's own try, as a draft-mode read under a
    // static render throws it.
    vi.mocked(requireNextlyOnceStarted).mockRejectedValueOnce(bailOut);
    const pages = { ...PAGES(), nextly: undefined };
    await expect(framed({}, pages as never)).rejects.toBe(bailOut);
    expect(keptBriefly()).toHaveLength(0);
    expect(
      warn.mock.calls.some(call => String(call[0]).includes("[site frame]"))
    ).toBe(false);
  });

  it("says so when the page drawn without its frame can't be kept briefly", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    cached.mockImplementation((options: { keyParts: string[] }) => {
      if (options.keyParts.includes("nextly-frame-degraded")) {
        throw new Error("the cache is away");
      }
    });
    try {
      const html = await framed({}, failingPages());
      expect(html).toContain("Coded page");
      expect(
        warn.mock.calls.some(
          call =>
            String(call[0]).includes("one-minute lifetime") &&
            String(call[0]).includes("the cache is away")
        )
      ).toBe(true);
    } finally {
      cached.mockReset();
    }
  });

  it("logs without reading the current time, which a prerender refuses", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    // As a Cache Components prerender answers a read of the current time.
    vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("Route used Date.now() before reading uncached data");
    });
    const unavailable = await framed({}, failingPages());
    expect(unavailable).toContain("Coded page");
    const unknownSlug = await framed({
      header: { component: "no-such-header" },
    });
    expect(unknownSlug).toContain("Main header");
    expect(
      warn.mock.calls.filter(call => String(call[0]).includes("[site frame]"))
    ).toHaveLength(2);
  });

  describe("a list in the header whose named query fails while the page is kept", () => {
    const failing = defineNamedQuery({
      name: "promotions.current",
      label: "Current promotions",
      reads: { collections: ["promotions"] },
      rows: { key: "id", fields: [{ name: "id", type: "text" }] },
      run: () => Promise.reject(new Error("connection lost")),
    });
    const pages = () =>
      PAGES(siteReader("query-header"), {
        timeZone: "UTC",
        namedQueries: {
          definitionOf: (name: string) =>
            name === failing.name ? failing : undefined,
        },
      });
    /** The frame drawn in a render Next.js keeps, streamed as a server streams it. */
    const keptRender = (props: Record<string, unknown>) =>
      workUnitAsyncStorage.run({ type: "prerender" }, async () => {
        const { SiteFrame } = createSiteFrame(pages() as never);
        const element = await SiteFrame({
          children: <p id="coded">Coded page</p>,
          ...props,
        });
        // What the render failed with, said after it settles: a throw from
        // `onError` itself would leave the stream unsettled.
        const failures: unknown[] = [];
        const stream = await renderToReadableStream(element as ReactElement, {
          onError(error) {
            failures.push(error);
          },
        });
        await stream.allReady;
        const html = await new Response(stream).text();
        if (failures.length > 0) throw failures[0];
        return html;
      });

    it("still draws the page, the list drawing its empty state, by default", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("NODE_ENV", "production");
      const html = await keptRender({});
      expect(html).toContain("Coded page");
      expect(html).toContain("No promotions now");
      expect(html).not.toContain("A promotion<");
    });

    it("fails the kept render with keep-last-good, as a page route's list does", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("NODE_ENV", "production");
      await expect(
        keptRender({ whenUnavailable: "keep-last-good" })
      ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    });
  });

  it("says so at most once a minute, however many pages fail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    await framed({}, failingPages());
    await framed({}, failingPages());
    expect(
      warn.mock.calls
        .map(call => String(call[0]))
        .filter(line => line.includes("[site frame]"))
    ).toHaveLength(1);
  });
});

describe("the page route's main landmark", () => {
  const PAGE = doc([heading("p", "Page body")]);

  it("draws exactly one main with the skip link targeting it, where main is on", async () => {
    const html = await routed(PAGE, { main: true });
    expect(count(html, MAIN)).toBe(1);
    expect(count(html, SKIP)).toBe(1);
    expect(html.indexOf(SKIP)).toBeLessThan(
      html.indexOf('<header data-nextly-region="header">')
    );
    expect(html.indexOf(MAIN)).toBeLessThan(html.indexOf("Page body"));
  });

  it("draws neither by default, for a site whose own layout holds its main", async () => {
    const html = await routed(PAGE);
    expect(html).not.toContain("<main");
    expect(html).not.toContain("nx-skip-link");
  });

  it("draws one main and the skip link with no header or footer to draw", async () => {
    const html = await routed(PAGE, { main: true, layouts: undefined });
    expect(count(html, MAIN)).toBe(1);
    expect(count(html, SKIP)).toBe(1);
  });

  it("draws no second main for a page whose blocks draw their own, and points the skip link at theirs", async () => {
    const html = await routed(
      doc([
        {
          id: "s",
          type: "core/section",
          version: 1,
          props: { as: "main" },
          slots: { default: [heading("p", "Page body")] },
        },
      ]),
      { main: true }
    );
    expect(count(html, "<main")).toBe(1);
    expect(html).not.toContain(MAIN);
    // The skip link stays, and the block's own main is its target.
    expect(count(html, SKIP)).toBe(1);
    expect(html).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"/);
  });

  it("points the skip link at the id an author gave the page's own main", async () => {
    const html = await routed(
      doc([
        {
          id: "s",
          type: "core/section",
          version: 1,
          cssId: "content",
          props: { as: "main" },
          slots: { default: [heading("p", "Page body")] },
        },
      ]),
      { main: true }
    );
    expect(html).toContain(
      '<a class="nx-skip-link" href="#content">Skip to content</a>'
    );
    expect(html).toMatch(/<main[^>]*id="content"/);
    expect(html).not.toContain('id="main-content"');
  });

  it("keeps its own main around a page whose only main is in a list's template, drawn with no entries", async () => {
    const html = await routed(
      doc([
        {
          id: "loop",
          type: "core/collection-loop",
          version: 1,
          props: { collection: "posts", limit: 3 },
          slots: {
            children: [
              {
                id: "s",
                type: "core/section",
                version: 1,
                props: { as: "main" },
                slots: { default: [heading("t", "An entry")] },
              },
            ],
          },
        },
      ]),
      { main: true },
      "main-header",
      true
    );
    expect(html).not.toContain("An entry");
    expect(count(html, "<main")).toBe(1);
    expect(count(html, MAIN)).toBe(1);
    expect(count(html, SKIP)).toBe(1);
  });

  it("gives the skip link's target to the page's own main alone, never a header's", async () => {
    const ownMain = await routed(
      doc([
        {
          id: "s",
          type: "core/section",
          version: 1,
          props: { as: "main" },
          slots: { default: [heading("p", "Page body")] },
        },
      ]),
      { main: true },
      "main-section-header"
    );
    expect(count(ownMain, 'id="main-content"')).toBe(1);
    expect(ownMain.indexOf('id="main-content"')).toBeGreaterThan(
      ownMain.indexOf("Header in a main")
    );
    // A page with no main of its own: the route's, and still one target.
    const drawnMain = await routed(PAGE, { main: true }, "main-section-header");
    expect(count(drawnMain, 'id="main-content"')).toBe(1);
    expect(count(drawnMain, MAIN)).toBe(1);
  });
});
