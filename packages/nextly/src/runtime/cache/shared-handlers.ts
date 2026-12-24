/**
 * Whether nextly's cache handlers serve this process's cached reads, and the
 * lifetime a cached public read is given in production when they do not.
 *
 * Without them, a write reaches only the cache of the process that made it:
 * another instance, the CLI or a job runner records its expiry where only
 * nextly's handlers read it. No process can count the others, so the bound
 * applies whenever the handlers are not in use: every cached public read is
 * refreshed within a minute of a visit, and nextly says so once, with the
 * setting that lifts it.
 *
 * Next.js 16 loads both handlers before it renders anything. A request's
 * `getIncrementalCache` (`next/dist/server/next-server.js`) imports
 * `cacheHandler`, registers every `cacheHandlers` entry through
 * `loadCustomCacheHandlers`, and only then constructs the request's
 * `IncrementalCache`, which constructs the `cacheHandler` class. A build's
 * `createIncrementalCache` (`next/dist/export/helpers/create-incremental-cache.js`)
 * does the same before it prerenders. By the time a read is cached, the answer
 * here is settled.
 *
 * @module runtime/cache/shared-handlers
 */
import { getNextlyLogger } from "../../observability/logger";

/**
 * The revalidate a cached public read is given, in seconds, without the
 * handlers. Half a minute, so a visit is served a write from elsewhere within
 * a minute: the first read past it gets the entry once while it refreshes. The
 * app's `"use cache"` read function as `create-nextly-app` writes it expires an
 * entry at twice its revalidate and never within 5 minutes, since Next.js
 * leaves an entry that expires sooner out of a static prerender, so no entry
 * is older than 5 minutes.
 */
export const UNSHARED_READ_LIFETIME_SECONDS = 30;

/**
 * Marks nextly's `"use cache"` handler, under a key every copy of its module
 * shares, so the handler Next.js registered is recognised whichever copy
 * Next.js loaded.
 */
export const USE_CACHE_HANDLER_BRAND = Symbol.for("nextly/use-cache-handler");

/** Where Next.js keeps its `"use cache"` handlers by kind (`next/dist/server/use-cache/handlers.js`). */
const NEXT_CACHE_HANDLERS = Symbol.for("@next/cache-handlers-map");

/**
 * Where Next.js records the handlers it made itself rather than took from the
 * app's `cacheHandlers` or from a host (same file): its `isBuiltInCacheHandler`
 * asks this Set.
 */
const NEXT_BUILT_IN_HANDLERS = Symbol.for("@next/cache-handlers-built-in");

const globalForShared = globalThis as unknown as {
  __nextly_incremental_handler_in_use?: boolean;
  __nextly_unshared_reads_warned?: boolean;
  __nextly_remote_kind_decided?: boolean;
};

/** Called as Next.js constructs nextly's incremental handler: it serves this process. */
export function markIncrementalHandlerInUse(): void {
  globalForShared.__nextly_incremental_handler_in_use = true;
}

/** Whether `handler` is nextly's `"use cache"` handler, from whichever copy of its module. */
function isNextlysUseCacheHandler(handler: unknown): boolean {
  return (
    typeof handler === "object" &&
    handler !== null &&
    (handler as Record<symbol, unknown>)[USE_CACHE_HANDLER_BRAND] === true
  );
}

/** Next.js's `"use cache"` handlers by kind, or `undefined` before it registers any. */
function nextCacheHandlers(): Map<unknown, unknown> | undefined {
  const handlers = (globalThis as Record<symbol, unknown>)[NEXT_CACHE_HANDLERS];
  return handlers instanceof Map ? handlers : undefined;
}

/** Whether Next.js serves plain `"use cache"` through nextly's handler. */
function useCacheHandlerServesDefault(): boolean {
  return isNextlysUseCacheHandler(nextCacheHandlers()?.get("default"));
}

/**
 * Has nextly's `"use cache"` handler serve `"use cache: remote"` too, when
 * nothing else does. Under `next start`, Next.js serves the remote kind
 * through a handler of its own unless `cacheHandlers.remote` names another,
 * and with `cacheMaxMemorySize: 0`, as nextly's handlers need, that handler
 * keeps nothing: every remote read would render afresh. A host that supplies
 * a remote cache (Vercel does) puts it in place of Next.js's own.
 *
 * So the remote kind is taken only while all of these hold: nextly's handler
 * serves `default`; the remote kind is still one of the handlers Next.js made
 * itself; and Next.js's registry and its record of those exist at all. An
 * app's `cacheHandlers.remote` and a host's handler are never replaced, and a
 * Next.js that keeps either record elsewhere is left as it is.
 *
 * Called as Next.js constructs nextly's incremental handler, which it does
 * only once it has registered every `cacheHandlers` entry (see the module
 * comment), so the registry is settled and no render has begun. Decided once
 * per process, and only once `default` is no longer one of Next.js's own
 * handlers: a construction before the app's handlers are registered decides
 * nothing, so it cannot lose the claim for the constructions after it.
 *
 * The remote entry is written into Next.js's map rather than through its
 * `setCacheHandler`: the handler is already in the Set Next.js tells of every
 * tag expiry and refresh, as the default kind's, and what `setCacheHandler`
 * adds besides is a front cache for the kind under `next dev` only. So no
 * module of Next.js's is loaded by path for it.
 */
