/**
 * How many pages a change to a component reaches.
 *
 * The properties a plausible implementation gets wrong: counting only the
 * documents that place the component directly (so a page reached through a
 * nested component, or through a Layout, is missed), counting a component or
 * a pattern as a page, counting one page twice when it is reached two ways,
 * missing the pages that fall back to the site's default Layout, and
 * reporting a bounded read as the whole answer.
 */
import { MAX_COMPOSED_DEPTH, REGION_AREAS } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  componentPageReach,
  readOnceEach,
  readPageLayoutRows,
  type PageLayoutRow,
  type PageReachSources,
} from "./component-page-reach";
import type { DocumentsUsing } from "./usage-count";

/** Which documents place each component, by collection. */
type Placements = Record<string, Record<string, (string | null)[]>>;

function sources(args: {
  placements?: Placements;
  incomplete?: readonly string[];
  layouts?: { id: string; components: string[] }[];
  layoutsComplete?: boolean;
  defaultLayout?: string | null;
  /** The site's own default for each part. */
  siteParts?: Record<string, unknown>;
  /** Components published now; every component when absent. */
  publishedComponents?: readonly string[];
  pages?: PageLayoutRow[];
  pagesComplete?: boolean;
}): PageReachSources & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    componentsCollection: "components",
    notPages: new Set(["patterns", "layouts"]),
    pagesCollection: "pages",
    documentsUsingEach: async ids => {
      asked.push([...ids]);
      const out = new Map<string, DocumentsUsing>();
      for (const id of ids) {
        const byCollection = args.placements?.[id] ?? {};
        out.set(id, {
          collections: Object.entries(byCollection).map(
            ([collection, documents]) => ({ collection, documents })
          ),
          complete: !(args.incomplete ?? []).includes(id),
        });
      }
      return out;
    },
    publishedLayouts: async () => ({
      // A set's components fill its header, then its footer.
      layouts: (args.layouts ?? []).map(layout => ({
        ...layout,
        regions: layout.components
          .slice(0, REGION_AREAS.length)
          .map((componentId, at) => ({ area: REGION_AREAS[at]!, componentId })),
      })),
      complete: args.layoutsComplete ?? true,
    }),
    defaultLayout: async () => args.defaultLayout ?? null,
    siteParts: async () => args.siteParts ?? {},
    publishedComponents: async ids =>
      new Set(
        args.publishedComponents === undefined
          ? ids
          : ids.filter(id => args.publishedComponents?.includes(id))
      ),
    // Narrowed as the real source narrows: every page when a default draws
    // one of the components, else the pages naming one of the Layouts, or
    // naming one of the components for a part.
    pagesChoosing: async (layoutIds, includeDefault, components) => ({
      pages: (args.pages ?? []).filter(
        page =>
          includeDefault ||
          (page.layout !== null && layoutIds.includes(page.layout)) ||
          (page.header != null && components.includes(page.header)) ||
          (page.footer != null && components.includes(page.footer))
      ),
      complete: args.pagesComplete ?? true,
    }),
  };
}

