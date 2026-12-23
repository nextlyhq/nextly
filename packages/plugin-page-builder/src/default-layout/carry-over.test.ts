import type { PagePart, PartResolution } from "@nextlyhq/blocks-engine";
import type {
  FieldRewriteCopy,
  FieldRewriteRequest,
  FieldRewriteResult,
} from "@nextlyhq/plugin-sdk";
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { LayoutRemovalStore } from "../layout-removal/store";

import {
  CARRY_OVER_REASON,
  carryOverMark,
  carryOverSets,
  isCarriedRecord,
  SETS_RETIRING,
  type CarryOverDeps,
  type CarryOverDirectApi,
} from "./carry-over";
import { effectivePartsFor } from "./effective-parts";

type Row = Record<string, unknown>;

/** One stored page: its live row and the working draft it may hold. */
interface StoredPage {
  live: Row;
  draft: Row | null;
  rev: number;
}

/**
 * A site held in memory, answering the Direct API calls the carry-over and
 * the per-part reader make, and the field rewrite as core makes it: per copy,
 * from the version read, refusing a stale one.
 */
function fakeSite(seed: {
  layouts: Row[];
  components: Row[];
  settings: Row;
  pages: { id: string; live: Row; draft?: Row }[];
}) {
  const layouts = new Map(seed.layouts.map(row => [String(row.id), row]));
  const components = seed.components;
  let settings: Row = { ...seed.settings, _rev: "s1" };
  const pages = new Map<string, StoredPage>(
    seed.pages.map(page => [
      page.id,
      {
        live: { id: page.id, ...page.live },
        draft: page.draft === undefined ? null : { id: page.id, ...page.draft },
        rev: 1,
      },
    ])
  );
  const rewrites: FieldRewriteRequest[] = [];

  const matches = (row: Row, where: unknown): boolean => {
    if (where === undefined) return true;
    const filter = where as Record<string, Record<string, unknown>> & {
      or?: unknown[];
    };
    if (filter.or !== undefined)
      return filter.or.some(each => matches(row, each));
    return Object.entries(filter).every(([field, condition]) => {
      const value = row[field];
      if ("equals" in condition) return value === condition.equals;
      if ("in" in condition) {
        return (condition.in as unknown[]).includes(value);
      }
      if ("greater_than" in condition) {
        return String(value) > String(condition.greater_than);
      }
      if ("exists" in condition) {
        return (value !== null && value !== undefined) === condition.exists;
      }
      return true;
    });
  };
  const list = (rows: Row[], args: Row) => {
    const wanted =
      args.status === "published"
        ? rows.filter(row => row.status === "published")
        : rows;
    const found = wanted
      .filter(row => matches(row, args.where))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const limit = typeof args.limit === "number" ? args.limit : found.length;
    return {
      items: found.slice(0, limit).map(row => ({ ...row })),
      meta: { hasNext: found.length > limit },
    };
  };

  const nextly = {
    find: async (args: Row) => {
      if (args.collection === "layouts")
        return list([...layouts.values()], args);
      if (args.collection === "components") return list(components, args);
      return list(
        [...pages.values()].map(page => ({
          ...page.live,
          _rev: `r${page.rev}`,
        })),
        args
      );
    },
    findByID: async (args: Row) => {
      if (args.collection === "layouts") {
        const row = layouts.get(String(args.id));
        if (row === undefined) throw NextlyError.notFound({});
        return { ...row, _rev: "l1", _isWorkingDraft: false };
      }
      const page = pages.get(String(args.id));
      if (page === undefined) throw NextlyError.notFound({});
      const copy = page.draft ?? page.live;
      return {
        ...copy,
        _rev: `r${page.rev}`,
        _isWorkingDraft: page.draft !== null,
      };
    },
    findSingle: async () => ({ ...settings }),
    updateSingle: async (args: { data: Row }) => {
      const { _rev, _overwrite, ...data } = args.data;
      if (_overwrite !== true && _rev !== settings._rev) {
        throw new NextlyError({
          code: "STALE_VERSION",
          publicMessage: "stale",
          logMessage: "stale",
        });
      }
      settings = { ...settings, ...data, _rev: `${String(settings._rev)}+` };
      return { item: settings };
    },
    delete: async (args: Row) => {
      layouts.delete(String(args.id));
      return { message: "deleted", item: { id: args.id } };
    },
  } as unknown as CarryOverDirectApi;

  /** The rewrite core makes: each copy its own value, from the version read. */
  const rewrite = async (
    request: FieldRewriteRequest
  ): Promise<FieldRewriteResult> => {
    rewrites.push(request);
    const page = pages.get(request.id);
    if (page === undefined) throw NextlyError.notFound({});
    if (request.expectedVersion !== `r${page.rev}`) {
      throw new NextlyError({
        code: "STALE_VERSION",
        publicMessage: "stale",
        logMessage: "stale",
      });
    }
    const from = "from" in request.set ? request.set.from : () => request.set;
    const copies: FieldRewriteCopy[] = [];
    for (const [form, row] of [
      ["live", page.live],
      ["draft", page.draft],
    ] as const) {
      if (row === null) continue;
      row[request.field] = await from(row[request.field], {
        form,
        locale: null,
      });
      copies.push({ form, locale: null });
    }
    page.rev += 1;
    return { version: `r${page.rev}`, copies };
  };

  /** What each page draws now, by the reader the page route shares. */
  const drawn = async (): Promise<
    Record<string, Record<PagePart, PartResolution>>
  > => {
    const answer: Record<string, Record<PagePart, PartResolution>> = {};
    for (const [id, page] of pages) {
      answer[id] = await effectivePartsFor(page.live, {
        nextly,
        slugs: {
          layouts: "layouts",
          settings: "settings",
          components: "components",
        },
      });
    }
    return answer;
  };

  return {
    nextly,
    rewrite,
    rewrites,
    drawn,
    layouts,
    pages,
    settings: () => settings,
  };
}

