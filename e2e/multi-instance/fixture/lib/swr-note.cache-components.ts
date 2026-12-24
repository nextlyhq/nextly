/**
 * The note behind a read cached for an hour, under Cache Components: one
 * `"use cache"` read and one `"use cache: remote"` read, as a site's reads of
 * data from another system are. Copied over `swr-note.ts` for the driver's
 * Cache Components leg only: Next.js refuses `"use cache"` in a build with
 * Cache Components off.
 */
import { cacheLife, cacheTag } from "next/cache";

import { fillSwrNote } from "./swr-fill";
import {
  SWR_ALONE_READS,
  SWR_NOTE_TAG,
  SWR_REMOTE_TAG,
  type SwrAloneRead,
} from "./swr-names";

/** The note, cached for an hour under {@link SWR_NOTE_TAG}. */
export async function readSwrNote(): Promise<string | null> {
  "use cache";
  cacheTag(SWR_NOTE_TAG);
  cacheLife({ stale: 300, revalidate: 3600, expire: 86_400 });
  return fillSwrNote("swr");
}

/**
 * The note through `"use cache: remote"`, which Nextly's handler serves under
 * `next start`: the fixture's `next.config` names only `cacheHandlers.default`,
 * as the guide does, and nothing else serves the remote kind.
 */
export async function readSwrRemoteNote(): Promise<string | null> {
  "use cache: remote";
  cacheTag(SWR_REMOTE_TAG);
  cacheLife({ stale: 300, revalidate: 3600, expire: 86_400 });
  return fillSwrNote("swr-remote");
}

/** The note under `read`'s own key (its argument) and tag, cached for an hour. */
export async function readSwrAloneNote(
  read: SwrAloneRead
): Promise<string | null> {
  "use cache";
  cacheTag(SWR_ALONE_READS[read]);
  cacheLife({ stale: 300, revalidate: 3600, expire: 86_400 });
  return fillSwrNote(read);
}