describe("the pages a change reaches", () => {
  it("are the pages and Singles placing the component directly", async () => {
    await expect(
      componentPageReach(
        "hero",
        sources({
          placements: { hero: { pages: ["p1", "p2"], home: ["single"] } },
        })
      )
    ).resolves.toEqual({ documents: 3, complete: true });
  });

  it("include the pages reached through a component that places it", async () => {
    const found = sources({
      placements: {
        button: { components: ["card"] },
        card: { pages: ["p1"], components: ["band"] },
        band: { pages: ["p2"] },
      },
    });
    await expect(componentPageReach("button", found)).resolves.toEqual({
      documents: 2,
      complete: true,
    });
    // A level at a time, each component asked about once.
    expect(found.asked).toEqual([["button"], ["card"], ["band"]]);
  });

  it("count neither a component nor a pattern as a page", async () => {
    await expect(
      componentPageReach(
        "hero",
        sources({
          placements: { hero: { components: ["card"], patterns: ["pat"] } },
        })
      )
    ).resolves.toEqual({ documents: 0, complete: true });
  });

  it("include the pages a published Layout naming it wraps", async () => {
    await expect(
      componentPageReach(
        "header",
        sources({
          layouts: [
            { id: "marketing", components: ["header"] },
            { id: "docs", components: ["other"] },
          ],
          defaultLayout: "docs",
          pages: [
            { id: "p1", layout: "marketing", noHeaderFooter: null },
            { id: "p2", layout: "docs", noHeaderFooter: null },
            // The switch wins over the Layout it names.
            { id: "p3", layout: "marketing", noHeaderFooter: true },
          ],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
  });

  it("include the pages falling back to the default Layout, when the default names it", async () => {
    await expect(
      componentPageReach(
        "header",
        sources({
          layouts: [{ id: "main", components: ["header"] }],
          defaultLayout: "main",
          pages: [
            { id: "p1", layout: null, noHeaderFooter: null },
            // Names a Layout that is not published, so it gets the default.
            { id: "p2", layout: "draft-only", noHeaderFooter: false },
            { id: "p3", layout: null, noHeaderFooter: true },
          ],
        })
      )
    ).resolves.toEqual({ documents: 2, complete: true });
  });

  it("include the pages of a Layout naming a component that places it", async () => {
    await expect(
      componentPageReach(
        "logo",
        sources({
          placements: { logo: { components: ["header"] } },
          layouts: [{ id: "main", components: ["header"] }],
          defaultLayout: "main",
          pages: [{ id: "p1", layout: null, noHeaderFooter: null }],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
  });

  it("count a page reached two ways once", async () => {
    await expect(
      componentPageReach(
        "header",
        sources({
          placements: { header: { pages: ["p1"] } },
          layouts: [{ id: "main", components: ["header"] }],
          defaultLayout: "main",
          pages: [{ id: "p1", layout: null, noHeaderFooter: null }],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
  });

  it("read no page when no Layout names it", async () => {
    const found = sources({
      layouts: [{ id: "main", components: ["other"] }],
      pages: [{ id: "p1", layout: null, noHeaderFooter: null }],
      defaultLayout: "main",
    });
    await expect(componentPageReach("hero", found)).resolves.toEqual({
      documents: 0,
      complete: true,
    });
  });

  it("are a floor when any read stopped short", async () => {
    for (const partial of [
      { incomplete: ["hero"] },
      { layoutsComplete: false },
      {
        layouts: [{ id: "main", components: ["hero"] }],
        pagesComplete: false,
      },
    ]) {
      await expect(
        componentPageReach(
          "hero",
          sources({ placements: { hero: { pages: ["p1"] } }, ...partial })
        )
      ).resolves.toEqual({ documents: 1, complete: false });
    }
  });

  it("stop where the renderer stops composing: at its depth cap, exactly", async () => {
    // c0 is the component edited; each c(i+1) places c(i), so c(i) holds it
    // i deep. A page placing c(i) draws it at depth i, which the renderer
    // composes only below its cap. Placed at the cap, it is not drawn there,
    // so that page is not reached, and the count is still exact: a chain past
    // the cap is not a read that stopped short.
    const placements: Placements = {};
    for (let i = 0; i <= MAX_COMPOSED_DEPTH + 2; i += 1) {
      placements[`c${i}`] = {
        components: [`c${i + 1}`],
        pages: [`p${i}`],
      };
    }
    await expect(
      componentPageReach("c0", sources({ placements }))
    ).resolves.toEqual({ documents: MAX_COMPOSED_DEPTH, complete: true });
  });

  it("count a Layout's pages only where it names a component holding it within the cap", async () => {
    const placements: Placements = {};
    for (let i = 0; i <= MAX_COMPOSED_DEPTH + 1; i += 1) {
      placements[`c${i}`] = { components: [`c${i + 1}`] };
    }
    const reach = (named: string) =>
      componentPageReach(
        "c0",
        sources({
          placements,
          layouts: [{ id: "main", components: [named] }],
          defaultLayout: "main",
          pages: [{ id: "p1", layout: null, noHeaderFooter: null }],
        })
      );
    // A Layout draws its component at depth 0, so c(cap - 1) still draws c0.
    await expect(reach(`c${MAX_COMPOSED_DEPTH - 1}`)).resolves.toEqual({
      documents: 1,
      complete: true,
    });
    await expect(reach(`c${MAX_COMPOSED_DEPTH}`)).resolves.toEqual({
      documents: 0,
      complete: true,
    });
  });

  it("count an index row naming no document, which no one can name", async () => {
    await expect(
      componentPageReach(
        "hero",
        sources({ placements: { hero: { pages: ["p1", null] } } })
      )
    ).resolves.toEqual({ documents: 2, complete: true });
  });
});

/** A stored page that chose neither its header nor its footer on its own. */
const NO_PART_CHOICE = {
  header: null,
  noHeader: false,
  footer: null,
  noFooter: false,
} as const;

describe("the stored pages' choices, read for a count", () => {
  /** A `find` double answering `rows` a page at a time, recording each ask. */
  function finder(rows: unknown[]) {
    const asked: Record<string, unknown>[] = [];
    return {
      asked,
      find: async (args: Record<string, unknown>) => {
        asked.push(args);
        const limit = args.limit as number;
        const page = args.page as number;
        const items = rows.slice((page - 1) * limit, page * limit);
        return { items, meta: { hasNext: page * limit < rows.length } };
      },
    };
  }
  type Find = Parameters<typeof readPageLayoutRows>[0]["find"];

  it("are every page's main row, as the system, with only the columns the rule reads", async () => {
    const site = finder([
      {
        id: "a",
        layout: "main",
        noHeaderFooter: false,
        header: { id: "promo-header" },
        noFooter: true,
      },
      { id: "b", layout: { id: "landing" }, noHeaderFooter: true },
      { id: "c", layout: null, noHeaderFooter: null },
    ]);

    const read = await readPageLayoutRows(
      { find: site.find as unknown as Find },
      "pages",
      { naming: null }
    );

    expect(read).toEqual({
      pages: [
        // Each page's own header & footer choice is read with its set, the
        // relation as the id it names.
        {
          id: "a",
          layout: "main",
          noHeaderFooter: false,
          header: "promo-header",
          noHeader: false,
          footer: null,
          noFooter: true,
        },
        { id: "b", layout: "landing", noHeaderFooter: true, ...NO_PART_CHOICE },
        { id: "c", layout: null, noHeaderFooter: null, ...NO_PART_CHOICE },
      ],
      complete: true,
    });
    expect(site.asked).toEqual([
      {
        collection: "pages",
        status: "all",
        sort: "id",
        depth: 0,
        select: {
          id: true,
          layout: true,
          noHeaderFooter: true,
          header: true,
          noHeader: true,
          footer: true,
          noFooter: true,
        },
        limit: 500,
        page: 1,
        overrideAccess: true,
      },
    ]);
  });

  it("narrow to the pages naming the sets asked about", async () => {
    const site = finder([]);

    await readPageLayoutRows({ find: site.find as unknown as Find }, "pages", {
      naming: ["main"],
    });

    expect(site.asked[0]?.where).toEqual({ layout: { in: ["main"] } });
  });

  it("stop at the bound and say the answer is not every page", async () => {
    const site = finder(
      Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, layout: null }))
    );

    const read = await readPageLayoutRows(
      { find: site.find as unknown as Find },
      "pages",
      { naming: null, bound: { rowsPerRead: 2, mostReads: 2 } }
    );

    expect(read.pages.map(row => row.id)).toEqual(["p0", "p1", "p2", "p3"]);
    expect(read.complete).toBe(false);
    expect(site.asked.map(args => [args.page, args.limit])).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it("are whole when the last read allowed was the last page", async () => {
    const site = finder(
      Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, layout: null }))
    );

    const read = await readPageLayoutRows(
      { find: site.find as unknown as Find },
      "pages",
      { naming: null, bound: { rowsPerRead: 2, mostReads: 2 } }
    );

    expect(read.complete).toBe(true);
  });
});

describe("the pages drawing a component as their header or footer", () => {
  const page = (
    id: string,
    parts: Partial<PageLayoutRow> = {}
  ): PageLayoutRow => ({
    id,
    layout: null,
    noHeaderFooter: null,
    ...parts,
  });

  it("are the pages naming it for a part, while it is published", async () => {
    await expect(
      componentPageReach(
        "promo",
        sources({
          pages: [page("black-friday", { header: "promo" }), page("about")],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
  });

  it("are the pages following the site, for the site's default part", async () => {
    await expect(
      componentPageReach(
        "site-footer",
        sources({
          siteParts: { defaultFooter: "site-footer" },
          pages: [
            page("black-friday", { header: "promo" }),
            page("about"),
            page("landing", { noFooter: true }),
          ],
        })
      )
    ).resolves.toEqual({ documents: 2, complete: true });
  });

  it("count a page naming an unpublished header for the default header it falls back to", async () => {
    await expect(
      componentPageReach(
        "site-header",
        sources({
          siteParts: { defaultHeader: "site-header" },
          publishedComponents: ["site-header"],
          pages: [page("black-friday", { header: "draft-promo" })],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
    await expect(
      componentPageReach(
        "draft-promo",
        sources({
          siteParts: { defaultHeader: "site-header" },
          publishedComponents: ["site-header"],
          pages: [page("black-friday", { header: "draft-promo" })],
        })
      )
    ).resolves.toEqual({ documents: 0, complete: true });
  });

  it("leave out a page whose own choice for that part replaces its Layout's", async () => {
    await expect(
      componentPageReach(
        "docs-footer",
        sources({
          layouts: [{ id: "docs", components: ["docs-header", "docs-footer"] }],
          pages: [
            page("guide", { layout: "docs" }),
            page("faq", { layout: "docs", footer: "promo-footer" }),
          ],
        })
      )
    ).resolves.toEqual({ documents: 1, complete: true });
  });

  it("leave out a page whose set the read stopped before, for the parts that set draws", async () => {
    const reach = (layoutsComplete: boolean) =>
      componentPageReach(
        "site-footer",
        sources({
          siteParts: { defaultFooter: "site-footer" },
          // "docs" is not among the sets read.
          layouts: [],
          layoutsComplete,
          pages: [
            page("about"),
            page("guide", { layout: "docs" }),
            page("sale", { layout: "docs", footer: "site-footer" }),
          ],
        })
      );
    // A whole read: "docs" is not published, so "guide" follows the site.
    await expect(reach(true)).resolves.toEqual({
      documents: 3,
      complete: true,
    });
    // A read that stopped short: "docs" may be published and draw its own
    // footer, so "guide" is not counted; "sale" chose the footer itself.
    await expect(reach(false)).resolves.toEqual({
      documents: 2,
      complete: false,
    });
  });
});

describe("counting several components in one request", () => {
  it("reads the site's Layouts and settings once for all of them, and counts each as on its own", async () => {
    const reads = { layouts: 0, defaultLayout: 0, siteParts: 0 };
    const base = sources({
      siteParts: { defaultHeader: "site-header" },
      pages: [
        { id: "home", layout: null, noHeaderFooter: null },
        {
          id: "black-friday",
          layout: null,
          noHeaderFooter: null,
          header: "promo",
        },
      ],
    });
    const counted: PageReachSources = {
      ...base,
      publishedLayouts: () => {
        reads.layouts += 1;
        return base.publishedLayouts();
      },
      defaultLayout: () => {
        reads.defaultLayout += 1;
        return base.defaultLayout();
      },
      siteParts: () => {
        reads.siteParts += 1;
        return base.siteParts();
      },
    };
    const shared = readOnceEach(counted);
    await expect(componentPageReach("site-header", shared)).resolves.toEqual({
      documents: 1,
      complete: true,
    });
    await expect(componentPageReach("promo", shared)).resolves.toEqual({
      documents: 1,
      complete: true,
    });
    expect(reads).toEqual({ layouts: 1, defaultLayout: 1, siteParts: 1 });
  });
});
