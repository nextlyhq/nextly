/**
 * A stale mark as Next.js itself reads it, through the installed Next.js's
 * own `IncrementalCache` with nextly's handler as its `cacheHandler`, and
 * its own registry of `use cache` handlers:
 *
 * - a page and a route response, including one with no revalidate time
 *   (`revalidate: false`), come back with `isStale === true`, which Next.js
 *   serves while it renders afresh in the background, never `-1`, which
 *   would make the visitor wait for that render;
 * - a cached fetch with a revalidate time is stale; one with none
 *   (`unstable_cache` with `revalidate: false`) is a miss, rendered afresh;
 * - `"use cache: remote"` reaches nextly's handler, and is served stale like
 *   `"use cache"`, when `cacheHandlers.remote` names it. (With only
 *   `cacheHandlers.default`, nextly's incremental handler takes the remote kind
 *   as Next.js constructs it: `remote-kind.test.ts`.)
 *
 * Real timers: Next.js judges ages on `performance`'s clock.
 */
import {
  getCacheHandler,
  initializeCacheHandlers,
  setCacheHandler,
} from "next/dist/server/use-cache/handlers";
import { IncrementalCache } from "next/dist/server/lib/incremental-cache";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
import { publishTagExpiryLedger } from "../tag-expiry-view";
import useCacheHandler from "../use-cache-handler";

import {
  memoryLedger,
  memoryStaleMarks,
  resetCacheState,
  useCacheFill,
} from "./stale-marks-fixtures";

const ignore = () => undefined;

/** What `unstable_cache(fn, keys, { revalidate: false })` stores. */
const NO_REVALIDATE = 0xfffffffe;

/** Forgets Next.js's registry of `use cache` handlers. */
function forgetNextHandlers(): void {
  const global = globalThis as Record<string | symbol, unknown>;
  for (const key of Object.getOwnPropertySymbols(global)) {
    if (Symbol.keyFor(key)?.startsWith("@next/cache-handlers")) {
      delete global[key];
    }
  }
}

beforeEach(() => {
  resetCacheState();
  forgetNextHandlers();
  setNextlyLogger({ warn: ignore, error: ignore, info: ignore, debug: ignore });
  publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
});
afterEach(() => {
  publishTagExpiryLedger(null);
  forgetNextHandlers();
  setNextlyLogger(undefined);
});

/** Next.js's own incremental cache, with nextly's handler as its `cacheHandler`. */
function nextIncrementalCache(): IncrementalCache {
  return new IncrementalCache({
    dev: false,
    minimalMode: false,
    flushToDisk: false,
    requestHeaders: {},
    maxMemoryCacheSize: 0,
    fetchCacheKeyPrefix: "",
    previewProps: {
      previewModeId: "preview",
      previewModeSigningKey: "signing",
      previewModeEncryptionKey: "encryption",
    },
    prerenderManifest: {
      version: 4,
      routes: {},
      dynamicRoutes: {},
      notFoundRoutes: [],
      preview: {
        previewModeId: "preview",
        previewModeSigningKey: "signing",
        previewModeEncryptionKey: "encryption",
      },
    },
    CurCacheHandler: IncrementalHandler as never,
  } as never);
}

/** A page or route response's owner, as Next.js passes it with the key. */
const route = (kind: "APP_PAGE" | "APP_ROUTE", sourceRoute: string) => ({
  kind,
  sourceRoute,
});

/** What a stored page or route response is, keyed by its kind. */
const RESPONSES = {
  APP_PAGE: {
    kind: "APP_PAGE",
    html: "<p>old</p>",
    rscData: undefined,
    headers: { "x-next-cache-tags": "posts" },
    postponed: undefined,
    status: 200,
    segmentData: undefined,
  },
  APP_ROUTE: {
    kind: "APP_ROUTE",
    body: Buffer.from('{"old":true}'),
    status: 200,
    headers: { "x-next-cache-tags": "posts" },
  },
};

