/**
 * Entries and Singles found by title for the signed-in reader
 * (`GET /api/admin-search?q=`): up to eight, best match first, only ones the
 * reader may open, as the server decides it.
 *
 * Asked only from two characters, and a moment after the reader stops typing.
 * Each text is its own cached answer, and only the answer to the text now
 * typed is shown, so a slow answer to earlier text, arriving after the later
 * one, never replaces it.
 *
 * @module hooks/queries/useAdminSearch
 */

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { useDebouncedValue } from "@admin/hooks/useDebouncedValue";
import { protectedApi } from "@admin/lib/api/protectedApi";

/** The fewest characters the server searches. */
export const ADMIN_SEARCH_MIN_LENGTH = 2;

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
export const adminSearchKey = (q: string) => ["admin-search", q] as const;

/**
 * The rows found for `text`, and whether the text now typed is still being
 * searched. None for text shorter than two characters, which is never sent.
 */
export function useAdminSearch(text: string): {
  rows: AdminSearchRow[];
  searching: boolean;
} {
  const q = useDebouncedValue(text.trim(), ADMIN_SEARCH_DEBOUNCE_MS);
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
    // While a new text is searched, the last text's rows stay rather than
    // blinking out; an answer is only ever drawn for its own key.
    placeholderData: keepPreviousData,
  });
  if (!enabled) return { rows: [], searching: false };
  return {
    rows: Array.isArray(query.data?.items) ? query.data.items : [],
    searching: query.isFetching,
  };
}
