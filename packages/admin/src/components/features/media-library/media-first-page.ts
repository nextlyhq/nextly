/**
 * Media's first page: what the library asks for when it opens, named once,
 * so its route can start that read while the screen's code is still loading.
 * The read fills the screen's own cache entry (`mediaListKey`), so the screen
 * finds it there, on its way or answered, and asks nothing more; and the
 * cache treats it as any read: a later change to the library refreshes it, a
 * sign-out clears it, and a fresh answer already there is not asked again.
 *
 * @module components/features/media-library/media-first-page
 */

import { mediaActiveFolderId } from "@admin/context/providers/media-active-folder";
import { mediaListKey } from "@admin/hooks/queries/useMedia";
import { adminQueryClient } from "@admin/lib/api/admin-query-client";
import { fetchMedia, fetchMediaOnce } from "@admin/services/mediaApi";
import type { MediaListResponse, MediaParams } from "@admin/types/media";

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

/**
 * Start Media's first page ahead of its screen, into the screen's cache
 * entry; nothing where a fresh answer is there or the read is on its way.
 * Never throws.
 *
 * It is sent as is (`fetchMediaOnce`): the admin may not yet know whether the
 * browser is signed in, and a refusal must not move the visitor to the sign-in
 * page ahead of the route's guard. Refused once the screen is reading the
 * entry, it is asked again as the screen asks (`fetchMedia`, which refreshes
 * an expired session or signs in), so the screen never shows that refusal.
 * Refused with no screen reading it, the entry is dropped, so no failure is
 * left for a screen mounted later to draw.
 */
export function startMediaFirstPage(): void {
  const client = adminQueryClient();
  if (client === null) return;
  const params = mediaFirstPageParams();
  const queryKey = mediaListKey(params);
  const readers = (): number =>
    client
      .getQueryCache()
      .find({ queryKey, exact: true })
      ?.getObserversCount() ?? 0;
  void client
    .prefetchQuery<MediaListResponse>({
      queryKey,
      // A failure is handled below, once; a screen reading the entry retries
      // by its own rules.
      retry: false,
      queryFn: async () => {
        try {
          return await fetchMediaOnce(params);
        } catch (refused) {
          if (readers() > 0) return fetchMedia(params);
          throw refused;
        }
      },
    })
    .then(() => {
      if (
        client.getQueryState(queryKey)?.status === "error" &&
        readers() === 0
      ) {
        client.removeQueries({ queryKey, exact: true });
      }
    });
}