/** A removal fence that always admits the carry-over's removal. */
const OPEN_FENCE = {
  mark: async () => ({ kind: "marked" }),
  advance: async () => true,
  settle: async () => true,
  stop: async () => true,
} as unknown as LayoutRemovalStore;

/** Fresh deps over `site`, with a record held in memory. */
function depsOver(
  site: ReturnType<typeof fakeSite>,
  rewrite = site.rewrite
): CarryOverDeps & { record: () => string | null } {
  let record: string | null = null;
  return {
    nextly: site.nextly,
    slugs: {
      layouts: "layouts",
      settings: "settings",
      components: "components",
    },
    pagesSlug: "pages",
    rewrite,
    mark: {
      read: async () => record,
      readOn: async () => record,
      write: async value => {
        record = value;
      },
    },
    removals: OPEN_FENCE,
    retirement: { carried: false },
    warn: () => undefined,
    now: () => new Date("2026-12-15T00:00:00.000Z"),
    record: () => record,
  };
}

const published = (id: string, extra: Row = {}): Row => ({
  id,
  status: "published",
  ...extra,
});

/** A site holding a default set, Promo sharing its footer, and four pages. */
function siteWithSets() {
  return fakeSite({
    layouts: [
      published("set-main", {
        areas: [
          { area: "header", component: "h-main" },
          { area: "footer", component: "f-main" },
        ],
      }),
      published("set-promo", {
        areas: [
          { area: "header", component: "h-promo" },
          { area: "footer", component: "f-main" },
        ],
      }),
      {
        id: "set-draft",
        status: "draft",
        areas: [{ area: "header", component: "h-promo" }],
      },
    ],
    components: [
      published("h-main"),
      published("f-main"),
      published("h-promo"),
    ],
    settings: { defaultLayout: "set-main" },
    pages: [
      { id: "p1-home", live: published("p1-home", { layout: null }) },
      {
        id: "p2-black-friday",
        live: published("p2-black-friday", { layout: "set-promo" }),
      },
      {
        id: "p3-landing",
        live: published("p3-landing", { noHeaderFooter: true }),
      },
      { id: "p4-old", live: published("p4-old", { layout: "set-draft" }) },
      {
        id: "p5-drafted",
        live: published("p5-drafted", { layout: null }),
        draft: { status: "draft", layout: "set-promo" },
      },
    ],
  });
}

