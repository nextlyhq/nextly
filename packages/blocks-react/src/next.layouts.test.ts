/**
 * A routed page drawn inside its Layout: which regions it gets, what it reads
 * to find out, and what its cache entry carries because it read it.
 *
 * In its own file because it replaces `cachedFind` to capture the tags each
 * read carries, and that substitution is hoisted over the whole module. The
 * tags are the point: under Next a tagged read nested in a page's render puts
 * its tags on the PAGE's cache entry, so the union of the tags captured during
 * one render is the set of writes that rebuild that page. Every claim below
 * about revalidation is a claim about that set.
 */
import { createRequire } from "node:module";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  regionDocument,
  resolveComponentInstances,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { Fragment, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { afterOverrunLines } from "./__tests__/overrun-quiet";

import { coreBlocks } from "./blocks";
import type { BlocksLayoutsProvider } from "./next-layouts";
import { createBlockResolver } from "./resolver";
import { throughBoundary } from "./__tests__/through-boundary";

const cached = vi.fn();
/**
 * The reads that SUCCEEDED, with their options. A cache stores nothing for a
 * read whose function threw, so only these become entries a page is built on.
 */
const settled = vi.fn();
const routeConfigs = vi.fn();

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
        // The real one runs the reader on a miss, so the double must too, or
        // the assertions below would pass over a read that never happened;
        // inside the cache's scope, as Next.js records a `"use cache"`
        // function's render.
        const value = await workUnitAsyncStorage.run(
          { type: "cache" },
          async () => await reader()
        );
        settled(options);
        return value;
      }
    ),
    releaseBoundedRevalidate: vi.fn(async () => 42),
    // The public's fields of every source: a condition on a field visitors
    // may not read fails closed, so the entry's title must be one.
    bindingFieldShapes: vi.fn(async () => [{ name: "title", type: "text" }]),
    // No Nextly instance is registered here to say which fields are hidden.
    createPublicReader: (
      ...[source, binding]: Parameters<typeof actual.createPublicReader>
    ) =>
      actual.createPublicReader(source, {
        ...binding,
        declarations: { hiddenFields: () => [] },
      }),
    // The real factory, observed: what the helper asks the route to tag EVERY
    // page with is the static half of a page's tags.
    createContentRoute: vi.fn((config: unknown) => {
      routeConfigs(config);
      return actual.createContentRoute(
        config as Parameters<typeof actual.createContentRoute>[0]
      );
    }),
  };
});

const { createBlocksPage, createSinglePage } = await import("./next");
const { PageRenderer } = await import("./page-renderer");
const { entryIdTag, nextlySingleTags, nextlyTags, releaseBoundedRevalidate } =
  await import("nextly/runtime");

const SETTINGS = "page-builder-settings";
const LAYOUTS = "layouts";

interface FindArgs {
  collection: string;
  where?: Record<string, { equals?: unknown; in?: unknown }>;
  status?: string;
  locale?: string;
  select?: Record<string, boolean>;
  depth?: number;
}

interface LayoutRow {
  areas: unknown[];
  published: boolean;
  /** Pending areas, reachable only through a per-id draft read. */
  draftAreas?: unknown[];
}

interface Site {
  page: Record<string, unknown>;
  layouts?: Record<string, LayoutRow>;
  components?: Record<string, unknown>;
  /** Components with no published row: a published read does not find them. */
  draftOnly?: readonly string[];
  /**
   * Components and Layouts the first list read finds and every later one does
   * not: a cached answer gone stale, then the fresh one a bounded read gets.
   */
  goneAfterFirstRead?: readonly string[];
}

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

const heading = (id: string, text: string, level = "h2") => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level },
});

/** One line of prose: what describes a page, since a heading never titles it. */
const prose = (id: string, text: string) => ({
  id,
  type: "core/text",
  version: 1,
  props: { text },
});

const instance = (id: string, componentId: string) => ({
  id,
  type: COMPONENT_INSTANCE_TYPE,
  version: 1,
  props: { componentId },
});

const areas = (header?: string, footer?: string) => [
  ...(header === undefined ? [] : [{ area: "header", component: header }]),
  ...(footer === undefined ? [] : [{ area: "footer", component: footer }]),
];

/** The ordinary site: a header and a footer component, two published Layouts. */
const COMPONENTS: Record<string, unknown> = {
  "main-header": definition([heading("mh", "Main header")]),
  "main-footer": definition([heading("mf", "Main footer")]),
  "landing-header": definition([heading("lh", "Landing header")]),
  "promo-header": definition([heading("ph", "Promo header")]),
  "new-footer": definition([heading("nf", "New footer")]),
};

const LAYOUT_ROWS: Record<string, LayoutRow> = {
  main: { areas: areas("main-header", "main-footer"), published: true },
  landing: { areas: areas("landing-header"), published: true },
  unpublished: { areas: areas("landing-header"), published: false },
};

const PAGE_BODY = doc([heading("p", "Page body")]);

/**
 * A reader over one page, a Layout store and a component store.
 *
 * Its list read honours `status` for Layouts, because whether a Layout is
 * published is exactly what the route asks it; its by-id read reaches a
 * pending edit, because that is the asymmetry of the real service.
 */