describe("Next.js's incremental cache reading a stale mark through nextly's handler", () => {
  it.each([
    ["a page with no revalidate time", "APP_PAGE", false],
    ["a page with a revalidate time", "APP_PAGE", 900],
    ["a route response with no revalidate time", "APP_ROUTE", false],
    ["a route response with a revalidate time", "APP_ROUTE", 900],
  ] as const)(
    "serves %s stale, never making the visitor wait",
    async (_case, kind, revalidate) => {
      const cache = nextIncrementalCache();
      const owner = route(kind, `/${kind.toLowerCase()}/[slug]`);
      const ctx = { kind, route: owner, isFallback: false } as never;
      await cache.set(
        `/${kind.toLowerCase()}/hello`,
        RESPONSES[kind] as never,
        {
          route: owner,
          cacheControl: { revalidate, expire: undefined },
          tags: ["posts"],
        } as never
      );
      // The control: fresh before the mark.
      const before = await cache.get(`/${kind.toLowerCase()}/hello`, ctx);
      expect(before?.isStale).toBeFalsy();

      await cache.revalidateTag(["posts"], { expire: 3600 });
      const after = await cache.get(`/${kind.toLowerCase()}/hello`, ctx);

      expect(after?.value).toMatchObject({ kind });
      expect(after?.isStale).toBe(true);
    }
  );

  it("serves a route response with a short expire stale, keeping the expiry it was stored with", async () => {
    const cache = nextIncrementalCache();
    const owner = route("APP_ROUTE", "/app_route/[slug]");
    const ctx = { kind: "APP_ROUTE", route: owner, isFallback: false } as never;
    await cache.set(
      "/app_route/short",
      RESPONSES.APP_ROUTE as never,
      {
        route: owner,
        cacheControl: { revalidate: 1, expire: 1 },
        tags: ["posts"],
      } as never
    );

    await cache.revalidateTag(["posts"], { expire: 3600 });
    const after = await cache.get("/app_route/short", ctx);

    // Within the second it may live: served while it renders afresh.
    expect(after?.isStale).toBe(true);
  });

  it("serves a cached fetch with a revalidate time stale", async () => {
    const cache = nextIncrementalCache();
    const ctx = {
      kind: "FETCH",
      revalidate: 60,
      tags: ["posts"],
      softTags: [],
    } as never;
    await cache.set(
      "fetch-key",
      {
        kind: "FETCH",
        data: { headers: {}, body: '"old"', status: 200, url: "" },
        revalidate: 60,
      } as never,
      { fetchCache: true, tags: ["posts"] } as never
    );
    expect((await cache.get("fetch-key", ctx))?.isStale).toBe(false);

    await cache.revalidateTag(["posts"], { expire: 3600 });

    const after = await cache.get("fetch-key", ctx);
    expect(after?.isStale).toBe(true);
    expect(after?.value).toMatchObject({ kind: "FETCH" });
  });

  it("refuses a cached fetch with no revalidate time, which Next.js could only render afresh", async () => {
    const cache = nextIncrementalCache();
    const ctx = {
      kind: "FETCH",
      revalidate: NO_REVALIDATE,
      tags: ["posts"],
      softTags: [],
    } as never;
    await cache.set(
      "fetch-key",
      {
        kind: "FETCH",
        data: { headers: {}, body: '"old"', status: 200, url: "" },
        revalidate: NO_REVALIDATE,
      } as never,
      { fetchCache: true, tags: ["posts"] } as never
    );
    expect(await cache.get("fetch-key", ctx)).not.toBeNull();

    await cache.revalidateTag(["posts"], { expire: 3600 });

    expect(await cache.get("fetch-key", ctx)).toBeNull();
  });
});

describe('"use cache: remote" under next start', () => {
  /**
   * Registers `kinds` as `next start` registers `next.config`'s
   * `cacheHandlers`: Next.js's built-in handlers first, sized by
   * `cacheMaxMemorySize` (0, as nextly's guide sets it), then each configured
   * kind in its place.
   */
  function registerAsNextStart(kinds: readonly ("default" | "remote")[]) {
    initializeCacheHandlers(0);
    for (const kind of kinds) setCacheHandler(kind, useCacheHandler);
  }

  it("is served by nextly's handler, and served stale under a mark, when cacheHandlers.remote names it", async () => {
    registerAsNextStart(["default", "remote"]);
    const remote = getCacheHandler("remote");
    expect(remote).toBe(useCacheHandler);
    if (remote === undefined) return;

    await remote.set(
      "remote-key",
      Promise.resolve(useCacheFill("old", ["posts"]))
    );
    await new Promise(resolve => setTimeout(resolve, 2));
    await remote.updateTags(["posts"], { expire: 3600 });

    const entry = await remote.get("remote-key", []);
    expect(entry?.revalidate).toBe(-1);
    await entry?.value.cancel();
  });
});
