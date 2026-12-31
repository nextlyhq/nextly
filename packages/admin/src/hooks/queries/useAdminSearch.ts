/**
 * Entries and Singles found by title for the signed-in reader
 * (`GET /api/admin-search?q=`): up to eight, best match first, only ones the
 * reader may open, as the server decides it.
 *
 * Asked only from two characters, and a moment after the reader stops typing.
 * Each text is its own cached answer, and rows are given only when they answer
 * the text typed right now: never while a newer text waits to be asked, and
 * never an earlier text's answer, however late it arrives. A row on screen is
 * always one found for what the reader sees typed, so Enter never opens an
 * entry found for something else.
 *
 * @module hooks/queries/useAdminSearch
 */

import { useQuery } from "@tanstack/react-query";

import { useDebouncedValue } from "@admin/hooks/useDebouncedValue";
import { protectedApi } from "@admin/lib/api/protectedApi";

/** The fewest characters the server searches. */
const ADMIN_SEARCH_MIN_LENGTH = 2;

/** How long typing pauses before the text is searched. */
const ADMIN_SEARCH_DEBOUNCE_MS = 300;

/** How long an answer for one text is kept before it is asked again. */
const ADMIN_SEARCH_STALE_MS = 30 * 1000;

/** One entry or Single found by its title. */
export interface AdminSearchRow {
  kind: "entry" | "single";
  /** The collection's or the Single's slug. */
  slug: string;
  /** The collection's plural label, or the Single's name. */
  label: string;
  id: string;
  title: string;
  /** Present only where the collection or Single keeps drafts. */
  status?: string;
}

/** The cache key of one text's answer. */
const adminSearchKey = (q: string) => ["admin-search", q] as const;

/**
 * The rows found for `text`, and whether the text now typed is still being
 * searched. None for text shorter than two characters, which is never sent.
 */
export function useAdminSearch(text: string): {
  rows: AdminSearchRow[];
  searching: boolean;
} {
  const typed = text.trim();
  const q = useDebouncedValue(typed, ADMIN_SEARCH_DEBOUNCE_MS);
  const enabled = q.length >= ADMIN_SEARCH_MIN_LENGTH;
  const query = useQuery({
    queryKey: adminSearchKey(q),
    queryFn: ({ signal }) =>
      protectedApi.get<{ items?: AdminSearchRow[] }>(
        `/admin-search?q=${encodeURIComponent(q)}`,
        { signal }
      ),
    enabled,
    staleTime: ADMIN_SEARCH_STALE_MS,
  });
  // Text too short to be searched: nothing is asked, nothing is pending.
  if (typed.length < ADMIN_SEARCH_MIN_LENGTH) {
    return { rows: [], searching: false };
  }
  // The text has changed since this answer's text was asked (the wait before
  // it is asked included): its rows would be found for something no longer
  // typed, and the text now typed is still to be searched.
  if (q !== typed) return { rows: [], searching: true };
  // A search that failed is no longer pending: it has no rows to give.
  return {
    rows: Array.isArray(query.data?.items) ? query.data.items : [],
    searching: query.isFetching,
  };
}
