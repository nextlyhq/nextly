/**
 * The content types the Content menu lists for the signed-in reader, from the
 * one server read every listing place shares (`GET /api/admin-meta/content-menu`):
 * the Content panel, the Content page, the command palette and the
 * dashboard's Content card all draw and count from it, so none can list a
 * type another leaves out. Types a site or plugin declares `internal` never
 * arrive.
 *
 * Kept as one cached answer per kind, each under its kind's own key, so a
 * change to collections refreshes the collections and a change to Singles the
 * Singles, as every other read of them is refreshed. Both come from the same
 * read.
 *
 * @module hooks/queries/useContentMenu
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { fetchContentMenu } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import { collectionKeys } from "./useCollections";
import { singleKeys } from "./useSingles";

/** How long the reader's content types are kept before they are asked again. */
const CONTENT_MENU_STALE_MS = 5 * 60 * 1000;

/** The cache keys of the content menu's two halves. */
export const contentMenuKeys = {
  collections: () => [...collectionKeys.all(), "content-menu"] as const,
  singles: () => [...singleKeys.all(), "content-menu"] as const,
};

/** The collections the reader's Content menu lists, before any filter of the admin's own. */
export function useContentMenuCollections(): UseQueryResult<
  ApiCollection[],
  Error
> {
  return useQuery<ApiCollection[], Error>({
    queryKey: contentMenuKeys.collections(),
    queryFn: async ({ signal }) => (await fetchContentMenu(signal)).collections,
    staleTime: CONTENT_MENU_STALE_MS,
  });
}

/** The Singles the reader's Content menu lists, before any filter of the admin's own. */
export function useContentMenuSingles({
  enabled = true,
}: { enabled?: boolean } = {}): UseQueryResult<ApiSingle[], Error> {
  return useQuery<ApiSingle[], Error>({
    queryKey: contentMenuKeys.singles(),
    queryFn: async ({ signal }) => (await fetchContentMenu(signal)).singles,
    staleTime: CONTENT_MENU_STALE_MS,
    enabled,
  });
}
