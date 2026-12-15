/**
 * Which header and which footer a stored page draws, read from the site: the
 * page's own choice per part, the site's default per part, and the header &
 * footer set a page or the site still names. It reads and never writes.
 */
import { describe, expect, it } from "vitest";

import { effectivePartsFor, publishedComponentIds } from "./effective-parts";
import type { DefaultLayoutDirectApi } from "./store";

interface SetRow {
  readonly id: string;
  readonly header?: string;
  readonly footer?: string;
}

/**
 * A Direct API over one settings document, some header & footer sets and
 * some components. `published` names the sets and components published now.
 * Every write and every read is recorded.
 */
function siteReading(args: {
  settings?: Record<string, unknown>;
  sets?: readonly SetRow[];
  published: readonly string[];
}): { nextly: DefaultLayoutDirectApi; writes: string[]; reads: string[] } {
  const writes: string[] = [];
  const reads: string[] = [];
  const record = (what: string) => async () => {
    writes.push(what);
    return {};
  };
  const nextly = {
    findSingle: async () => {
      reads.push("settings");
      return args.settings ?? null;
    },
    find: async ({
      collection,
      where,
      status,
    }: {
      collection: string;
      where: { id: { in: string[] } };
      status: string;
    }) => {
      reads.push(`${collection}:${[...where.id.in].sort().join(",")}`);
      expect(status).toBe("published");
      const live = where.id.in.filter(id => args.published.includes(id));
      if (collection === "layouts") {
        return {
          items: (args.sets ?? [])
            .filter(set => live.includes(set.id))
            .map(set => ({
              id: set.id,
              areas: [
                ...(set.header === undefined
                  ? []
                  : [{ area: "header", component: set.header }]),
                ...(set.footer === undefined
                  ? []
                  : [{ area: "footer", component: set.footer }]),
              ],
            })),
          meta: { hasNext: false },
        };
      }
      return { items: live.map(id => ({ id })), meta: { hasNext: false } };
    },
    findByID: record("findByID"),
    create: record("create"),
    update: record("update"),
    delete: record("delete"),
    updateSingle: record("updateSingle"),
    jobs: { queue: record("jobs.queue") },
  } as unknown as DefaultLayoutDirectApi;
  return { nextly, writes, reads };
}

const slugs = {
  layouts: "layouts",
  settings: "page-builder-settings",
  components: "components",
};

const MAIN_SET: SetRow = {
  id: "main",
  header: "main-header",
  footer: "main-footer",
};
const LIVE = [
  "main",
  "promo-set",
  "main-header",
  "main-footer",
  "promo-header",
  "new-footer",
];

