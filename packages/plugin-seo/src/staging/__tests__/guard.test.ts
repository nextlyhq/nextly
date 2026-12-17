/**
 * The staging guard: which hosts are kept out of search, where the site's
 * production addresses come from, and the header the Proxy sends. Every host
 * of a site that isn't production is kept out, a production address
 * included; on production, every host but its addresses.
 */
import type { PluginContext, SiteEnvironment } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { siteView } from "../../__tests__/site-view";
import { keepRecord } from "../../address-record/__tests__/record-double";
import type { SiteRules } from "../../resolver/page-levels";
import { siteProductionAddresses } from "../../canonical";
import { decideStanding, keptOutOfSearch, stagingGuard } from "../guard";

// The address record's notes, as each context keeps them.
vi.mock("../../address-record/store", async importOriginal => ({
  ...(await importOriginal()),
  ...(await import("../../address-record/__tests__/record-double"))
    .recordDouble,
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * What core tells the plugin about the site: its environment, not held, and
 * the production addresses its deploy names.
 */
const siteOf = (
  environment: SiteEnvironment = "production",
  productionAddresses: readonly string[] = []
): PluginContext["site"] => siteView({ environment, productionAddresses });

/** A plugin context on `site` whose standing note is read by `note`. */
function withNote(
  note: () => Promise<string | undefined>,
  site: PluginContext["site"] = siteOf()
): PluginContext {
  const ctx = { self: { collections: {} }, site } as unknown as PluginContext;
  keepRecord(ctx, [], note);
  return ctx;
}

/** A plugin context whose record holds `standing`, counting its reads. */
function context(
  standing?: "listable" | "guarded",
  site: PluginContext["site"] = siteOf()
) {
  const reads = { count: 0 };
  const ctx = withNote(async () => {
    reads.count += 1;
    return standing;
  }, site);
  return { ctx, reads };
}

const rules =
  (productionAddresses: string[]) => async (): Promise<SiteRules> => ({
    productionAddresses,
    patterns: {},
  });

describe("which hosts are kept out of search", () => {
  it("on production, every host but the production addresses, where some are known", () => {
    const own = ["https://acme.example", "https://acme.de"];
    const kept = (origin: string, standing: "listable" | "guarded") =>
      keptOutOfSearch("production", origin, own, standing);
    expect(kept("https://acme.example", "guarded")).toBe(false);
    expect(kept("https://acme.de", "guarded")).toBe(false);
    expect(kept("https://acme.vercel.app", "listable")).toBe(true);
    expect(kept("http://acme.example", "listable")).toBe(true);
  });

  it("on production with none known: every host of a new site, none of a live one", () => {
    const kept = (standing: "listable" | "guarded" | undefined) =>
      keptOutOfSearch("production", "https://acme.example", [], standing);
    expect(kept("guarded")).toBe(true);
    expect(kept("listable")).toBe(false);
    // Before the standing is decided, a site is served as it was.
    expect(kept(undefined)).toBe(false);
  });

  it.each(["staging", "local"] as const)(
    "every host of a %s site, its production addresses and a listable standing included",
    environment => {
      const own = ["https://acme.example"];
      expect(
        keptOutOfSearch(environment, "https://acme.example", own, undefined)
      ).toBe(true);
      expect(
        keptOutOfSearch(environment, "https://acme.example", [], "listable")
      ).toBe(true);
      expect(
        keptOutOfSearch(environment, "https://acme.example", [], undefined)
      ).toBe(true);
    }
  );
});

// How core reads `NEXTLY_PRODUCTION_ADDRESSES` into origins is core's own
// test (`domains/environments/__tests__/production-addresses.test.ts`).
describe("the production addresses", () => {
  it("are core's for the deploy where it names any, else the settings' own", () => {
    expect(
      siteProductionAddresses(siteOf("production", ["https://acme.example"]), [
        "https://settings.example",
      ])
    ).toEqual(["https://acme.example"]);
    expect(
      siteProductionAddresses(siteOf(), [
        "https://settings.example/",
        "https://settings.example",
        "nope",
      ])
    ).toEqual(["https://settings.example"]);
    expect(siteProductionAddresses(siteOf(), undefined)).toEqual([]);
  });
});

describe("the Proxy handler", () => {
  it("sends noindex from any other host, the deploy's addresses winning", async () => {
    const { ctx } = context(
      "listable",
      siteOf("production", ["https://acme.example"])
    );
    const guard = stagingGuard(rules(["https://settings.example"]));

    expect(
      await guard.handle(new Request("https://preview.acme.dev/about"), ctx)
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
    expect(
      await guard.handle(new Request("https://acme.example/about"), ctx)
    ).toBeUndefined();
    // The settings' address is overridden by the deploy's.
    expect(
      await guard.handle(new Request("https://settings.example/about"), ctx)
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
  });

  it("takes the settings' addresses where the environment names none", async () => {
    const { ctx } = context("listable");
    const guard = stagingGuard(rules(["https://acme.example"]));
    expect(
      await guard.handle(new Request("https://acme.example/"), ctx)
    ).toBeUndefined();
    expect(
      await guard.handle(new Request("https://copy.acme.example/"), ctx)
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
  });

  it("keeps a new site with no address out of search, and leaves a live one listed", async () => {
    const guarded = stagingGuard(rules([]));
    expect(
      await guarded.handle(
        new Request("https://acme.example/"),
        context("guarded").ctx
      )
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
    const listable = stagingGuard(rules([]));
    expect(
      await listable.handle(
        new Request("https://acme.example/"),
        context("listable").ctx
      )
    ).toBeUndefined();
  });

  it("with addresses named, never waits on the database, even when it is down", async () => {
    const reads = { count: 0 };
    const ctx = withNote(
      async () => {
        reads.count += 1;
        throw new Error("database unavailable");
      },
      siteOf("production", ["https://acme.example"])
    );
    const guard = stagingGuard(rules([]));

    expect(
      await guard.handle(new Request("https://preview.acme.dev/"), ctx)
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
    expect(reads.count).toBe(0);
  });

  it.each(["staging", "local"] as const)(
    "on a %s site, sends noindex from every host, a production address included, without reading the database",
    async environment => {
      const reads = { count: 0 };
      const site = (addresses: readonly string[]) =>
        withNote(
          async () => {
            reads.count += 1;
            return "listable";
          },
          siteOf(environment, addresses)
        );
      const noindex = { headers: { "X-Robots-Tag": "noindex" } };

      // The deploy names the address the request reached.
      const named = stagingGuard(rules([]));
      expect(
        await named.handle(
          new Request("https://acme.example/about"),
          site(["https://acme.example"])
        )
      ).toEqual(noindex);
      // Only the settings name it, on a site whose standing is listable.
      const saved = stagingGuard(rules(["https://acme.example"]));
      expect(
        await saved.handle(new Request("https://acme.example/"), site([]))
      ).toEqual(noindex);
      expect(reads.count).toBe(0);
    }
  );

  it("reads the standing again until it is decided", async () => {
    // The first request comes before the start has recorded the standing;
    // the guarded standing recorded next must count from the next request.
    let standing: string | undefined;
    const ctx = withNote(async () => standing);
    const guard = stagingGuard(rules([]));

    expect(
      await guard.handle(new Request("https://acme.example/"), ctx)
    ).toBeUndefined();
    standing = "guarded";
    expect(
      await guard.handle(new Request("https://acme.example/"), ctx)
    ).toEqual({ headers: { "X-Robots-Tag": "noindex" } });
  });

  it("without the environment, waits on the database for the first request only", async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      let answer: Promise<string | undefined> = Promise.resolve("guarded");
      const ctx = withNote(() => {
        reads += 1;
        return answer;
      });
      const guard = stagingGuard(rules([]));
      const noindex = { headers: { "X-Robots-Tag": "noindex" } };
      expect(
        await guard.handle(new Request("https://acme.example/"), ctx)
      ).toEqual(noindex);

      // Past the half minute the database stops answering: the request is
      // still answered at once, from what was read, and the read goes on in
      // the background.
      vi.advanceTimersByTime(31_000);
      answer = new Promise<string | undefined>(() => undefined);
      expect(
        await guard.handle(new Request("https://acme.example/"), ctx)
      ).toEqual(noindex);
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the standing at most every half minute", async () => {
    const { ctx, reads } = context("listable");
    const guard = stagingGuard(rules([]));
    for (let i = 0; i < 5; i++) {
      await guard.handle(new Request("https://acme.example/"), ctx);
    }
    expect(reads.count).toBe(1);
  });
});

/**
 * A new plugin context with no standing recorded, whose one site type lists
 * `pages` in turn, keeping the standing it records.
 */
function startingContext(pages: { holds: unknown[] }[][]) {
  const ctx = {
    self: { collections: {} },
    publicAddresses: {
      types: async () => ["authors"],
      held: async ({ after }: { after?: string }) => {
        const index = after === undefined ? 0 : Number(after);
        const next = index + 1 < pages.length ? String(index + 1) : undefined;
        return {
          items: (pages[index] ?? []).map((item, n) => ({
            holder: { collection: "authors", id: `${index}-${n}` },
            ...item,
          })),
          ...(next === undefined ? {} : { next }),
        };
      },
    },
  } as unknown as PluginContext;
  const { notes } = keepRecord(ctx);
  return { ctx, recorded: notes };
}

describe("the standing a site starts with", () => {
  it("is guarded where the stored documents hold no address", async () => {
    // Authors, say: stored, but with no page of their own on the site.
    const { ctx, recorded } = startingContext([[{ holds: [] }, { holds: [] }]]);
    expect(await decideStanding(ctx)).toBe("guarded");
    expect([...recorded.values()]).toEqual(["guarded"]);
  });

  it("is listable where a page holds an address, however far into the list", async () => {
    const { ctx } = startingContext([
      [{ holds: [] }],
      [{ holds: [] }, { holds: [{ locale: "en", path: "/about" }] }],
    ]);
    expect(await decideStanding(ctx)).toBe("listable");
  });
});
