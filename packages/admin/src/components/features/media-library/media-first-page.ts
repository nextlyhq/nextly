/**
 * Media's first page: what the library asks for when it opens, named once,
 * so its route can start that read while the screen's code is still loading
 * and the screen's own first read is the same request, which it then takes
 * instead of asking again (`startMediaListRead`, `fetchMedia`).
 *
 * @module components/features/media-library/media-first-page
 */

import { mediaActiveFolderId } from "@admin/context/providers/media-active-folder";
import { startMediaListRead } from "@admin/services/mediaApi";
import type { MediaParams } from "@admin/types/media";

import { mediaLibraryView } from "./media-library-view";

/** How the library lists its items until the reader changes it. */
export const MEDIA_FIRST_PAGE = {
  /** A grid of 6 columns by 4 rows. */
  pageSize: 24,
  sortBy: "uploadedAt",
  sortOrder: "desc",
} as const;

/**
 * The read the library asks first, as it would ask it now: its first page,
 * in the folder and view it opens on (both last as long as the admin's frame,
 * so a return to Media opens where the reader left it), with no search or
 * type filter, which a visit starts without.
 */
export function mediaFirstPageParams(): MediaParams {
  return {
    page: 1,
    limit: MEDIA_FIRST_PAGE.pageSize,
    folderId: mediaActiveFolderId(),
    view: mediaLibraryView() ?? undefined,
    sortBy: MEDIA_FIRST_PAGE.sortBy,
    sortOrder: MEDIA_FIRST_PAGE.sortOrder,
  };
}

/** Start Media's first page ahead of its screen. Never throws. */
export function startMediaFirstPage(): void {
  startMediaListRead(mediaFirstPageParams());
}
