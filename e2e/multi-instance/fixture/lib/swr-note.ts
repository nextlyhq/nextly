/**
 * The note behind a read cached for an hour, as a site caches a read of data
 * from another system, so a stale mark is served stale while it refreshes.
 * With Cache Components off it is cached with `unstable_cache` and a
 * revalidate time; the driver's Cache Components leg replaces this file with
 * `swr-note.cache-components.ts` beside it, which uses `"use cache"`.
 */
import { unstable_cache } from "next/cache";

import { fillSwrNote } from "./swr-fill";
import {
  SWR_ALONE_READS,
  SWR_NOTE_TAG,
  SWR_REMOTE_TAG,
  type SwrAloneRead,
} from "./swr-names";

const swrNote = unstable_cache(() => fillSwrNote("swr"), ["fixture-swr-note"], {
  tags: [SWR_NOTE_TAG],
  revalidate: 3600,
});

const swrRemoteNote = unstable_cache(
  () => fillSwrNote("swr-remote"),
  ["fixture-swr-remote-note"],
  { tags: [SWR_REMOTE_TAG], revalidate: 3600 }
);

/** The note, cached for an hour under {@link SWR_NOTE_TAG}. */
export function readSwrNote(): Promise<string | null> {
  return swrNote();
}

/**
 * The note under {@link SWR_REMOTE_TAG}: with Cache Components off there is
 * no `"use cache: remote"`, so the same kind of read as above.
 */
export function readSwrRemoteNote(): Promise<string | null> {
  return swrRemoteNote();
}

const swrAloneNotes = Object.fromEntries(
  Object.entries(SWR_ALONE_READS).map(([read, tag]) => [
    read,
    unstable_cache(() => fillSwrNote(read), [`fixture-swr-${read}-note`], {
      tags: [tag],
      revalidate: 3600,
    }),
  ])
) as Record<SwrAloneRead, () => Promise<string | null>>;

/** The note under `read`'s own key and tag, cached for an hour. */
export function readSwrAloneNote(read: SwrAloneRead): Promise<string | null> {
  return swrAloneNotes[read]();
}
