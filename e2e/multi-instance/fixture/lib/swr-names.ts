/**
 * The names the fixture's stale-while-revalidate reads and the driver's
 * checks share. A module of its own, importing nothing, so the checks read
 * them without loading the app.
 */

/** The kind of the line each fill logs. */
export const SWR_RENDER_KIND = "fixture-swr-render";

/**
 * How long each fill takes: longer than any answer served from the cache, so
 * a read that waited for a fill is told apart by its time alone.
 */
export const SWR_FILL_MS = 1_500;

/** The tag the stale-while-revalidate read carries. */
export const SWR_NOTE_TAG = "fixture-swr-notes";

/** The tag the `"use cache: remote"` read carries. */
export const SWR_REMOTE_TAG = "fixture-swr-remote-notes";

/**
 * The reads the immediate expiry and the short window checks make, each its
 * own key and tag: no check starts on an entry another one marked.
 */
export const SWR_ALONE_READS = {
  immediate: "fixture-swr-immediate-notes",
  window: "fixture-swr-window-notes",
} as const;

/** One of {@link SWR_ALONE_READS}. */
export type SwrAloneRead = keyof typeof SWR_ALONE_READS;
