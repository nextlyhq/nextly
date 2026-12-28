/**
 * What nextly's cache handlers do with the revalidate profile Next.js passes
 * along with a tag expiry.
 *
 * Next.js reduces a `revalidateTag(tag, profile)` call to `{ expire }` in
 * seconds and hands it to every handler. A positive `expire`, as `"max"`
 * gives, asks for stale-while-revalidate: serve the old entry and refresh it
 * in the background until `expire` passes. Both handlers decide here, the
 * same way: such a profile marks the tags stale in the stale marks every
 * instance reads; anything else (no profile, `{ expire: 0 }`, `updateTag`,
 * and so every write Nextly makes itself) expires them at once, through the
 * expiry ledger, as before.
 *
 * One path still expires at once under a profile: an `unstable_cache` read
 * with no revalidate time (`revalidate: false`), which Next.js gives no way to
 * be served stale. The incremental handler says so here, once per process.
 *
 * @module runtime/cache/revalidate-profile
 */
import { getNextlyLogger } from "../../observability/logger";

import { holdFailedRecord, holdFailedStaleMark } from "./record-retry";
import { expireTags, markTagsStale } from "./tag-expiry-view";

/** The profile Next.js passes with a tag expiry, reduced to seconds until expiry. */
export interface TagExpiryDurations {
  expire?: number;
}

/** Where the docs say what the handlers do with a profile. */
const PROFILE_DOCS_URL =
  "https://nextlyhq.com/docs/guides/isr-caching#revalidate-profiles";

/**
 * The stale window `durations` asks for, in seconds, or `undefined` for an
 * immediate expiry: no durations, or an `expire` that is not a positive
 * number.
 */
function staleWindowOf(
  durations: TagExpiryDurations | undefined
): number | undefined {
  const expire = durations?.expire;
  return typeof expire === "number" && expire > 0 ? expire : undefined;
}

/**
 * Expires `tags` at once, or marks them stale when `durations` asks for a
 * window. A mark that cannot be kept (no stale marks published, or no table
 * yet) falls back to expiring at once, as before marks were kept; a mark the
 * database refused is retried as a mark, and expired at once if it keeps
 * failing. A refused expiry is retried, by the next flush and by a timer; no
 * table for the ledger is not: every request would expire the tags again, and
 * until the migration runs no instance shares expiries to miss.
 */
export async function expireOrMarkStale(
  tags: string[],
  durations: TagExpiryDurations | undefined
): Promise<void> {
  const window = staleWindowOf(durations);
  if (window !== undefined) {
    // When the window began: a retry of a refused mark ends where this one
    // would have, rather than opening a new window when it lands.
    const markedAt = Date.now();
    const marked = await markTagsStale(tags, window);
    if (marked === "recorded") return;
    if (marked === "failed") {
      holdFailedStaleMark(tags, window, markedAt);
      return;
    }
  }
  if ((await expireTags(tags)) === "failed") holdFailedRecord(tags);
}

// On `globalThis`, not in this module: Next.js loads each handler from its
// file path, outside the app's bundle, so one process can hold several copies
// of this module, and the line is meant once per process, not per copy.
const globalForNotice = globalThis as unknown as {
  __nextly_cache_profile_noticed?: boolean;
};

/**
 * Logs, once per process, that an `unstable_cache` read with no revalidate
 * time was expired at once although its tags were only marked stale: Next.js
 * judges such a read stale by its age against its revalidate time alone, so
 * it cannot be served while it refreshes. Called as the read is refused.
 */
export function noteStaleReadExpiredAtOnce(tags: readonly string[]): void {
  if (globalForNotice.__nextly_cache_profile_noticed === true) return;
  globalForNotice.__nextly_cache_profile_noticed = true;
  getNextlyLogger().warn({
    kind: "cache-tag-profile-immediate",
    message:
      `An unstable_cache read with no revalidate time (revalidate: false) ` +
      `carries a tag that revalidateTag marked stale with a profile such as ` +
      `"max". Next.js cannot serve such a read stale while it refreshes, so ` +
      `Nextly expired it at once and it renders afresh. cachedFind makes ` +
      `such reads with Cache Components off unless it is given a ` +
      `revalidate time. Give the read a revalidate time, or cache it with ` +
      `"use cache", to have it served stale. See ${PROFILE_DOCS_URL}. ` +
      `Logged once per process.`,
    tags: [...tags],
    docs: PROFILE_DOCS_URL,
  });
}
