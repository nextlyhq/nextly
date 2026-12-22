/**
 * The Content panel's Views, as the route answers them: one paged read per
 * View, and the numbers beside them in one read.
 *
 * Every read is made as the reader, across the types their Content menu
 * lists (`viewTypes`), so a View never shows more than the lists it gathers.
 * Waiting for my review is the workflows domain's own list and number, read
 * from there; it is not answered here.
 *
 * @module domains/content-views/content-views
 * @experimental
 */

import type { ReadCaller } from "../../services/dashboard/readable-resources";

import { draftsCount, draftsPage, type ViewCount } from "./drafts";
import { recentlyEditedPage } from "./recently-edited";
import { scheduledCount, scheduledPage } from "./scheduled";
import { viewTypes, type ContentViewPage } from "./view-rows";

/** The Views read here, as their addresses name them. */
export const CONTENT_VIEWS = ["drafts", "scheduled", "recent"] as const;

/** One of {@link CONTENT_VIEWS}. */
export type ContentView = (typeof CONTENT_VIEWS)[number];

/**
 * The numbers beside the Views. Recently edited has none. Scheduled is
 * absent (`null`) for a reader who may not read releases, for whom the View
 * is not shown at all.
 *
 * @experimental
 */
export interface ContentViewCounts {
  drafts: ViewCount;
  scheduled: ViewCount | null;
}

/**
 * The numbers beside the Views, for one panel load: each bounded however many
 * types the site has.
 *
 * @experimental
 */
export async function contentViewCounts(
  caller: ReadCaller
): Promise<ContentViewCounts> {
  const types = await viewTypes(caller);
  // One instant for both, as one panel load asks them.
  const now = new Date();
  const [drafts, scheduled] = await Promise.all([
    draftsCount(caller, types, now),
    scheduledCount(caller, types),
  ]);
  return { drafts, scheduled };
}

/**
 * One page of a View, after `before` when it is given; `null` for Scheduled
 * when the reader may not read releases.
 *
 * @experimental
 */
export async function contentViewPage(
  view: ContentView,
  caller: ReadCaller,
  options: { limit: number; before?: string }
): Promise<ContentViewPage | null> {
  const types = await viewTypes(caller);
  switch (view) {
    case "drafts":
      return draftsPage(caller, types, options);
    case "scheduled":
      return scheduledPage(caller, types, options);
    case "recent":
      return recentlyEditedPage(caller, types, options);
  }
}
