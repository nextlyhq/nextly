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
      settings: { noDefaultHeader: true, defaultFooter: "main-footer" },
      published: LIVE,
    });
    expect(await effectivePartsFor({}, { nextly, slugs })).toEqual({
      header: { kind: "none", reason: "default-none" },
      footer: { kind: "component", id: "main-footer", source: "default" },
    });
  });

  it("reads no header & footer set a page or the site still holds", async () => {
    // A page and settings stored before the sets were dropped: the set and
    // the switch they name are left alone, and the parts follow the site.
    const { nextly, reads } = siteReading({
      settings: { defaultLayout: "main", defaultHeader: "main-header" },
      sets: [MAIN_SET],
      published: LIVE,
    });
    expect(
      await effectivePartsFor(
        { layout: "main", noHeaderFooter: true },
        { nextly, slugs }
      )
    ).toEqual({
      header: { kind: "component", id: "main-header", source: "default" },
      footer: { kind: "none", reason: "no-default" },
    });
    expect(reads.some(read => read.startsWith("layouts:"))).toBe(false);
  });

  it("asks about published components in one read", async () => {
    const { nextly, reads } = siteReading({
      settings: {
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