function siteReader(site: Site) {
  const calls: FindArgs[] = [];
  const byId: { collection: string; id: string; draft?: boolean }[] = [];
  const layouts = site.layouts ?? LAYOUT_ROWS;
  const components = site.components ?? COMPONENTS;
  const listed = new Set<string>();
  // False for an id in `goneAfterFirstRead` once a list read has found it.
  const stillThere = (id: string): boolean => {
    if (!(site.goneAfterFirstRead ?? []).includes(id)) return true;
    if (listed.has(id)) return false;
    listed.add(id);
    return true;
  };
  return {
    calls,
    byId,
    nextly: {
      find: vi.fn(async (args: FindArgs) => {
        calls.push(args);
        const wanted = args.where?.id?.in;
        const ids = Array.isArray(wanted) ? (wanted as string[]) : [];
        if (args.collection === "components") {
          return {
            items: ids
              .filter(id => Object.hasOwn(components, id))
              .filter(
                id =>
                  args.status !== "published" ||
                  !(site.draftOnly ?? []).includes(id)
              )
              .filter(stillThere)
              .map(id => ({ id, content: components[id] })),
            meta: {},
          };
        }
        if (args.collection === LAYOUTS) {
          return {
            items: ids
              .filter(id => Object.hasOwn(layouts, id))
              .filter(
                id => args.status !== "published" || layouts[id]!.published
              )
              .filter(stillThere)
              .map(id => ({ id, areas: layouts[id]!.areas })),
            meta: {},
          };
        }
        return {
          items: [
            { id: "p1", slug: "about", title: "Entry title", ...site.page },
          ],
          meta: {},
        };
      }),
      findByID: vi.fn(
        async (args: { collection: string; id: string; draft?: boolean }) => {
          byId.push(args);
          if (args.collection === LAYOUTS) {
            const row = layouts[args.id];
            if (row === undefined) return null;
            return {
              id: args.id,
              areas:
                args.draft === true && row.draftAreas
                  ? row.draftAreas
                  : row.areas,
            };
          }
          if (args.collection === "components") {
            const row = components[args.id];
            return row === undefined ? null : { id: args.id, content: row };
          }
          return null;
        }
      ),
      media: { findByID: vi.fn(async () => null) },
    } as never,
  };
}

/** Where these pages store each part's choice, as the plugin names them. */
const PART_FIELDS = {
  header: "header",
  noHeader: "noHeader",
  footer: "footer",
  noFooter: "noFooter",
};

function provider(
  defaultLayout: string | null,
  parts?: Record<string, unknown>,
  partFields: false | typeof PART_FIELDS = PART_FIELDS
) {
  return {
    readDefault: vi.fn(async () => defaultLayout),
    ...(parts === undefined
      ? {}
      : { readPartDefaults: vi.fn(async () => parts) }),
    singles: [SETTINGS],
    ...(partFields === false ? {} : { pageFields: partFields }),
  };
}

const BREAKPOINTS = { viewport: [], container: [] };

async function render(
  site: Site,
  options: {
    defaultLayout?: string | null;
    /** What the provider says each part's default is. */
    parts?: Record<string, unknown>;
    /** `false`: a provider that names no part fields, as a custom one may. */
    partFields?: false;
    layouts?: false;
    extra?: Record<string, unknown>;
  } = {}
) {
  cached.mockClear();
  settled.mockClear();
  routeConfigs.mockClear();
  const r = siteReader(site);
  const layouts = provider(
    options.defaultLayout === undefined ? "main" : options.defaultLayout,
    options.parts,
    options.partFields
  );
  const route = createBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: r.nextly,
    blocks: createBlockResolver(coreBlocks),
    styleContext: { breakpoints: BREAKPOINTS },
    ...(options.layouts === false ? {} : { layouts }),
    ...options.extra,
  } as Parameters<typeof createBlocksPage>[0]);
  const element = await throughBoundary(
    route.ContentPage({ params: { slug: ["about"] } })
  );
  const tags = cached.mock.calls.flatMap(
    call => (call[0] as { tags: string[] }).tags
  );
  const staticTags = (routeConfigs.mock.calls[0]![0] as { tags: string[] })
    .tags;
  return {
    element: element as ReactElement,
    html: renderToStaticMarkup(element as ReactElement),
    tags,
    staticTags,
    calls: r.calls,
    byId: r.byId,
    readDefault: layouts.readDefault,
    route,
  };
}

const layoutReads = (calls: FindArgs[]) =>
  calls.filter(call => call.collection === LAYOUTS);

