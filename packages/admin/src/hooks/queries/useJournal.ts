/**
 * The schema journal as the Schema changes page reads it: the recent schema
 * changes, newest first, a page at a time, each next page the changes
 * started before the last one shown ("Load more").
 *
 * @module hooks/queries/useJournal
 */

import {
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";

import {
  journalApi,
  type JournalListResponse,
} from "@admin/services/journalApi";

export const JOURNAL_QUERY_KEY = ["schema", "journal"] as const;

/** How many changes a page shows. */
export const JOURNAL_PAGE_SIZE = 20;

/**
 * Where the page after `last` starts: before its oldest change, while the
 * read says there are more.
 */
export function nextJournalCursor(
  last: JournalListResponse
): string | undefined {
  if (!last.hasMore) return undefined;
  return last.rows[last.rows.length - 1]?.startedAt;
}

export function useJournal(): UseInfiniteQueryResult<
  InfiniteData<JournalListResponse, string | null>,
  Error
> {
  return useInfiniteQuery<
    JournalListResponse,
    Error,
    InfiniteData<JournalListResponse, string | null>,
    readonly unknown[],
    string | null
  >({
    queryKey: [...JOURNAL_QUERY_KEY, "pages", JOURNAL_PAGE_SIZE],
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      journalApi.list({
        limit: JOURNAL_PAGE_SIZE,
        ...(pageParam ? { before: pageParam } : {}),
      }),
    getNextPageParam: last => nextJournalCursor(last),
    // Always stale, so each visit to the page reads again: a save made in the
    // Schema Builder since, on another of the admin's pages, is shown. The
    // admin's default keeps answers fresh for minutes, which would serve the
    // list from before the save.
    staleTime: 0,
    // The provider turns focus refetch off app-wide; on here, so a save made
    // in another tab shows when this one is looked at again.
    refetchOnWindowFocus: true,
  });
}