export function takeUnservedRemoteKind(): void {
  if (globalForShared.__nextly_remote_kind_decided === true) return;
  const handlers = nextCacheHandlers();
  // No registry yet (no `cacheHandlers` registered): asked again next time.
  if (handlers === undefined) return;
  const builtIn = (globalThis as Record<symbol, unknown>)[
    NEXT_BUILT_IN_HANDLERS
  ];
  const own = handlers.get("default");
  // `default` still Next.js's own: the app's handlers are not registered yet.
  if (builtIn instanceof Set && builtIn.has(own)) return;
  globalForShared.__nextly_remote_kind_decided = true;
  if (!(builtIn instanceof Set)) return;
  if (!isNextlysUseCacheHandler(own)) return;
  if (!builtIn.has(handlers.get("remote"))) return;
  // The remote kind now reads the same handler as the default kind.
  handlers.set("remote", own);
}

/**
 * Whether nextly's handlers serve a read cached through `"use cache"` (Cache
 * Components) or through `unstable_cache`. The incremental handler is needed
 * either way: with Cache Components it holds the pages those reads render.
 */
function sharedHandlersServe(throughUseCache: boolean): boolean {
  const incremental =
    globalForShared.__nextly_incremental_handler_in_use === true;
  return throughUseCache
    ? incremental && useCacheHandlerServesDefault()
    : incremental;
}

/**
 * The handler settings, as `create-nextly-app` writes them; a test holds the
 * two copies to each other.
 */
const INSTALL_LINES =
  'cacheHandler: require.resolve("nextly/cache-handler"), cacheMaxMemorySize: 0, cacheHandlers: { default: require.resolve("nextly/cache-handlers") }';

/** Where the settings an app needs, and why, are written up. */
const CACHE_COMPONENTS_DOCS_URL =
  "https://nextlyhq.com/docs/getting-started/installation#cache-components";

/**
 * Called once a read was cached, inside a scope Next.js caches in: says, once
 * per process, that such reads are bounded. Only then, since a read outside
 * any such scope (the CLI, a job, instrumentation) runs uncached, and the
 * handlers it would be told to install may still be loaded later.
 */
export function noteCachedRead(throughUseCache: boolean): void {
  if (bounded(throughUseCache)) warnUnshared();
}

/** Says once per process that cached public reads are bounded, and how to lift it. */
function warnUnshared(): void {
  if (globalForShared.__nextly_unshared_reads_warned) return;
  globalForShared.__nextly_unshared_reads_warned = true;
  getNextlyLogger().warn({
    kind: "cache-handlers-not-shared",
    message: `Nextly's cache handlers don't serve this process: none is installed, or the app keeps a cache handler of its own, which a write made outside a request can't reach. So a write by another instance, the CLI or a job reaches no cache here, and cached public reads are refreshed within a minute of a visit until Nextly's handlers serve them. Install them in next.config to see every write on every instance and keep longer lifetimes: ${INSTALL_LINES}. What to set, and why: ${CACHE_COMPONENTS_DOCS_URL}`,
  });
}

/**
 * Whether a read cached this way is bounded: in production, while nextly's
 * handlers do not serve it. Development runs one process, which every write it
 * makes reaches.
 */
function bounded(throughUseCache: boolean): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    !sharedHandlersServe(throughUseCache)
  );
}

/**
 * The lifetime a cached public read is given: `configured`, or, in production
 * without nextly's handlers, at most {@link UNSHARED_READ_LIFETIME_SECONDS}. A
 * read cached until a write expires it (`false`) is refreshed then too.
 */
export function publicReadLifetime(
  configured: number | false,
  throughUseCache: boolean
): number | false {
  if (!bounded(throughUseCache)) return configured;
  return configured === false
    ? UNSHARED_READ_LIFETIME_SECONDS
    : Math.min(configured, UNSHARED_READ_LIFETIME_SECONDS);
}
