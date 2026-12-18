/**
 * A page built in code prerendered by `next build` under Cache Components.
 *
 * Next.js waits for cached reads while it prerenders, never for a query
 * awaited outside one: once no cached read is pending it ends the prerender,
 * and a cached read started after that is refused ("use cache" called after
 * prerender ended). So every query the page's head waits on before its SEO is
 * read must run inside a cached read: Nextly's start, where nothing in the
 * build worker has started it, and the build's record of the page. One
 * awaited outside made the head of every such page fail and its route
 * dynamic.
 *
 * Nextly is stood in for where the page asks it, and each query notes
 * whether it ran inside a cached read.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  /** How many cached reads are running right now. */
  cachedDepth: 0,
  started: false,
  /** Each query, and whether a cached read was running it. */
  queries: [] as { what: string; cached: boolean }[],
  keys: [] as string[][],
  cacheComponents: true,
}));

const ctx = vi.hoisted(
  () => ({ self: { collections: {} } }) as unknown as PluginContext
);

const note = (what: string) =>
  world.queries.push({ what, cached: world.cachedDepth > 0 });

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => {
    note("start");
    world.started = true;
    return {};
  },
}));

vi.mock("../../not-found/report", () => ({
  keptSeoContext: () => (world.started ? ctx : undefined),
}));

vi.mock("../build-record", () => ({
  recordBuiltPage: async () => note("build record"),
}));

vi.mock("../store", async importOriginal => ({
  ...(await importOriginal<typeof import("../store")>()),
  readCodePage: async () => {
    note("code page");
    return undefined;
  },
}));

vi.mock("nextly/runtime", () => ({
  cachedReadRegistered: () => world.cacheComponents,
  cachedFind: async (
    reader: () => Promise<unknown>,
    options: { keyParts: string[] }
  ) => {
    world.keys.push(options.keyParts);
    world.cachedDepth++;
    try {
      return await reader();
    } finally {
      world.cachedDepth--;
    }
  },
  contentPageMetadata: async () => ({ title: "Answered" }),
  contentPageStructuredData: async () => "{}",
}));

const { keepCodeRoutes } = await import("../connections");
const { seoMetadata, seoStructuredData } = await import("../metadata");

beforeEach(() => {
  world.cachedDepth = 0;
  world.started = false;
  world.queries = [];
  world.keys = [];
  world.cacheComponents = true;
  keepCodeRoutes({ read: async () => [], buildDir: () => "/site/.next" });
  vi.stubEnv("NEXT_PHASE", "phase-production-build");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a page built in code prerendered under Cache Components", () => {
  it("starts Nextly and records the page inside cached reads", async () => {
    expect((await seoMetadata("/shop/a")).title).toBe("Answered");

    expect(world.queries.map(query => query.what)).toEqual([
      "start",
      "build record",
      "code page",
    ]);
    expect(world.queries.filter(query => !query.cached)).toEqual([]);
  });

  it("waits on nothing outside a cached read once Nextly has started", async () => {
    world.started = true;

    expect(await seoStructuredData("/shop/a")).toBe("{}");

    expect(world.queries.map(query => query.what)).toEqual([
      "build record",
      "code page",
    ]);
    expect(world.queries.filter(query => !query.cached)).toEqual([]);
  });

  it("records each page under its own key, the same for the head and the structured data", async () => {
    world.started = true;

    await seoMetadata("/shop/a");
    await seoStructuredData("/shop/a");
    await seoMetadata("/shop/b");

    const recordKeys = world.keys
      .filter(key => key[0] === "nextly-seo-built-code-page")
      .map(key => JSON.stringify(key));
    expect(recordKeys).toHaveLength(3);
    expect(recordKeys[0]).toBe(recordKeys[1]);
    expect(recordKeys[2]).not.toBe(recordKeys[0]);
  });

  it("records the page directly where the app reads without Cache Components", async () => {
    world.cacheComponents = false;
    world.started = true;

    await seoMetadata("/shop/a");

    expect(world.queries).toEqual([
      { what: "build record", cached: false },
      { what: "code page", cached: true },
    ]);
  });

  it("records nothing, and caches no record, while the site is served", async () => {
    vi.unstubAllEnvs();
    world.started = true;

    await seoMetadata("/shop/a");

    expect(world.queries.map(query => query.what)).toEqual(["code page"]);
    expect(
      world.keys.some(key => key[0] === "nextly-seo-built-code-page")
    ).toBe(false);
  });
});
