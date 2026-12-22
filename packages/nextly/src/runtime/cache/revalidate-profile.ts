/**
 * What nextly's cache handlers do with the revalidate profile Next.js passes
 * along with a tag expiry.
 *
 * Next.js reduces a `revalidateTag(tag, profile)` call to `{ expire }` in
 * seconds and hands it to every handler. A positive `expire`, as `"max"`
 * gives, asks for stale-while-revalidate: serve the old entry and refresh it
 * in the background until `expire` passes. The tag expiry ledger keeps one
 * expiry time per tag, which every instance reads, so it cannot carry such a
 * window to another instance: the handlers expire every tag at once. This
 * module says so, once per process, the first time a handler is asked for a
 * window, so a site expecting Next.js's own behaviour learns why its pages
 * render cold after a `"max"` call.
 *
 * @module runtime/cache/revalidate-profile
 */
import { getNextlyLogger } from "../../observability/logger";

/** The profile Next.js passes with a tag expiry, reduced to seconds until expiry. */
export interface TagExpiryDurations {
  expire?: number;
}

/** Where the docs say what the handlers do with a profile today. */
const PROFILE_DOCS_URL =
  "https://nextlyhq.com/docs/guides/isr-caching#revalidate-profiles";

// On `globalThis`, not in this module: Next.js loads each handler from its
// file path, outside the app's bundle, so one process can hold several copies
// of this module, and the line is meant once per process, not per copy.
const globalForNotice = globalThis as unknown as {
  __nextly_cache_profile_noticed?: boolean;
};

/**
 * Logs, once per process, that `durations` asked for a stale-while-revalidate
 * window the handlers do not keep. An immediate expiry (no durations, or an
 * `expire` that is not a positive number) is what the handlers do anyway, and
 * says nothing. Called before the expiry, which goes ahead unchanged.
 */
export function noteProfileExpiredAtOnce(
  tags: readonly string[],
  durations: TagExpiryDurations | undefined
): void {
  const expire = durations?.expire;
  if (typeof expire !== "number" || !(expire > 0)) return;
  if (globalForNotice.__nextly_cache_profile_noticed === true) return;
  globalForNotice.__nextly_cache_profile_noticed = true;
  getNextlyLogger().warn({
    kind: "cache-tag-profile-immediate",
    message:
      `revalidateTag was called with a profile that keeps stale entries for ` +
      `${expire} seconds (such as "max"). Nextly's cache handlers expire ` +
      `these tags immediately for now, so the next read of each entry ` +
      `renders afresh rather than serving the old copy while it refreshes. ` +
      `See ${PROFILE_DOCS_URL}. Logged once per process.`,
    tags: [...tags],
    expireSeconds: expire,
    docs: PROFILE_DOCS_URL,
  });
}