const DEFAULT_TAGS = [
  ...nextlySingleTags(SETTINGS),
  entryIdTag(LAYOUTS, "main"),
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a page drawn inside its Layout", () => {
  it("draws the header region, then the page, then the footer region", async () => {
    const { html } = await render({ page: { content: PAGE_BODY } });

    const header = html.indexOf('<header data-nextly-region="header">');
    const body = html.indexOf("Page body");
    const footer = html.indexOf('<footer data-nextly-region="footer">');
    expect(header).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(body);
    // The region's content is INSIDE its landmark, not merely after it.
    expect(html).toMatch(
      /<header data-nextly-region="header">(?:(?!<\/header>).)*Main header/s
    );
    expect(html).toMatch(
      /<footer data-nextly-region="footer">(?:(?!<\/footer>).)*Main footer/s
    );
  });

  it("emits the site sheet once, before every document's own rules", async () => {
    // Regions sharing the sheet: one copy, and FIRST, because the block
    // defaults in it are at the same specificity as every document's own
    // rules and lose only by coming earlier.
    const { html } = await render({ page: { content: PAGE_BODY } });

    const sheets = html.match(/data-nx-site-sheet=/g) ?? [];
    expect(sheets).toHaveLength(1);
    expect(html.indexOf("data-nx-site-sheet=")).toBeLessThan(
      html.indexOf("Main header")
    );
  });

  it("compiles a region's own styles, as a placed component's are", async () => {
    const styled = definition([
      {
        ...heading("sh", "Styled header"),
        styles: { base: { base: { color: "rgb(1, 2, 3)" } } },
      },
    ]);
    const { html } = await render({
      page: { content: PAGE_BODY },
      components: { ...COMPONENTS, "main-header": styled },
    });

    expect(html).toContain("Styled header");
    expect(html).toContain("rgb(1, 2, 3)");
  });

  /**
   * Draw a page and a header holding the same node id, styled differently,
   * and hold each colour to its own part's scope. `extra` is the route's own
   * style inputs.
   */
  async function expectEachRuleUnderItsOwnPart(
    extra: Record<string, unknown> = {}
  ): Promise<void> {
    // A node id is unique within a document, not across documents. The
    // header's node is drawn under the id composition gives it, so the page
    // here holds a node with exactly that id, styled differently: unscoped,
    // both share one generated class and each sheet would restyle the other.
    const headerDefinition = definition([
      {
        ...heading("a", "Header A"),
        styles: { base: { base: { color: "rgb(1, 1, 1)" } } },
      },
    ]) as BlockDocument;
    const composed = resolveComponentInstances(
      regionDocument([{ area: "header", componentId: "main-header" }]),
      {
        has: id => id === "main-header",
        get: id => (id === "main-header" ? headerDefinition : undefined),
      }
    ).document;
    const sharedId = composed.nodes[0]!.id;

    const { html } = await render(
      {
        page: {
          content: doc([
            {
              ...heading(sharedId, "Page A"),
              styles: { base: { base: { color: "rgb(2, 2, 2)" } } },
            },
          ]),
        },
        components: { ...COMPONENTS, "main-header": headerDefinition },
      },
      { extra }
    );

    // The positive control: the two headings really do share one class.
    const classOf = (text: string) => {
      const at = html.indexOf(text);
      const open = html.lastIndexOf("<h2", at);
      return /class="([^"]*)"/.exec(html.slice(open, at))?.[1];
    };
    expect(classOf("Header A")).toBeDefined();
    expect(classOf("Header A")).toBe(classOf("Page A"));

    // Each part's root carries its own scope class...
    const rootOf = (text: string) => {
      const at = html.indexOf(text);
      const root = html.lastIndexOf('<div class="nx-pb-page', at);
      return html.slice(root, html.indexOf(">", root));
    };
    expect(rootOf("Header A")).toContain("nx-pb-part-header");
    expect(rootOf("Page A")).toContain("nx-pb-part-page");
    // ...and each colour is written only under its own document's scope.
    const ruleFor = (color: string) => {
      const at = html.indexOf(color);
      return html.slice(html.lastIndexOf("}", at) + 1, at);
    };
    expect(ruleFor("rgb(1, 1, 1)")).toContain("nx-pb-part-header");
    expect(ruleFor("rgb(1, 1, 1)")).not.toContain("nx-pb-part-page");
    expect(ruleFor("rgb(2, 2, 2)")).toContain("nx-pb-part-page");
    expect(ruleFor("rgb(2, 2, 2)")).not.toContain("nx-pb-part-header");
  }

  it("keeps each document's rules to its own root when the page and a region hold the same node id", async () => {
    await expectEachRuleUnderItsOwnPart();
  });

  it("keeps them apart when the route states only the site's styles", async () => {
    // A route serving a stored artifact names its breakpoints through
    // `siteStyles` and states no compile context: the part drawn first, which
    // emits the site sheet, is still compiled under its own scope.
    await expectEachRuleUnderItsOwnPart({
      styleContext: undefined,
      siteStyles: { breakpoints: BREAKPOINTS },
    });
  });

  it("draws neither region for a page that switches them off, and reads nothing", async () => {
    const { html, calls, tags, readDefault, byId } = await render({
      page: { content: PAGE_BODY, layout: "landing", noHeaderFooter: true },
    });

    expect(html).not.toContain("data-nextly-region");
    expect(html).toContain("Page body");
    expect(layoutReads(calls)).toEqual([]);
    expect(byId).toEqual([]);
    expect(readDefault).not.toHaveBeenCalled();
    expect(tags).toEqual([]);
  });

  it("uses the published Layout a page names, tagged by its id and nothing about the default", async () => {
    const { html, tags, readDefault } = await render({
      page: { content: PAGE_BODY, layout: "landing" },
    });

    expect(html).toContain("Landing header");
    expect(html).not.toContain("Main header");
    expect(tags).toContain(entryIdTag(LAYOUTS, "landing"));
    for (const tag of DEFAULT_TAGS) expect(tags).not.toContain(tag);
    expect(readDefault).not.toHaveBeenCalled();
  });

  it("reads a populated Layout reference as its id", async () => {
    const { html } = await render({
      page: { content: PAGE_BODY, layout: { id: "landing", title: "Landing" } },
    });

    expect(html).toContain("Landing header");
  });

  it("gives a page naming nothing the default, carrying the Single's and the default's tags", async () => {
    const { html, tags } = await render({ page: { content: PAGE_BODY } });

    expect(html).toContain("Main header");
    for (const tag of DEFAULT_TAGS) expect(tags).toContain(tag);
  });

  it("falls back from an unpublished Layout, carrying its id AND the default's tags", async () => {
    const { html, tags } = await render({
      page: { content: PAGE_BODY, layout: "unpublished" },
    });

    expect(html).toContain("Main header");
    expect(html).not.toContain("Landing header");
    // The requested id even though the read found nothing, so publishing that
    // Layout refreshes this page.
    expect(tags).toContain(entryIdTag(LAYOUTS, "unpublished"));
    for (const tag of DEFAULT_TAGS) expect(tags).toContain(tag);
  });

  it("draws no regions without a usable default, says so, and still renders the page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const none = await render(
      { page: { content: PAGE_BODY } },
      { defaultLayout: null }
    );
    expect(none.html).not.toContain("data-nextly-region");
    expect(none.html).toContain("Page body");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("has no default Layout")
    );

    warn.mockClear();
    const unpublished = await render(
      { page: { content: PAGE_BODY } },
      { defaultLayout: "unpublished" }
    );
    expect(unpublished.html).not.toContain("data-nextly-region");
    expect(unpublished.html).toContain("Page body");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("(unpublished) is not published")
    );
    // Tagged with the default's id, so its publish refreshes the page.
    expect(unpublished.tags).toContain(entryIdTag(LAYOUTS, "unpublished"));
  });

  it("tags a region's nested components by id", async () => {
    const { html, tags } = await render({
      page: { content: PAGE_BODY },
      components: {
        ...COMPONENTS,
        "main-header": definition([instance("logo-at", "logo")]),
        logo: definition([heading("lg", "Nested logo")]),
      },
    });

    expect(html).toContain("Nested logo");
    expect(tags).toContain(entryIdTag("components", "main-header"));
    expect(tags).toContain(entryIdTag("components", "logo"));
  });

  it("never tags a page with the whole Layouts collection", async () => {
    // A collection tag would make publishing any Layout rebuild every page.
    const layoutsTag = nextlyTags(LAYOUTS)[0]!;
    for (const page of [
      { content: PAGE_BODY },
      { content: PAGE_BODY, layout: "landing" },
      { content: PAGE_BODY, layout: "unpublished" },
    ]) {
      const { tags, staticTags } = await render({ page });
      expect(tags).not.toContain(layoutsTag);
      expect(staticTags).not.toContain(layoutsTag);
      // Nor the Single on every page: only a page that reads the default
      // carries it, which a route-wide tag could not express.
      for (const tag of nextlySingleTags(SETTINGS)) {
        expect(staticTags).not.toContain(tag);
      }
    }
  });

  it("selects only what a region needs, at the route's posture", async () => {
    const { calls } = await render({
      page: { content: PAGE_BODY, layout: "landing" },
    });

    const [read] = layoutReads(calls);
    expect(read?.select).toEqual({ id: true, areas: true });
    // Only the ids `areas` stores are used; a populated read would load each
    // region component, and what it relates to, for nothing.
    expect(read?.depth).toBe(0);
    expect(read?.status).toBe("published");
  });

  it("spends the page's ONE query budget", async () => {
    // Page components (one read), the named Layout (one), and the region's
    // components (one). With two, the region's components are refused.
    const page = {
      content: doc([instance("pi", "main-footer")]),
      layout: "landing",
    };
    const short = await render({ page }, { extra: { maxQueries: 2 } });
    expect(
      short.calls.filter(
        call =>
          call.collection === "components" &&
          (call.where?.id?.in as string[]).includes("landing-header")
      )
    ).toEqual([]);
    expect(short.html).not.toContain("Landing header");

    // The positive control: one more read and the region draws.
    const enough = await render({ page }, { extra: { maxQueries: 3 } });
    expect(enough.html).toContain("Landing header");
  });

  it("reads regions in the page's locale, with tags that carry none", async () => {
    const { calls, tags } = await render(
      { page: { content: PAGE_BODY } },
      { extra: { locale: "fr" } }
    );

    expect(layoutReads(calls)[0]?.locale).toBe("fr");
    const regionComponents = calls.filter(
      call =>
        call.collection === "components" &&
        (call.where?.id?.in as string[]).includes("main-header")
    );
    expect(regionComponents[0]?.locale).toBe("fr");
    expect(tags.some(tag => tag.includes("fr"))).toBe(false);
  });

  it("previews a Layout's pending edit only on a route serving drafts", async () => {
    const site: Site = {
      page: { content: PAGE_BODY, layout: "landing" },
      layouts: {
        ...LAYOUT_ROWS,
        landing: {
          areas: areas("landing-header"),
          draftAreas: areas("main-header"),
          published: true,
        },
      },
    };

    const draft = await render(site, { extra: { draft: true } });
    expect(draft.html).toContain("Main header");
    expect(draft.byId).toContainEqual(
      expect.objectContaining({
        collection: LAYOUTS,
        id: "landing",
        draft: true,
        depth: 0,
      })
    );

    // A per-path gate grants the page, not what it is drawn inside: the
    // published Layout, through the published read.
    const gated = await render(site, { extra: { draft: () => "p1" } });
    expect(gated.html).toContain("Landing header");
    expect(layoutReads(gated.calls)[0]?.status).toBe("published");
  });

  it("never derives the page's title from a region", async () => {
    const r = siteReader({
      page: {
        content: doc([
          { id: "t", type: "core/text", version: 1, props: { text: "Body" } },
        ]),
      },
      components: {
        ...COMPONENTS,
        "main-header": definition([heading("hb", "Header brand", "h1")]),
      },
    });
    const route = createBlocksPage({
      collections: ["pages"],
      field: "content",
      nextly: r.nextly,
      blocks: createBlockResolver(coreBlocks),
      layouts: provider("main"),
      metadata: (entry, _context, derived) => ({
        title: derived.title ?? (entry.title as string),
      }),
    });

    // The positive control: the header IS on the page this route serves.
    const element = await throughBoundary(
      route.ContentPage({ params: { slug: ["about"] } })
    );
    expect(renderToStaticMarkup(element as ReactElement)).toContain(
      "Header brand"
    );

    const meta = await route.generateMetadata({ params: { slug: ["about"] } });
    expect(meta.title).toBe("Entry title");
  });

  it("spends a tight budget in metadata as the render does, when the page's conditions read the entry", async () => {
    // Prose shown by a condition on the entry: no binding, but the entry
    // read it needs comes after the Layout's, in the render and in metadata.
    const content = doc([
      {
        ...prose("c", "Conditioned line"),
        visibility: {
          conditions: [
            [{ field: "title", op: "equals", value: "Entry title" }],
          ],
        },
      },
    ]);
    const routeWith = (maxQueries?: number) => {
      const r = siteReader({ page: { content } });
      return createBlocksPage({
        collections: ["pages"],
        field: "content",
        nextly: r.nextly,
        blocks: createBlockResolver(coreBlocks),
        layouts: provider("main"),
        metadata: (_entry, _context, derived) => ({
          description: derived.description ?? "No derived description",
        }),
        ...(maxQueries === undefined ? {} : { maxQueries }),
      });
    };
    const outcome = async (maxQueries?: number) => {
      const element = await throughBoundary(
        routeWith(maxQueries).ContentPage({ params: { slug: ["about"] } })
      );
      const html = renderToStaticMarkup(element as ReactElement);
      const meta = await routeWith(maxQueries).generateMetadata({
        params: { slug: ["about"] },
      });
      return {
        drawn: html.includes("Conditioned line"),
        description: meta.description,
      };
    };
    // One claim: the Layout takes it, so the entry can't be read and the
    // block fails closed; metadata, reading in the same order, agrees.
    expect(await outcome(1)).toEqual({
      drawn: false,
      description: "No derived description",
    });
    // CONTROL: with room for both, the block shows and describes the page.
    expect(await outcome()).toEqual({
      drawn: true,
      description: "Conditioned line",
    });
  });

  it("renders exactly as before when the option is off", async () => {
    const off = await render(
      { page: { content: PAGE_BODY, layout: "landing" } },
      { layouts: false }
    );
    // The page's own renderer, unwrapped: no fragment, no region, no read.
    expect(off.element.type).toBe(PageRenderer);
    expect(off.element.type).not.toBe(Fragment);
    expect(layoutReads(off.calls)).toEqual([]);
    expect(off.tags).toEqual([]);

    // And the same bytes as a route WITH the option drawing nothing.
    const switchedOff = await render({
      page: { content: PAGE_BODY, layout: "landing", noHeaderFooter: true },
    });
    expect(off.html).toBe(switchedOff.html);
    expect(off.html).toContain("data-nx-site-sheet=");
  });
});

