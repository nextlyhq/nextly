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
import { isApiError } from "@admin/lib/api/parseApiError";
import { shouldRetryQuery } from "@admin/lib/api/query-retry";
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
 * page ahead of the route's guard. Refused for a reason asking again could
 * change (`mayAnswerOtherwise`: a session, or a passing failure) once the
 * screen is reading the entry, it is asked again as the screen asks
 * (`fetchMedia`, which refreshes an expired session or signs in), so the
 * screen never shows that refusal. Any other refusal, a reader who may not
 * read Media above all, is the answer: asked again, it would only be refused
 * again. Refused with no screen reading it for such a reason, the entry is
 * dropped, so no failure is left for a screen mounted later to draw; refused
 * for good, it is kept, and starting it again asks nothing.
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
  // Refused for good already (a reader who may not read Media): the route
  // is preloaded again by each way into it, and asked again the read is only
  // refused again. Kept until the cache is, which a sign-out clears.
  const before = client.getQueryState(queryKey);
  if (before?.status === "error" && !mayAnswerOtherwise(before.error)) return;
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
          if (readers() > 0 && mayAnswerOtherwise(refused)) {
            return fetchMedia(params);
          }
          throw refused;
        }
      },
    })
    .then(() => {
      const after = client.getQueryState(queryKey);
      // A refusal a session could change leaves nothing behind; a refusal
      // for good is kept, so the next start asks nothing.
      if (
        after?.status === "error" &&
        readers() === 0 &&
        mayAnswerOtherwise(after.error)
      ) {
        client.removeQueries({ queryKey, exact: true });
      }
    });
}

/**
 * Whether asking again could answer what refused the early read otherwise:
 * a session the screen's own read can refresh or sign in to (401), or a
 * failure the admin's reads retry by their own rule (no answer at all, 408,
 * 429, a server error). Any other refusal is the answer, a reader who may not
 * read Media above all, and asked again would only be refused again.
 */
function mayAnswerOtherwise(refused: unknown): boolean {
  if (isApiError(refused) && refused.status === 401) return true;
  return shouldRetryQuery(0, refused);
}
