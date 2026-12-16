/**
 * The content types the Content menu lists for the signed-in reader, from the
 * one server read every listing place shares (`GET /api/admin-meta/content-menu`):
 * the Content panel, the Content page, the command palette and the
 * dashboard's Content card all draw and count from it, so none can list a
 * type another leaves out. Types a site or plugin declares `internal` never
 * arrive.
 *
 * Kept as one cached answer holding both halves, so a screen that reads its
 * collections and its Singles asks once, and both halves come from the same
 * answer. Its key sits under the collections' root, so every change that
 * refreshes the collections (and every schema change) refreshes it; a Single's
 * update asks it again by `contentMenuKey`.
 *
 * @module hooks/queries/useContentMenu
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import {
  fetchContentMenu,
  type ContentMenu,
  type ContentMenuGroup,
} from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import { collectionKeys } from "./useCollections";

/** How long the reader's content types are kept before they are asked again. */
const CONTENT_MENU_STALE_MS = 5 * 60 * 1000;

/** The cache key of the content menu's one answer. */
export const contentMenuKey = () =>
  [...collectionKeys.all(), "content-menu"] as const;

/** The collections the reader's Content menu lists, before any filter of the admin's own. */
export function useContentMenuCollections(): UseQueryResult<
  ApiCollection[],
  Error
> {
  return useQuery({
    queryKey: contentMenuKey(),
    queryFn: ({ signal }) => fetchContentMenu(signal),
    select: (menu: ContentMenu) => menu.collections,
    staleTime: CONTENT_MENU_STALE_MS,
  });
}

/** The Singles the reader's Content menu lists, before any filter of the admin's own. */
export function useContentMenuSingles({
  enabled = true,
}: { enabled?: boolean } = {}): UseQueryResult<ApiSingle[], Error> {
  return useQuery({
    queryKey: contentMenuKey(),
    queryFn: ({ signal }) => fetchContentMenu(signal),
    select: (menu: ContentMenu) => menu.singles,
    staleTime: CONTENT_MENU_STALE_MS,
    enabled,
  });
}

/**
 * The Content menu's headings, in order, as the server arranges them for the
 * reader: the panel draws these rather than grouping the types itself, so
 * every surface that draws the menu draws one arrangement.
 */
export function useContentMenuGroups({
  enabled = true,
}: {
  /** Whether to ask for them, for a reader that waits to be asked, as `useContentMenuSingles`. */
  enabled?: boolean;
} = {}): UseQueryResult<ContentMenuGroup[], Error> {
  return useQuery({
    queryKey: contentMenuKey(),
    queryFn: ({ signal }) => fetchContentMenu(signal),
    select: (menu: ContentMenu) => menu.groups,
    staleTime: CONTENT_MENU_STALE_MS,
    enabled,
  });
}