describe("a page that chooses its header and its footer separately", () => {
  const headerOf = (html: string) =>
    /<header data-nextly-region="header">(.*?)<\/header>/s.exec(html)?.[1] ??
    "";
  const footerOf = (html: string) =>
    /<footer data-nextly-region="footer">(.*?)<\/footer>/s.exec(html)?.[1] ??
    "";

  it("draws the Promo header with the site's footer", async () => {
    const { html } = await render({
      page: { content: PAGE_BODY, header: "promo-header" },
    });
    expect(headerOf(html)).toContain("Promo header");
    expect(footerOf(html)).toContain("Main footer");
  });

  it("draws the site's new default footer on a page that chose its own header", async () => {
    const { html, tags } = await render(
      { page: { content: PAGE_BODY, header: "promo-header" } },
      { parts: { defaultFooter: "new-footer" } }
    );
    expect(headerOf(html)).toContain("Promo header");
    expect(footerOf(html)).toContain("New footer");
    // The footer came from the settings, so a later change of the default
    // footer must reach this cached page through the settings' tag.
    for (const tag of nextlySingleTags(SETTINGS)) expect(tags).toContain(tag);
  });

  it("draws no footer for a page that chose None for it, and keeps the site's header", async () => {
    const { html } = await render(
      { page: { content: PAGE_BODY, noFooter: true } },
      { parts: { defaultFooter: "new-footer" } }
    );
    expect(headerOf(html)).toContain("Main header");
    expect(html).not.toContain('data-nextly-region="footer"');
  });

  it("draws no header where the site's default header is None", async () => {
    const { html } = await render(
      { page: { content: PAGE_BODY } },
      { parts: { noDefaultHeader: true } }
    );
    expect(html).not.toContain('data-nextly-region="header"');
    expect(footerOf(html)).toContain("Main footer");
  });

  it("falls back to the site's header for a page naming one that is not published", async () => {
    const { html, tags } = await render({
      page: { content: PAGE_BODY, header: "promo-header" },
      draftOnly: ["promo-header"],
    });
    expect(headerOf(html)).toContain("Main header");
    expect(html).not.toContain("Promo header");
    // Publishing the Promo header later must refresh this page.
    expect(tags).toContain(entryIdTag("components", "promo-header"));
    // So must a change of the site's header it fell back to.
    for (const tag of nextlySingleTags(SETTINGS)) expect(tags).toContain(tag);
  });

  it("asks a host's own component source whether a part's component is there, and reads no collection", async () => {
    const custom = new Map<string, BlockDocument>([
      [
        "host-header",
        definition([heading("hh", "Host header")]) as BlockDocument,
      ],
    ]);
    const resolveComponents = vi.fn(
      async (ids: readonly string[]) =>
        new Map([...custom].filter(([id]) => ids.includes(id)))
    );
    const { html, calls } = await render(
      { page: { content: PAGE_BODY, header: "host-header" } },
      { extra: { resolveComponents } }
    );
    expect(headerOf(html)).toContain("Host header");
    expect(resolveComponents).toHaveBeenCalledWith(
      expect.arrayContaining(["host-header"])
    );
    // A host supplying the source owns the reads: none of the collection's.
    expect(calls.filter(call => call.collection === "components")).toEqual([]);
  });

  it("reads nothing about the default for a page that chose both parts, and carries no settings tag", async () => {
    const { html, tags, readDefault } = await render({
      page: {
        content: PAGE_BODY,
        header: "promo-header",
        footer: "new-footer",
      },
    });
    expect(headerOf(html)).toContain("Promo header");
    expect(footerOf(html)).toContain("New footer");
    expect(readDefault).not.toHaveBeenCalled();
    for (const tag of nextlySingleTags(SETTINGS))
      expect(tags).not.toContain(tag);
    expect(tags).toContain(entryIdTag("components", "promo-header"));
  });

  it("reads no default Layout for a part the page already draws, only for one still waiting on it", async () => {
    // The page draws its own published header and the site chose its footer,
    // so neither part is drawn from the default Layout: reading it would only
    // spend the page's query allowance.
    const both = await render(
      { page: { content: PAGE_BODY, header: "promo-header" } },
      { parts: { defaultFooter: "new-footer" } }
    );
    expect(headerOf(both.html)).toContain("Promo header");
    expect(footerOf(both.html)).toContain("New footer");
    expect(layoutReads(both.calls)).toEqual([]);

    // Control: the page's header is a draft, so the header falls back to the
    // site's default, which the site left to its default Layout.
    const fallsBack = await render(
      {
        page: { content: PAGE_BODY, header: "promo-header" },
        draftOnly: ["promo-header"],
      },
      { parts: { defaultFooter: "new-footer" } }
    );
    expect(headerOf(fallsBack.html)).toContain("Main header");
    expect(footerOf(fallsBack.html)).toContain("New footer");
    expect(layoutReads(fallsBack.calls)).not.toEqual([]);
    // Answered by the ordinary reads: the bounded re-read, which reads the
    // site's defaults a second time, was not needed.
    expect(fallsBack.readDefault).toHaveBeenCalledTimes(1);
  });

  it("reads no default Layout on the bounded re-read for a part the page already draws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The site's chosen footer is a draft, so the footer has no usable
    // default and the bounded re-read runs; the page's own header is drawn
    // whatever the default Layout holds, so nothing reads the Layout.
    const { html, calls, readDefault } = await render(
      {
        page: { content: PAGE_BODY, header: "promo-header" },
        draftOnly: ["new-footer"],
      },
      { parts: { defaultFooter: "new-footer" } }
    );
    expect(headerOf(html)).toContain("Promo header");
    expect(html).not.toContain('data-nextly-region="footer"');
    expect(readDefault).toHaveBeenCalledTimes(2);
    expect(layoutReads(calls)).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  it("reads no part off an entry for a provider that names no part fields", async () => {
    // A collection of someone else's may mean something else by these common
    // names (a `header` image, a `noFooter` checkbox of its own): unnamed,
    // they are not read, and the entry draws the site's parts as before.
    const { html, calls } = await render(
      { page: { content: PAGE_BODY, header: "promo-header", noFooter: true } },
      { partFields: false }
    );
    expect(headerOf(html)).toContain("Main header");
    expect(footerOf(html)).toContain("Main footer");
    expect(
      calls.some(
        call =>
          (call as { collection?: string }).collection === "components" &&
          JSON.stringify(call).includes("promo-header")
      )
    ).toBe(false);
  });

  it("lets a part the page chose win over the Layout it still names", async () => {
    const { html } = await render({
      page: { content: PAGE_BODY, layout: "landing", footer: "new-footer" },
    });
    expect(headerOf(html)).toContain("Landing header");
    expect(footerOf(html)).toContain("New footer");
  });

  it("asks nothing about the components of a Layout it draws, as before", async () => {
    const { calls } = await render({
      page: { content: PAGE_BODY, layout: "landing" },
    });
    // The published check reads ids alone; the read that draws the header
    // reads the whole component, as it always has.
    expect(
      calls.filter(
        call =>
          call.collection === "components" &&
          JSON.stringify(call.select) === JSON.stringify({ id: true })
      )
    ).toEqual([]);
  });
});

describe("a site whose stored style still names a spacing model, through the route", () => {
  const box = (id: string, children: unknown[]) => ({
    id,
    type: "core/box",
    version: 1,
    props: {},
    slots: { children },
  });

  /**
   * A page and its header, each a box of blocks, on a site whose stored style
   * holds `stored` beside its breakpoints. Spread in as a plain value, the way
   * an untyped stored document arrives, rather than as a typed field.
   */
  async function drawn(stored: object) {
    return render(
      {
        page: {
          content: doc([
            box("pb", [heading("p1", "One"), heading("p2", "Two")]),
          ]),
          layout: "main",
        },
        components: {
          ...COMPONENTS,
          "main-header": definition([
            box("hb", [heading("h1", "Head"), heading("h2", "Line")]),
          ]),
        },
      },
      {
        extra: {
          // The site's style the way a host's route reads it: through a
          // provider, which names the single its read depends on.
          siteStyles: {
            read: async () => ({ breakpoints: BREAKPOINTS, ...stored }),
            singles: ["site-style"],
          },
        },
      }
    );
  }

  it("compiles the page and its Layout's regions with container gaps", async () => {
    const { html } = await drawn({ spacingMode: "classic" });
    expect(html).toContain("Head");
    // Both boxes, the page's and the header's, wear the gap marker.
    expect(
      html.match(/class="[^"]*nx-pb-gap[^"]*nx-bt-core--box"/g)
    ).toHaveLength(2);
    expect(html).toMatch(
      /:where\(\.nx-pb-page(?::where\([^)]*\))?\) h2 \{[^}]*margin-block-end: 0; margin-block-start: 0 \}/
    );
    // The key changes nothing the route serves.
    expect(html).toBe((await drawn({})).html);
  });
});

