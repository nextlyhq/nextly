/**
 * nextly's `use cache` handler, Next.js's `cacheHandlers.default`.
 *
 * Entries are kept in this instance's memory, their value streams read once in
 * `set` and replayed as a new stream on every hit. Expiry is the tag expiry
 * ledger's, shared with the incremental handler, so a write made on another
 * instance, or outside any request, reaches `use cache` entries here too. A
 * tag a revalidate profile marked stale, on any instance, makes its entries
 * stale rather than gone: served with `revalidate: -1`, which Next.js answers
 * by refreshing them in the background.
 *
 * @module runtime/cache/use-cache-handler
 */

import { sharedEntries } from "./bounded-entries";
import { retryFailedRecordsAtRead } from "./record-retry";
import {
  expireOrMarkStale,
  type TagExpiryDurations,
} from "./revalidate-profile";
import { USE_CACHE_HANDLER_BRAND } from "./shared-handlers";
import {
  entryState,
  expireAgainAfterStaleFill,
  latestExpiry,
  refreshTagExpiries,
} from "./tag-expiry-view";

/** A `use cache` entry, as Next.js hands it over and asks it back. */
interface CacheEntry {
  value: ReadableStream<Uint8Array>;
  tags: string[];
  stale: number;
  timestamp: number;
  expire: number;
  revalidate: number;
}

interface StoredEntry {
  entry: Omit<CacheEntry, "value">;
  chunks: Uint8Array[];
}

// Looked up on each use, so the store a test resets is the one read.
const entries = () => sharedEntries<StoredEntry>("use-cache");

/**
 * Writes under way, per key. Next.js's contract asks a `get` for a key being
 * written to wait for that write, so concurrent readers see the new value
 * rather than the old one or a miss that starts a second fill.
 */
const writing = new Map<string, Promise<void>>();

/** How long a read waits for a fill under way when the site sets nothing. */
export const DEFAULT_FILL_WAIT_MS = 1_000;

/**
 * The bound the site set, on `globalThis` so every copy of this module that a
 * bundler loads reads the one Nextly published at registration.
 */
const globalForFillWait = globalThis as {
  __nextly_cache_fill_wait_ms?: number;
};

/** Publishes the site's bound on a read's wait for a fill; undefined restores the default. */
export function publishFillWaitMs(ms: number | undefined): void {
  globalForFillWait.__nextly_cache_fill_wait_ms = ms;
}

/** The bound a read waits for a fill under way: the site's, or the default. */
function fillWaitMs(): number {
  const ms = globalForFillWait.__nextly_cache_fill_wait_ms;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0
    ? ms
    : DEFAULT_FILL_WAIT_MS;
}

/**
 * Waits for the write under way for `cacheKey`, if any, for at most the bound.
 * Answers false when the bound passed first: the write then stops counting as
 * under way, so a later read does not wait on it too. A render that never
 * settles, or an instance frozen mid-fill, would otherwise hold every read of
 * the key for as long as the write lasts. The write itself carries on, and
 * stores its value if it does finish.
 */
async function waitForWrite(cacheKey: string): Promise<boolean> {
  const pending = writing.get(cacheKey);
  if (pending === undefined) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const boundPassed = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), fillWaitMs());
  });
  const settledInTime = await Promise.race([
    pending.then(() => true as const),
    boundPassed,
  ]);
  clearTimeout(timer);
  if (!settledInTime && writing.get(cacheKey) === pending) {
    writing.delete(cacheKey);
  }
  return settledInTime;
}

/** A new stream over stored chunks, for one reader. */
function replay(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

const useCacheHandler = {
  // Recognised in the handlers Next.js registered, so reads it serves keep
  // their lifetimes (see shared-handlers).
  [USE_CACHE_HANDLER_BRAND]: true,

  async get(
    cacheKey: string,
    softTags: string[]
  ): Promise<CacheEntry | undefined> {
    // A fill still under way past the bound is answered as a miss, so the
    // caller renders the value itself rather than wait on it any longer.
    if (!(await waitForWrite(cacheKey))) return undefined;
    const stored = entries().get(cacheKey);
    if (stored === undefined) return undefined;
    const tags = [...stored.entry.tags, ...softTags];
    await refreshTagExpiries(tags);
    const state = entryState(tags, stored.entry.timestamp);
    if (state === "gone") {
      entries().deleteIf(cacheKey, stored);
      return undefined;
    }
    // A stale entry is served as Next.js's own handler serves one: with
    // `revalidate: -1`, so it is past its revalidate time whatever that was,
    // and Next.js refreshes it in the background (or, inside a render that
    // will itself be stored, renders it afresh there).
    if (state === "stale") {
      return { ...stored.entry, revalidate: -1, value: replay(stored.chunks) };
    }
    return { ...stored.entry, value: replay(stored.chunks) };
  },

  set(cacheKey: string, pendingEntry: Promise<CacheEntry>): Promise<void> {
    const write = (async () => {
      const { value, ...entry } = await pendingEntry;
      // Outside development an `expire: 0` entry is dynamic: Next.js
      // regenerates it on every read and never serves the stored copy, so it
      // is not stored, and an entry already there is left as it was. In
      // development (`next dev`) it is kept, as Next.js's own handler does.
      // Skipped before the staleness check below: a page drawing a dynamic
      // entry is rendered per request and never kept, so a stale one need
      // expire nothing again, and costs no ledger read.
      if (process.env.NODE_ENV !== "development" && entry.expire === 0) {
        return;
      }
      // A fill that began before one of its tags expired holds the old value.
      // It is not stored, and its tags are expired again as it finishes, so a
      // page that joined it while rendering is refused rather than kept. One
      // that began before a stale mark alone is stored, and read as stale;
      // its tags are marked stale again, so such a page is refreshed too.
      await refreshTagExpiries(entry.tags);
      if (expireAgainAfterStaleFill(entry.tags, entry.timestamp)) {
        await value.cancel();
        return;
      }
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      const reader = value.getReader();
      for (;;) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
        bytes += chunk.byteLength;
      }
      entries().set(cacheKey, { entry, chunks }, bytes);
    })();
    // What a waiting `get` awaits: settled either way, so a write that fails
    // leaves the reader to the entry before it rather than failing it too.
    const settled = write.then(
      () => undefined,
      () => undefined
    );
    writing.set(cacheKey, settled);
    void settled.then(() => {
      if (writing.get(cacheKey) === settled) writing.delete(cacheKey);
    });
    return write;
  },

  // Once per request: what the ledger refused is retried here too, where a
  // timer may never fire (a frozen serverless function). The ledger is asked
  // about the tags each read carries when that read is made.
  async refreshTags(): Promise<void> {
    const retrying = retryFailedRecordsAtRead();
    if (retrying !== undefined) await retrying;
  },

  // Next.js discards an entry begun at or before this, whatever `get` said,
  // so it answers only expiries that have made entries gone: a stale mark
  // whose window is still open would discard what should be served stale.
  async getExpiration(tags: string[]): Promise<number> {
    await refreshTagExpiries(tags);
    return latestExpiry(tags);
  },

  // A profile with a positive `expire` (`"max"`) marks the tags stale on
  // every instance; no profile, `{ expire: 0 }` and `updateTag` expire them
  // at once, as every write Nextly makes does (see revalidate-profile).
  async updateTags(
    tags: string[],
    durations?: TagExpiryDurations
  ): Promise<void> {
    await expireOrMarkStale(tags, durations);
  },
};

export default useCacheHandler;
