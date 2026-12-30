/**
 * What the stale-mark tests share: the expiry ledger and the stale marks kept
 * in memory, each on a clock that may run ahead of this process's, a `use
 * cache` entry as Next.js hands one over, and a reset of the state the
 * handlers keep on `globalThis`.
 *
 * The stale marks join a mark to a row by the real rule (`mergeStaleMark`),
 * which the integration tests hold the SQL upsert to on every dialect.
 *
 * @module runtime/cache/__tests__/stale-marks-fixtures
 */
import { vi } from "vitest";

import { takePendingExpiries } from "../../../revalidation/expiry-handoff";
import IncrementalHandler from "../incremental-cache-handler";
import type { TagExpiries, TagExpiryLedger } from "../tag-expiry-ledger";
import {
  mergeStaleMark,
  STALE_WINDOW_CAP_MS,
  type StaleMark,
  type StaleMarkWritten,
  type TagStaleMarkLookup,
  type TagStaleMarks,
} from "../tag-stale-marks";
import useCacheHandler from "../use-cache-handler";

/** What Next.js passes for `revalidateTag(tag, "max")`: a year, in seconds. */
export const MAX = { expire: 31_536_000 };

/** An expiry ledger kept in memory, on a clock `skewMs` ahead of this process's. */
export function memoryLedger(skewMs = 0) {
  const rows = new Map<string, number>();
  const now = () => Date.now() + skewMs;
  const record = vi.fn(async (tags: readonly string[]) => {
    for (const tag of tags) rows.set(tag, now());
    return new Map(tags.map(tag => [tag, rows.get(tag) ?? 0] as const));
  });
  const ledger: TagExpiryLedger = {
    record,
    expiriesOf: async (tags): Promise<TagExpiries> => {
      const expired = new Map(
        tags.flatMap(tag => {
          const at = rows.get(tag);
          return at === undefined ? [] : [[tag, at] as const];
        })
      );
      return { now: expired.size > 0 ? now() : undefined, expired };
    },
    prune: async () => 0,
  };
  /** An expiry recorded by another instance. */
  const recordElsewhere = (tag: string) => rows.set(tag, now());
  return { ledger, record, rows, recordElsewhere };
}

/**
 * Stale marks kept in memory, on a clock `skewMs` ahead of this process's.
 * A lookup reports the database's time `lagMs` before it answers, as a
 * statement that ran before its answer arrived does.
 */
export function memoryStaleMarks(skewMs = 0, lagMs = 0) {
  const rows = new Map<string, StaleMark>();
  const now = () => Date.now() + skewMs;
  const record = vi.fn(
    async (
      tags: readonly string[],
      windowMs: number,
      options?: { retried?: boolean }
    ): Promise<StaleMarkWritten | false> => {
      const at = now();
      for (const tag of tags) {
        rows.set(
          tag,
          mergeStaleMark(
            rows.get(tag),
            at,
            Math.min(windowMs, STALE_WINDOW_CAP_MS),
            options
          )
        );
      }
      // The store's clock when it wrote them, as the database's answers.
      return { at };
    }
  );
  const marksOf = vi.fn(
    async (
      tags: readonly string[]
    ): Promise<TagStaleMarkLookup | undefined> => {
      const marks = new Map(
        tags.flatMap(tag => {
          const mark = rows.get(tag);
          return mark === undefined ? [] : [[tag, mark] as const];
        })
      );
      return { now: marks.size > 0 ? now() - lagMs : undefined, marks };
    }
  );
  const store: TagStaleMarks = { record, marksOf, prune: async () => 0 };
  /** A mark recorded by another instance, with a window of `windowMs`. */
  const markElsewhere = (tag: string, windowMs: number) =>
    rows.set(tag, mergeStaleMark(rows.get(tag), now(), windowMs));
  return { store, record, marksOf, rows, markElsewhere, now };
}

/** A `use cache` entry as Next.js hands it to `set`, begun at `timestamp`. */
export function useCacheFill(
  text: string,
  tags: string[],
  timestamp = Date.now()
) {
  return {
    value: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
    tags,
    stale: 300,
    timestamp,
    expire: 86_400,
    revalidate: 3600,
  };
}

/** How the `use cache` handler answers `key`: not at all, stale, or as stored. */
export async function useCacheRead(
  key: string
): Promise<"miss" | "stale" | "fresh"> {
  const entry = await useCacheHandler.get(key, []);
  if (entry === undefined) return "miss";
  await entry.value.cancel();
  return entry.revalidate === -1 ? "stale" : "fresh";
}

/** The revalidate time the incremental fixtures store a cached fetch with. */
export const FETCH_REVALIDATE_SECONDS = 60;

/** A cached fetch as `unstable_cache` stores one, with a revalidate time. */
export const cachedFetch = (revalidate: number = FETCH_REVALIDATE_SECONDS) => ({
  kind: "FETCH",
  data: { headers: {}, body: '"v1"', status: 200, url: "" },
  revalidate,
});

/**
 * How the incremental handler answers `key`, judged as Next.js judges a
 * cached fetch: stale once it is older than its revalidate time.
 */
export async function fetchRead(
  key: string,
  revalidate: number = FETCH_REVALIDATE_SECONDS
): Promise<"miss" | "stale" | "fresh"> {
  const entry = await new IncrementalHandler().get(key, {
    kind: "FETCH",
    revalidate,
  });
  if (entry === null) return "miss";
  return (Date.now() - entry.lastModified) / 1000 > revalidate
    ? "stale"
    : "fresh";
}

/** A fresh process for each case: the handlers keep their state on `globalThis` on purpose. */
export function resetCacheState(): void {
  for (const key of [
    "__nextly_tag_expiry_view",
    "__nextly_cache_entries",
    "__nextly_cache_reads",
    "__nextly_cache_reads_overflowed_at",
    "__nextly_cache_profile_noticed",
    "__nextly_record_retry",
  ]) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  // What an earlier case held for a flush.
  takePendingExpiries();
}