/**
 * How long the reads behind a "no regions, no usable default" answer may live.
 *
 * The plugin repairs a lost default from its job runner, usually outside a
 * request, where a tag revalidation can be held; a page cached on that answer
 * must ask again within a minute rather than wait for an unrelated write. The
 * release bound is stubbed to "none scheduled" (`false`), so a read carries a
 * number only where something capped it.
 */
describe("a page with no usable default", () => {
  async function withRelease<T>(
    release: number | false,
    run: () => Promise<T>
  ): Promise<T> {
    vi.mocked(releaseBoundedRevalidate).mockImplementation(async () => release);
    try {
      return await run();
    } finally {
      vi.mocked(releaseBoundedRevalidate).mockImplementation(async () => 42);
    }
  }

  /** Each cached read's tags and lifetime, as this render asked for them. */
  const reads = () =>
    cached.mock.calls.map(
      call => call[0] as { tags: string[]; revalidate?: number | false }
    );
  const bounded = (revalidate: number | false | undefined) =>
    typeof revalidate === "number" && revalidate <= 60;
  const settingsTag = nextlySingleTags(SETTINGS)[0]!;

  it("is answered by reads that live no more than a minute", async () => {
    for (const defaultLayout of [null, "unpublished"]) {
      await withRelease(false, async () => {
        await render({ page: { content: PAGE_BODY } }, { defaultLayout });
        const all = reads();
        // The default read that gave the answer, by the Single's tag.
        expect(
          all.some(
            read => read.tags.includes(settingsTag) && bounded(read.revalidate)
          ),
          `default ${String(defaultLayout)}`
        ).toBe(true);
        // And the default Layout's row, where there is one to read.
        if (defaultLayout !== null) {
          expect(
            all.some(
              read =>
                read.tags.includes(entryIdTag(LAYOUTS, defaultLayout)) &&
                bounded(read.revalidate)
            )
          ).toBe(true);
        }
      });
    }
  });

  it("caches a provider that throws as no default, for at most a minute and under the settings tag", async () => {
    // The page still renders, with no regions. What it is cached on must be a
    // stored answer that expires within the bound and that a write to the
    // settings reaches: a failure caught outside every cached read leaves the
    // page cached headerless with nothing to invalidate it.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = {
      readDefault: vi.fn(async () => {
        throw new Error("settings unavailable");
      }),
      singles: [SETTINGS],
    };
    await withRelease(false, async () => {
      const { html } = await render(
        { page: { content: PAGE_BODY } },
        { extra: { layouts: failing } }
      );
      expect(html).toContain("Page body");
      expect(html).not.toContain("data-nextly-region");
      const answered = settled.mock.calls
        .map(call => call[0] as { tags: string[]; revalidate?: number | false })
        .filter(read => read.tags.includes(settingsTag));
      expect(answered).toHaveLength(1);
      expect(bounded(answered[0]!.revalidate)).toBe(true);
    });
    expect(failing.readDefault).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("could not be read")
    );
  });

  /**
   * A provider whose settings read fails with `error`, rendered under `nodeEnv`, in a render
   * Next.js names `type` where one is given.
   */
  async function withFailingSettings(
    error: unknown,
    nodeEnv: string,
    type?: string
  ) {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", nodeEnv);
    const readDefault = vi.fn(async () => {
      throw error;
    });
    const drawn = () =>
      withRelease(false, () =>
        render(
          { page: { content: PAGE_BODY } },
          { extra: { layouts: { readDefault, singles: [SETTINGS] } } }
        )
      );
    try {
      return type === undefined
        ? await drawn()
        : await workUnitAsyncStorage.run({ type }, drawn);
    } finally {
      vi.unstubAllEnvs();
    }
  }

  /** The successful reads of the settings: what a page could be kept on. */
  const keptSettings = () =>
    settled.mock.calls
      .map(call => call[0] as { tags: string[] })
      .filter(read => read.tags.includes(settingsTag));

  /** What a read of the settings throws when the database ends its connection. */
  const outage = () =>
    Object.assign(new Error("terminating connection"), { code: "57P01" });

  it("fails the render in production when the database cannot answer, and stores no answer about the default", async () => {
    await expect(
      withFailingSettings(outage(), "production")
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(
      settled.mock.calls
        .map(call => call[0] as { tags: string[] })
        .filter(read => read.tags.includes(settingsTag))
    ).toEqual([]);
  });

  // Kept for later visitors: a build, a page drawn again once due, one drawn the first time.
  it("fails a production render Next.js may keep, when the database cannot answer", async () => {
    await expect(
      withFailingSettings(outage(), "production", "prerender")
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(keptSettings()).toEqual([]);
  });

  // Nothing of a render drawn for one visit is kept: that visit is shown the page without them.
  it("draws a production render for one visit without regions, says so, and keeps no answer", async () => {
    const { html } = await withFailingSettings(
      outage(),
      "production",
      "request"
    );
    expect(html).toContain("Page body");
    expect(html).not.toContain("data-nextly-region");
    expect(
      vi
        .mocked(console.warn)
        .mock.calls.map(call => String(call[0]))
        .filter(line => line.includes("could not be read"))
    ).toHaveLength(1);
    expect(keptSettings()).toEqual([]);
  });

  it("fails it where the outage is met by the bounded read alone", async () => {
    // The first read fails for another reason, so the bounded one asks again.
    const errors: unknown[] = [new Error("a provider's bug")];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    const readDefault = vi.fn(async () => {
      throw errors.shift() ?? outage();
    });
    try {
      await expect(
        withRelease(false, () =>
          render(
            { page: { content: PAGE_BODY } },
            { extra: { layouts: { readDefault, singles: [SETTINGS] } } }
          )
        )
      ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readDefault).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a static render's", undefined],
    ["a prerender's", "prerender"],
  ])(
    "leaves %s dynamic bail-out to Next.js, never drawing the page without regions",
    async (_what, type) => {
      const bailOut = Object.assign(new Error("Dynamic server usage"), {
        digest: "DYNAMIC_SERVER_USAGE",
      });
      await expect(
        withFailingSettings(bailOut, "production", type)
      ).rejects.toBe(bailOut);
      expect(keptSettings()).toEqual([]);
      expect(
        vi
          .mocked(console.warn)
          .mock.calls.some(call =>
            String(call[0]).includes("could not be read")
          )
      ).toBe(false);
    }
  );

  it.each([
    ["a provider's bug in production", () => new Error("bug"), "production"],
    ["an outage in development", outage, "development"],
  ])(
    "still draws the page without regions for %s",
    async (_what, error, env) => {
      const { html } = await withFailingSettings(error(), env);
      expect(html).toContain("Page body");
      expect(html).not.toContain("data-nextly-region");
    }
  );

  it("still draws the page in production when its reads are used up before the default", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { html } = await render(
        { page: { content: PAGE_BODY } },
        { extra: { maxQueries: 0 } }
      );
      expect(html).toContain("Page body");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a sooner release bound", async () => {
    await withRelease(30, async () => {
      await render({ page: { content: PAGE_BODY } }, { defaultLayout: null });
      const lifetimes = reads()
        .filter(read => read.tags.includes(settingsTag))
        .map(read => read.revalidate);
      expect(lifetimes).toContain(30);
      expect(lifetimes).not.toContain(60);
    });
  });

  it("leaves a page with a usable Layout on the ordinary lifetime", async () => {
    for (const page of [
      { content: PAGE_BODY },
      { content: PAGE_BODY, layout: "landing" },
      { content: PAGE_BODY, layout: "unpublished" },
    ]) {
      await withRelease(false, async () => {
        await render({ page });
        expect(reads().map(read => read.revalidate)).not.toContainEqual(
          expect.any(Number)
        );
      });
    }
  });

  // The bounded reads' answer is the one drawn, so a row they no longer find
  // must not survive from the ordinary read that found it first.
  it("draws no header a bounded read no longer finds published", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const site = (goneAfterFirstRead: readonly string[]) => ({
      page: { content: PAGE_BODY, header: "promo-header" },
      goneAfterFirstRead,
    });
    await withRelease(false, async () => {
      // Control: found by every read, the page's own header is drawn.
      const kept = await render(site([]), { defaultLayout: null, parts: {} });
      expect(kept.html).toContain("Promo header");
      const gone = await render(site(["promo-header"]), {
        defaultLayout: null,
        parts: {},
      });
      expect(gone.html).not.toContain("Promo header");
      expect(gone.html).not.toContain('data-nextly-region="header"');
    });
    expect(warn).toHaveBeenCalled();
  });

  it("draws no footer from the page's own Layout once a bounded read no longer finds it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The page names "main", which is also the site's default; its own header
    // and the site's are not published, so the bounded reads run and re-read
    // "main" as the default.
    const site = (goneAfterFirstRead: readonly string[]) => ({
      page: { content: PAGE_BODY, layout: "main", header: "promo-header" },
      draftOnly: ["promo-header"],
      goneAfterFirstRead,
    });
    const options = { parts: { defaultHeader: "promo-header" } };
    await withRelease(false, async () => {
      // Control: still found, so the page's Layout keeps drawing its footer.
      const kept = await render(site([]), options);
      expect(kept.html).toContain("Main footer");
      const gone = await render(site(["main"]), options);
      expect(gone.html).not.toContain("Main footer");
      expect(gone.html).not.toContain('data-nextly-region="footer"');
    });
    expect(warn).toHaveBeenCalled();
  });

  it("draws no footer from a default Layout a bounded read no longer finds", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The site's own default header is not published, so the header has no
    // usable default and the bounded reads run; the footer comes from "main".
    const site = (goneAfterFirstRead: readonly string[]) => ({
      page: { content: PAGE_BODY },
      draftOnly: ["promo-header"],
      goneAfterFirstRead,
    });
    const options = { parts: { defaultHeader: "promo-header" } };
    await withRelease(false, async () => {
      const kept = await render(site([]), options);
      expect(kept.html).toContain("Main footer");
      const gone = await render(site(["main"]), options);
      expect(gone.html).not.toContain("Main footer");
      expect(gone.html).not.toContain('data-nextly-region="footer"');
    });
    expect(warn).toHaveBeenCalled();
  });
});