describe("carryOverSets", () => {
  it("leaves every page drawing what it drew, retires the sets, and records it", async () => {
    const site = siteWithSets();
    const before = await site.drawn();
    const deps = depsOver(site);

    const outcome = await carryOverSets(deps);

    expect(outcome).toStrictEqual({ kind: "carried", pages: 4, sets: 3 });
    expect(await site.drawn()).toStrictEqual(
      // The same components; only where each came from is said differently.
      Object.fromEntries(
        Object.entries(before).map(([id, parts]) => [
          id,
          {
            header: withoutSource(parts.header),
            footer: withoutSource(parts.footer),
          },
        ])
      )
    );
    expect(site.layouts.size).toBe(0);
    expect(site.settings()).toMatchObject({
      defaultLayout: null,
      defaultHeader: "h-main",
      noDefaultHeader: false,
      defaultFooter: "f-main",
      noDefaultFooter: false,
    });
    expect(isCarriedRecord(deps.record())).toBe(true);
    expect(deps.retirement.carried).toBe(true);
  });

  it("gives each page its parts by the shared rule, and moves a working draft too", async () => {
    const site = siteWithSets();
    await carryOverSets(depsOver(site));
    const stored = (id: string) => {
      const page = site.pages.get(id);
      return {
        live: pick(page?.live),
        draft: page?.draft === null ? null : pick(page?.draft),
      };
    };
    // A part the default set shares follows the site; the other is named.
    expect(stored("p2-black-friday").live).toStrictEqual({
      layout: null,
      noHeaderFooter: false,
      header: "h-promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
    // The switch: None for both.
    expect(stored("p3-landing").live).toMatchObject({
      noHeaderFooter: false,
      noHeader: true,
      noFooter: true,
    });
    // A set that is not published: the site default for both.
    expect(stored("p4-old").live).toMatchObject({
      layout: null,
      header: null,
      noHeader: false,
      footer: null,
      noFooter: false,
    });
    // The working draft named Promo; the live row named nothing.
    expect(stored("p5-drafted").draft).toMatchObject({
      layout: null,
      header: "h-promo",
    });
    expect(stored("p5-drafted").live).toMatchObject({
      layout: null,
      header: null,
    });
  });

  it("draws the same after every single rewrite, not only at the end", async () => {
    const site = siteWithSets();
    const before = await site.drawn();
    const states: string[] = [];
    const deps = depsOver(site, async request => {
      const done = await site.rewrite(request);
      states.push(JSON.stringify(componentsOf(await site.drawn())));
      return done;
    });

    await carryOverSets(deps);

    expect(states.length).toBeGreaterThan(3);
    for (const state of states) {
      expect(state).toBe(JSON.stringify(componentsOf(before)));
    }
    expect(site.rewrites.every(each => each.reason === CARRY_OVER_REASON)).toBe(
      true
    );
  });

  it("stopped part way, leaves the sets and the settings and draws as before; the next pass finishes", async () => {
    const site = siteWithSets();
    const before = componentsOf(await site.drawn());
    let calls = 0;
    const failing = depsOver(site, async request => {
      calls += 1;
      if (calls === 2) throw new Error("the database went away");
      return site.rewrite(request);
    });

    await expect(carryOverSets(failing)).rejects.toThrow(
      "the database went away"
    );

    expect(site.layouts.size).toBe(3);
    expect(site.settings().defaultLayout).toBe("set-main");
    expect(failing.record()).toBe(SETS_RETIRING);
    expect(failing.retirement.carried).toBe(false);
    expect(componentsOf(await site.drawn())).toStrictEqual(before);

    const resumed = { ...failing, rewrite: site.rewrite };
    const outcome = await carryOverSets(resumed);
    expect(outcome.kind).toBe("carried");
    expect(componentsOf(await site.drawn())).toStrictEqual(before);
  });

  it("leaves a page saved while it ran for the next pass, with every set still there", async () => {
    const site = siteWithSets();
    const deps = depsOver(site, async request => {
      if (request.id === "p2-black-friday") {
        throw new NextlyError({
          code: "STALE_VERSION",
          publicMessage: "stale",
          logMessage: "stale",
        });
      }
      return site.rewrite(request);
    });

    const outcome = await carryOverSets(deps);

    expect(outcome).toStrictEqual({ kind: "unfinished", pages: 3, waiting: 1 });
    expect(site.layouts.size).toBe(3);
    expect(site.settings().defaultLayout).toBe("set-main");
    expect(deps.retirement.carried).toBe(false);
  });

  it("reads one record and finds nothing named once done, and carries again what an import brings back", async () => {
    const site = siteWithSets();
    const deps = depsOver(site);
    await carryOverSets(deps);
    site.rewrites.length = 0;

    expect(await carryOverSets(deps)).toStrictEqual({
      kind: "carried-before",
    });
    expect(site.rewrites).toHaveLength(0);

    // An archive made before the upgrade brings a set and a page on it back.
    site.layouts.set(
      "set-old",
      published("set-old", {
        areas: [{ area: "header", component: "h-promo" }],
      })
    );
    site.pages.set("p9-restored", {
      live: published("p9-restored", { layout: "set-old" }),
      draft: null,
      rev: 1,
    });
    const again = await carryOverSets(deps);
    expect(again.kind).toBe("carried");
    expect(site.layouts.size).toBe(0);
    expect(pick(site.pages.get("p9-restored")?.live)).toMatchObject({
      header: "h-promo",
      noFooter: true,
    });
  });
});

describe("carryOverSets, edge cases", () => {
  it("moves a page whose set is stored blank, rather than finding it again on every pass", async () => {
    const site = fakeSite({
      layouts: [],
      components: [],
      settings: { defaultLayout: null },
      pages: [{ id: "p1", live: published("p1", { layout: "" }) }],
    });
    const deps = depsOver(site);

    expect((await carryOverSets(deps)).kind).toBe("carried");
    expect(site.pages.get("p1")?.live.layout).toBeNull();
  });

  it("names a set's part whose component was never published, as the editor's rule does", async () => {
    const site = fakeSite({
      layouts: [
        published("set-main", {
          areas: [
            { area: "header", component: "h-main" },
            { area: "footer", component: "f-main" },
          ],
        }),
        published("set-new", {
          areas: [
            { area: "header", component: "h-unfinished" },
            { area: "footer", component: "f-main" },
          ],
        }),
      ],
      components: [
        published("h-main"),
        published("f-main"),
        { id: "h-unfinished", status: "draft" },
      ],
      settings: { defaultLayout: "set-main" },
      pages: [{ id: "p1", live: published("p1", { layout: "set-new" }) }],
    });

    await carryOverSets(depsOver(site));

    expect(pick(site.pages.get("p1")?.live)).toMatchObject({
      header: "h-unfinished",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
  });
});

/** A resolution without its set or source, which a carry-over changes. */
function withoutSource(resolution: PartResolution): PartResolution {
  return resolution.kind === "component"
    ? {
        kind: "component",
        id: resolution.id,
        source: expect.any(String) as unknown as "page",
      }
    : { kind: "none", reason: expect.any(String) as unknown as "no-default" };
}

/** What each page draws, as components or none. */
function componentsOf(
  drawn: Record<string, Record<PagePart, PartResolution>>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(drawn).map(([id, parts]) => [
      id,
      (["header", "footer"] as const)
        .map(part =>
          parts[part].kind === "component" ? parts[part].id : "none"
        )
        .join(" / "),
    ])
  );
}

/**
 * The six part and set fields of a copy, as a read gives them: a field never
 * written reads as no component, or off.
 */
function pick(row: Row | null | undefined): Row {
  const out: Row = {};
  for (const field of ["layout", "header", "footer"]) {
    out[field] = row?.[field] ?? null;
  }
  for (const field of ["noHeaderFooter", "noHeader", "noFooter"]) {
    out[field] = row?.[field] === true;
  }
  return out;
}

describe("carryOverMark", () => {
  it("reads the record through a caller's transaction, never the pooled database", async () => {
    const pooled = vi.fn();
    const db = {
      select: pooled,
      insert: pooled,
      update: pooled,
      table: () => ({ name: "name", value: "value" }),
    } as unknown as Parameters<typeof carryOverMark>[0];
    const asked: unknown[] = [];
    const executor = {
      select: () => ({
        from: (table: unknown) => ({
          where: (condition: unknown) => ({
            limit: async () => {
              asked.push(table, condition);
              return [{ value: SETS_RETIRING }];
            },
          }),
        }),
      }),
    };

    expect(await carryOverMark(db, "sqlite").readOn(executor)).toBe(
      SETS_RETIRING
    );
    expect(asked).toHaveLength(2);
    expect(pooled).not.toHaveBeenCalled();
  });
});