describe("effectivePartsFor", () => {
  it("draws the site's stored default for each part, for a page that follows the site", async () => {
    const { nextly, writes } = siteReading({
      settings: { defaultHeader: "main-header", defaultFooter: "main-footer" },
      published: LIVE,
    });
    expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
      header: { kind: "component", id: "main-header", source: "default" },
      footer: { kind: "component", id: "main-footer", source: "default" },
    });
    expect(writes).toEqual([]);
  });

  it("draws the Promo header with the site's footer, and follows a changed default footer", async () => {
    const page = { header: "promo-header" };
    const before = siteReading({
      settings: { defaultHeader: "main-header", defaultFooter: "main-footer" },
      published: LIVE,
    });
    expect(await effectivePartsFor(page, { ...before, slugs })).toEqual({
      header: { kind: "component", id: "promo-header", source: "page" },
      footer: { kind: "component", id: "main-footer", source: "default" },
    });
    const after = siteReading({
      settings: { defaultHeader: "main-header", defaultFooter: "new-footer" },
      published: LIVE,
    });
    expect((await effectivePartsFor(page, { ...after, slugs })).footer).toEqual(
      {
        kind: "component",
        id: "new-footer",
        source: "default",
      }
    );
  });

  it("draws none for a part the page chose None for, while the site has a published default", async () => {
    const { nextly } = siteReading({
      settings: { defaultHeader: "main-header", defaultFooter: "main-footer" },
      published: LIVE,
    });
    expect(
      await effectivePartsFor({ noFooter: true }, { nextly, slugs })
    ).toEqual({
      header: { kind: "component", id: "main-header", source: "default" },
      footer: { kind: "none", reason: "chose-none" },
    });
  });

  it("falls back to the site's default for a page naming a header that is not published", async () => {
    const { nextly } = siteReading({
      settings: { defaultHeader: "main-header" },
      published: LIVE,
    });
    expect(
      (await effectivePartsFor({ header: "draft-header" }, { nextly, slugs }))
        .header
    ).toEqual({
      kind: "component",
      id: "main-header",
      source: "default",
      fellBackFrom: "draft-header",
    });
  });

  it("draws none, as the site chose, for a part whose site default is None", async () => {
    const { nextly } = siteReading({
      settings: { defaultLayout: "main", noDefaultHeader: true },
      sets: [MAIN_SET],
      published: LIVE,
    });
    expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
      header: { kind: "none", reason: "default-none" },
      footer: {
        kind: "component",
        id: "main-footer",
        source: "default",
        set: "main",
      },
    });
  });

  describe("while a page or the site still names a header & footer set", () => {
    it("draws the default set's parts for a page that names nothing", async () => {
      const { nextly } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [MAIN_SET],
        published: LIVE,
      });
      expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
        header: {
          kind: "component",
          id: "main-header",
          source: "default",
          set: "main",
        },
        footer: {
          kind: "component",
          id: "main-footer",
          source: "default",
          set: "main",
        },
      });
    });

    it("draws the set a page names, part by part, unless the page chose that part", async () => {
      const { nextly } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [
          MAIN_SET,
          { id: "promo-set", header: "promo-header", footer: "main-footer" },
        ],
        published: LIVE,
      });
      expect(
        await effectivePartsFor({ layout: "promo-set" }, { nextly, slugs })
      ).toEqual({
        header: {
          kind: "component",
          id: "promo-header",
          source: "page",
          set: "promo-set",
        },
        footer: {
          kind: "component",
          id: "main-footer",
          source: "page",
          set: "promo-set",
        },
      });
      expect(
        await effectivePartsFor(
          { layout: "promo-set", footer: "new-footer" },
          { nextly, slugs }
        )
      ).toEqual({
        header: {
          kind: "component",
          id: "promo-header",
          source: "page",
          set: "promo-set",
        },
        footer: { kind: "component", id: "new-footer", source: "page" },
      });
    });

    it("follows the site for a page naming a set that is not published", async () => {
      const { nextly } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [MAIN_SET, { id: "draft-set", header: "promo-header" }],
        published: LIVE,
      });
      expect(
        await effectivePartsFor({ layout: "draft-set" }, { nextly, slugs })
      ).toEqual({
        header: {
          kind: "component",
          id: "main-header",
          source: "default",
          set: "main",
        },
        footer: {
          kind: "component",
          id: "main-footer",
          source: "default",
          set: "main",
        },
      });
    });

    it("draws none for both parts while the old switch is on, without reading the sets", async () => {
      const { nextly, reads } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [MAIN_SET],
        published: LIVE,
      });
      expect(
        await effectivePartsFor(
          { layout: "main", noHeaderFooter: true },
          { nextly, slugs }
        )
      ).toEqual({
        header: { kind: "none", reason: "chose-none" },
        footer: { kind: "none", reason: "chose-none" },
      });
      expect(reads.some(read => read.startsWith("layouts:"))).toBe(false);
    });

    it("falls back to the default set's header for a page whose own header is a draft while the old switch is on", async () => {
      // The page names a header, which beats the switch for that part; while
      // it is a draft the page draws the site's header, here the default
      // set's, as the route draws it. The footer stays off with the switch.
      const { nextly } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [MAIN_SET],
        published: LIVE,
      });
      expect(
        await effectivePartsFor(
          { noHeaderFooter: true, header: "draft-header" },
          { nextly, slugs }
        )
      ).toEqual({
        header: {
          kind: "component",
          id: "main-header",
          source: "default",
          set: "main",
          fellBackFrom: "draft-header",
        },
        footer: { kind: "none", reason: "chose-none" },
      });
    });

    it("says no default is set where the default set is not published", async () => {
      const { nextly } = siteReading({
        settings: { defaultLayout: "main" },
        sets: [MAIN_SET],
        published: ["main-header", "main-footer"],
      });
      expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
        header: { kind: "none", reason: "no-default" },
        footer: { kind: "none", reason: "no-default" },
      });
    });
  });

  it("draws a set's parts as the set draws them, asking nothing about their components", async () => {
    const { nextly, reads } = siteReading({
      settings: { defaultLayout: "main" },
      sets: [MAIN_SET],
      published: ["main"],
    });
    expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
      header: {
        kind: "component",
        id: "main-header",
        source: "default",
        set: "main",
      },
      footer: {
        kind: "component",
        id: "main-footer",
        source: "default",
        set: "main",
      },
    });
    expect(reads).toEqual(["settings", "layouts:main"]);
  });

  it("asks about published components in one read, and reads no set it does not need", async () => {
    const { nextly, reads } = siteReading({
      settings: {
        defaultLayout: "main",
        defaultHeader: "main-header",
        defaultFooter: "main-footer",
      },
      sets: [MAIN_SET],
      published: LIVE,
    });
    await effectivePartsFor({ header: "promo-header" }, { nextly, slugs });
    expect(reads).toEqual([
      "settings",
      "components:main-footer,main-header,promo-header",
    ]);
  });
});

describe("publishedComponentIds", () => {
  it("finds every published component when asked about more than one query returns", async () => {
    // The collection query clamps its page size, as the store does, and
    // returns the first rows silently: a published component past the clamp
    // must still be found.
    const ids = Array.from(
      { length: 600 },
      (_, n) => `c${String(n).padStart(3, "0")}`
    );
    const nextly = {
      find: async ({
        where,
        limit,
      }: {
        where: { id: { in: string[] } };
        limit: number;
      }) => ({
        items: where.id.in.slice(0, Math.min(limit, 500)).map(id => ({ id })),
        meta: { hasNext: false },
      }),
    } as unknown as DefaultLayoutDirectApi;
    const published = await publishedComponentIds(nextly, "components", ids);
    expect(published.size).toBe(600);
    expect(published.has("c599")).toBe(true);
  });
});