/**
 * One write, one revalidation per page that depends on what it wrote, and
 * none for a page that does not.
 *
 * Measured over the tag sets real renders produced: a write busts the tags
 * the write path computes for it, and a cached page is rebuilt when it carries
 * any of them. A page carrying none is untouched; a page carrying exactly one
 * is rebuilt exactly once for that write.
 */
describe("what one Layout write revalidates", () => {
  async function pages() {
    return {
      // Names a published Layout of its own.
      landing: await render({
        page: { content: PAGE_BODY, layout: "landing" },
      }),
      // Names nothing: the default.
      plain: await render({ page: { content: PAGE_BODY } }),
      // Names an unpublished Layout: the default, until that one publishes.
      fallingBack: await render({
        page: { content: PAGE_BODY, layout: "unpublished" },
      }),
    };
  }

  /** How many of `busted` each page carries, page by page. */
  function hits(
    rendered: Record<string, { tags: string[]; staticTags: string[] }>,
    busted: readonly string[]
  ): Record<string, number> {
    return Object.fromEntries(
      Object.entries(rendered).map(([name, page]) => {
        const carried = new Set([...page.tags, ...page.staticTags]);
        return [name, busted.filter(tag => carried.has(tag)).length];
      })
    );
  }

  /** What publishing a Layout busts: its collection, its id, its locale id. */
  const layoutPublish = (id: string) => nextlyTags(LAYOUTS, id, "en");

  it("publishing the default rebuilds each page that uses it once, and not the others", async () => {
    expect(hits(await pages(), layoutPublish("main"))).toEqual({
      landing: 0,
      plain: 1,
      fallingBack: 1,
    });
  });

  it("publishing a page's own Layout rebuilds that page once, and not the others", async () => {
    expect(hits(await pages(), layoutPublish("landing"))).toEqual({
      landing: 1,
      plain: 0,
      fallingBack: 0,
    });
  });

  it("publishing the Layout a page fell back from rebuilds that page once", async () => {
    expect(hits(await pages(), layoutPublish("unpublished"))).toEqual({
      landing: 0,
      plain: 0,
      fallingBack: 1,
    });
  });

  it("changing the default through the settings Single rebuilds each dependent page once", async () => {
    expect(hits(await pages(), nextlySingleTags(SETTINGS))).toEqual({
      landing: 0,
      plain: 1,
      fallingBack: 1,
    });
  });
});

