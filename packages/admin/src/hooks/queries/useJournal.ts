/**
 * The schema journal as the Schema changes page reads it: the recent schema
 * changes, newest first, a page at a time, each next page the changes after
 * the last one shown ("Load more"), by its time and its id together.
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

const JOURNAL_QUERY_KEY = ["schema", "journal"] as const;

/** How many changes a page shows. */
const JOURNAL_PAGE_SIZE = 20;

/**
 * Where the next page starts: after the last change shown. Its time alone
 * would skip the other changes written in the same millisecond (a `db:sync`
 * writes several at once), so its id goes with it.
 */
interface JournalCursor {
  before: string;
  beforeId: string;
}

/**
 * Where the page after `last` starts: after its oldest change, while the
 * read says there are more.
 */
function nextJournalCursor(
  last: JournalListResponse
): JournalCursor | undefined {
  if (!last.hasMore) return undefined;
  const oldest = last.rows[last.rows.length - 1];
  if (oldest === undefined) return undefined;
  return { before: oldest.startedAt, beforeId: oldest.id };
}

export function useJournal(): UseInfiniteQueryResult<
  InfiniteData<JournalListResponse, JournalCursor | null>,
  Error
> {
  return useInfiniteQuery<
    JournalListResponse,
    Error,
    InfiniteData<JournalListResponse, JournalCursor | null>,
    readonly unknown[],
    JournalCursor | null
  >({
    queryKey: [...JOURNAL_QUERY_KEY, "pages", JOURNAL_PAGE_SIZE],
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      journalApi.list({
        limit: JOURNAL_PAGE_SIZE,
        ...(pageParam ?? {}),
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
