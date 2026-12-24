/**
 * `"use cache: remote"` on a site no host supplies a remote cache for. Under
 * `next start`, Next.js serves the remote kind through its built-in handler
 * unless `cacheHandlers.remote` names another, and with nextly's documented
 * `cacheMaxMemorySize: 0` that handler keeps nothing, so every remote read
 * rendered afresh. Once nextly's handler serves `"use cache"`, it takes the
 * remote kind too, but only while the remote kind is still one of Next.js's
 * built-in handlers: never over an app's `cacheHandlers.remote` or a host's
 * remote cache.
 *
 * Driven through the installed Next.js's own registry, registered as
 * `next start` registers `next.config`'s `cacheHandlers` (its built-in
 * handlers first, then each configured kind), and then nextly's incremental
 * handler constructed, as Next.js constructs it once that is done.
 */
import type { CacheHandler } from "next/dist/server/lib/cache-handlers/types";
import {
  getCacheHandler,
  initializeCacheHandlers,
  setCacheHandler,
} from "next/dist/server/use-cache/handlers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import IncrementalHandler from "../incremental-cache-handler";
import useCacheHandler from "../use-cache-handler";

/** Where a host puts the handlers it supplies, read by Next.js as it starts. */
const HOST_HANDLERS = Symbol.for("@next/cache-handlers");
/** Where Next.js records the handlers it made itself. */
const BUILT_IN_HANDLERS = Symbol.for("@next/cache-handlers-built-in");

/** Forgets what this process learnt, Next.js's registry included. */
function reset(): void {
  const global = globalThis as Record<string | symbol, unknown>;
  delete global.__nextly_incremental_handler_in_use;
  delete global.__nextly_remote_kind_decided;
  for (const key of Object.getOwnPropertySymbols(global)) {
    if (Symbol.keyFor(key)?.startsWith("@next/cache-handlers")) {
      delete global[key];
    }
  }
}

beforeEach(reset);
afterEach(reset);

/** A handler of an app's or a host's own: it keeps nothing, and is told apart by identity. */
function otherHandler(): CacheHandler {
  return {
    get: () => Promise.resolve(undefined),
    set: () => Promise.resolve(),
    refreshTags: () => Promise.resolve(),
    getExpiration: () => Promise.resolve(0),
    updateTags: () => Promise.resolve(),
  };
}

/**
 * Registers `kinds`, in their order, as `next start` registers
 * `next.config`'s `cacheHandlers` with `cacheMaxMemorySize: 0`.
 */
function registerAsNextStart(
  kinds: [kind: "default" | "remote", handler: CacheHandler][]
): void {
  initializeCacheHandlers(0);
  for (const [kind, handler] of kinds) setCacheHandler(kind, handler);
}

/** What Next.js does next, before it renders: construct nextly's incremental handler. */
function constructIncrementalHandler(): void {
  new IncrementalHandler();
}

/** A `use cache` entry as Next.js hands it to `set`. */
function fill(text: string) {
  return {
    value: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
    tags: ["posts"],
    stale: 300,
    timestamp: Date.now(),
    expire: 86_400,
    revalidate: 3600,
  };
}

describe('"use cache: remote" with only cacheHandlers.default naming nextly\'s handler', () => {
  it("is taken by nextly's handler, so a remote read is kept and found again", async () => {
    registerAsNextStart([["default", useCacheHandler]]);
    // The control: before nextly's handler is constructed, the remote kind
    // is Next.js's built-in handler, which keeps nothing.
    const builtIn = getCacheHandler("remote");
    expect(builtIn).toBeDefined();
    expect(builtIn).not.toBe(useCacheHandler);
    await builtIn?.set("remote-key", Promise.resolve(fill("old")));
    expect(await builtIn?.get("remote-key", [])).toBeUndefined();

    constructIncrementalHandler();

    const remote = getCacheHandler("remote");
    expect(remote).toBe(useCacheHandler);
    await remote?.set("remote-key", Promise.resolve(fill("kept")));
    const entry = await remote?.get("remote-key", []);
    expect(entry).toBeDefined();
    await entry?.value.cancel();
  });

  it("is taken once the registry exists, when nextly's handler was first constructed before it", () => {
    // No cacheHandlers registered yet: nothing to read, and nothing thrown.
    expect(() => constructIncrementalHandler()).not.toThrow();
    registerAsNextStart([["default", useCacheHandler]]);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(useCacheHandler);
  });

  it("is taken when nextly's handler was first constructed before cacheHandlers.default was registered", () => {
    // Next.js's built-in handlers exist, but no configured kind is set yet.
    initializeCacheHandlers(0);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).not.toBe(useCacheHandler);
    // Once default is registered, the next construction decides.
    setCacheHandler("default", useCacheHandler);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(useCacheHandler);
  });
});

describe("a remote kind something else serves", () => {
  it("is left to the app's cacheHandlers.remote, listed after default", () => {
    const own = otherHandler();
    registerAsNextStart([
      ["default", useCacheHandler],
      ["remote", own],
    ]);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(own);
  });

  it("is left to the app's cacheHandlers.remote, listed before default", () => {
    const own = otherHandler();
    registerAsNextStart([
      ["remote", own],
      ["default", useCacheHandler],
    ]);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(own);
  });

  it("is left to a host's remote cache", () => {
    const hostDefault = otherHandler();
    const hostRemote = otherHandler();
    (globalThis as Record<symbol, unknown>)[HOST_HANDLERS] = {
      DefaultCache: hostDefault,
      RemoteCache: hostRemote,
    };
    registerAsNextStart([["default", useCacheHandler]]);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(hostRemote);
  });

  it("is left to a host's default cache, which Next.js has serve the remote kind too", () => {
    const hostDefault = otherHandler();
    (globalThis as Record<symbol, unknown>)[HOST_HANDLERS] = {
      DefaultCache: hostDefault,
    };
    registerAsNextStart([["default", useCacheHandler]]);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(hostDefault);
  });
});

describe("a remote kind nextly's handler does not take", () => {
  it("stays Next.js's built-in handler when an app's own handler serves default", () => {
    registerAsNextStart([["default", otherHandler()]]);
    const builtIn = getCacheHandler("remote");
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(builtIn);
  });

  it("stays as it was, and nothing is thrown, when Next.js keeps no record of its built-in handlers", () => {
    registerAsNextStart([["default", useCacheHandler]]);
    const builtIn = getCacheHandler("remote");
    delete (globalThis as Record<symbol, unknown>)[BUILT_IN_HANDLERS];
    expect(() => constructIncrementalHandler()).not.toThrow();
    expect(getCacheHandler("remote")).toBe(builtIn);
  });

  it("is decided once per process: a handler constructed after the decision changes nothing", () => {
    registerAsNextStart([["default", otherHandler()]]);
    const builtIn = getCacheHandler("remote");
    constructIncrementalHandler();
    // The registry is settled before the first construction; were it changed
    // after, a later construction would not decide again.
    setCacheHandler("default", useCacheHandler);
    constructIncrementalHandler();
    expect(getCacheHandler("remote")).toBe(builtIn);
  });
});