describe("the layouts option at boot", () => {
  it("refuses a bare function", () => {
    expect(() =>
      createBlocksPage({
        // No blocks registered, as the page needs none.
        blocks: createBlockResolver([]),
        collections: ["pages"],
        field: "content",
        layouts: (async () => "main") as never,
      })
    ).toThrow(TypeError);
  });

  it("refuses a provider that names no singles", () => {
    expect(() =>
      createBlocksPage({
        // No blocks registered, as the page needs none.
        blocks: createBlockResolver([]),
        collections: ["pages"],
        field: "content",
        layouts: { readDefault: async () => "main" } as never,
      })
    ).toThrow(/singles/);
  });
});

describe("a Single drawn inside the site's default", () => {
  /** A Single's route over `single`, with the default named, or none. */
  async function renderSingle(
    single: Record<string, unknown>,
    defaultLayout: string | null | false,
    given?: BlocksLayoutsProvider
  ) {
    cached.mockClear();
    const r = siteReader({ page: {} });
    const layouts =
      given ?? provider(defaultLayout === false ? null : defaultLayout);
    const route = createSinglePage({
      slug: "landing-page",
      field: "content",
      blocks: createBlockResolver(coreBlocks),
      styleContext: { breakpoints: BREAKPOINTS },
      nextly: {
        ...(r.nextly as object),
        findSingle: async () => ({ id: "s", content: PAGE_BODY, ...single }),
      } as never,
      ...(defaultLayout === false ? {} : { layouts }),
    });
    const element = await throughBoundary(route.SinglePage());
    return {
      html: renderToStaticMarkup(element as ReactElement),
      tags: cached.mock.calls.flatMap(
        call => (call[0] as { tags: string[] }).tags
      ),
    };
  }

  it("draws the default's header, the Single, then its footer, tagged by the default", async () => {
    const { html, tags } = await renderSingle({}, "main");

    const header = html.indexOf('<header data-nextly-region="header">');
    const body = html.indexOf("Page body");
    const footer = html.indexOf('<footer data-nextly-region="footer">');
    expect(header).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(header);
    expect(footer).toBeGreaterThan(body);
    for (const tag of DEFAULT_TAGS) expect(tags).toContain(tag);
  });

  it("offers a Single no choice: its own fields never pick or drop the set", async () => {
    // Fields named as a page's picker and switch, on a Single that happens to
    // hold them: neither chooses anything there.
    const named = await renderSingle({ layout: "landing" }, "main");
    expect(named.html).toContain("Main header");
    expect(named.html).not.toContain("Landing header");

    const off = await renderSingle({ noHeaderFooter: true }, "main");
    expect(off.html).toContain("Main header");
  });

  it("takes a provider whose read is a method of its own class", async () => {
    // A provider is any object of the right shape, a class instance among
    // them: its read lives on the prototype and reads the instance's state.
    class SettingsProvider implements BlocksLayoutsProvider {
      readonly singles = [SETTINGS];
      constructor(private readonly id: string) {}
      async readDefault(): Promise<string | null> {
        return this.id;
      }
    }
    const { html } = await renderSingle(
      {},
      "main",
      new SettingsProvider("main")
    );
    expect(html).toContain("Main header");
  });

  it("draws the Single exactly as before while the site has no default", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const none = await renderSingle({}, null);
    const before = await renderSingle({}, false);
    expect(none.html).not.toContain("data-nextly-region");
    expect(none.html).toBe(before.html);
  });
});

// Pages here outrun their caps, and a route logs that after a short quiet.
afterAll(afterOverrunLines);
