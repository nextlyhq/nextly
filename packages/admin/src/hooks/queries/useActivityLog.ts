/**
 * The Activity log's reads, as TanStack Query hooks.
 *
 * Query keys:
 * - `["activityLog"]`, the base key, which an export or anything else that
 *   changes what the log holds may invalidate
 * - `["activityLog", "list", address, timeZone]`, one filtered list
 * - `["activityLog", "filters"]`, the filters the reader may use
 * - `["activityLog", "row", row]`, one row read by its address
 *
 * The keys name no viewer: the query client is cleared when the person
 * signed in changes, so one person's rows are never shown to the next.
 *
 * @module hooks/queries/useActivityLog
 */

import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo } from "react";

import {
  readParamsOf,
  readsInZone,
  serializeActivityLogFilters,
  type ActivityLogFilters,
} from "@admin/components/features/activity-log/activity-log-address";
import type {
  ActivityLogFilterChoices,
  ActivityLogItem,
} from "@admin/components/features/activity-log/activity-log-types";
import {
  getActivityLogFilters,
  getActivityLogRow,
  listActivityLog,
} from "@admin/services/activityLogApi";

/** How many rows a page asks for: the read's own default. */
const ACTIVITY_LOG_PAGE_SIZE = 50;

/**
 * How many more pages a first page that came back empty, with more to read,
 * is read on by itself. The read stops a page at a bound on the rows it
 * reads, so a reader refused most rows can get an empty page with more
 * behind it; three reads in all cover the usual case without walking the
 * whole log.
 */
const ONWARD_READS = 2;

/** How long the filter choices are kept before they are read again. */
const FILTERS_STALE_MS = 5 * 60 * 1000;

const activityLogKeys = {
  all: () => ["activityLog"] as const,
  list: (address: string, timeZone: string | null) =>
    [...activityLogKeys.all(), "list", address, timeZone] as const,
  filters: () => [...activityLogKeys.all(), "filters"] as const,
  row: (row: string) => [...activityLogKeys.all(), "row", row] as const,
};

/**
 * Where a page after the first starts: the cursor the page before gave, and
 * the parameters the first page was read with. The read binds a cursor to
 * the filters it was made under, and a relative date measured again would
 * be another filter, so later pages ask exactly what the first one did.
 */
interface ActivityLogCursor {
  before: string;
  params: string;
}

/** One loaded page. */
interface LoadedPage {
  items: ActivityLogItem[];
  hasNext: boolean;
  nextBefore?: string;
  incomplete: boolean;
  /** The read's parameters, its paging apart. */
  params: string;
}

async function readOnce(
  params: string,
  before: string | undefined
): Promise<LoadedPage> {
  const asked = new URLSearchParams(params);
  asked.set("limit", String(ACTIVITY_LOG_PAGE_SIZE));
  if (before !== undefined) asked.set("before", before);
  const page = await listActivityLog(asked);
  return {
    items: page.items,
    hasNext: page.meta.hasNext,
    ...(page.meta.nextBefore ? { nextBefore: page.meta.nextBefore } : {}),
    incomplete: page.meta.incomplete === true,
    params,
  };
}

/**
 * The first page, read on by itself past pages that came back empty with
 * more behind them, at most `ONWARD_READS` more times. What it found is one
 * page: its rows, and the cursor of the last read.
 */
async function readFirstPage(params: string): Promise<LoadedPage> {
  let page = await readOnce(params, undefined);
  let incomplete = page.incomplete;
  for (let read = 0; read < ONWARD_READS; read += 1) {
    if (page.items.length > 0 || !page.hasNext || !page.nextBefore) break;
    page = await readOnce(params, page.nextBefore);
    incomplete ||= page.incomplete;
  }
  return { ...page, incomplete };
}

/** The list, and the paging the screen drives. */
export interface ActivityLogResult {
  items: ActivityLogItem[];
  /** Whether more rows may follow. */
  hasNext: boolean;
  /** Whether any loaded page left rows out because a check couldn't be answered. */
  incomplete: boolean;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  /** The first page failed: nothing loaded. */
  loadFailed: boolean;
  /** The last Load more failed; what loaded before stays. */
  loadMoreFailed: boolean;
  /** Reading the loaded pages again failed; what loaded before stays. */
  refreshFailed: boolean;
  isLoadingMore: boolean;
  /**
   * Reads the next page, answering how many rows it added, whether more
   * follow, and whether the read failed, which is never "no more rows".
   */
  loadMore: () => Promise<{ added: number; more: boolean; failed: boolean }>;
  refetch: () => void;
}

/**
 * The log under `filters`, newest first, a page at a time, the date filter
 * read in `timeZone`, and not read at all while a date filter waits for a
 * zone (`null`). Read again each time the page opens, and when the tab
 * regains focus only while one page is loaded: a refresh reads every loaded
 * page again. No polling: the log is read by people looking back.
 */
export function useActivityLog(
  filters: ActivityLogFilters,
  timeZone: string | null
): ActivityLogResult {
  const address = serializeActivityLogFilters(filters);
  // A date filter is read as instants in the site's zone, so it waits for the
  // zone; without one the zone plays no part in the read, or in its key.
  const inZone = readsInZone(filters);
  const zone = inZone ? timeZone : null;
  const read = useInfiniteQuery<
    LoadedPage,
    Error,
    InfiniteData<LoadedPage, ActivityLogCursor | null>,
    readonly unknown[],
    ActivityLogCursor | null
  >({
    queryKey: activityLogKeys.list(address, zone),
    enabled: zone !== null || !inZone,
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      pageParam
        ? readOnce(pageParam.params, pageParam.before)
        : readFirstPage(
            // Without a date filter the zone isn't read, so any zone serves.
            readParamsOf(filters, zone ?? "UTC", new Date()).toString()
          ),
    getNextPageParam: last =>
      last.hasNext && last.nextBefore
        ? { before: last.nextBefore, params: last.params }
        : undefined,
    refetchOnWindowFocus: query => (query.state.data?.pages.length ?? 0) <= 1,
    // Read again whenever the page opens, as the dashboard's activity reads
    // are: a reader who edits an entry and comes back sees the row it wrote,
    // rather than the admin's five-minute cache. What loaded shows meanwhile.
    staleTime: 0,
    refetchOnMount: "always",
  });

  const pages = read.data?.pages;
  const items = useMemo(
    () => (pages ?? []).flatMap(page => page.items),
    [pages]
  );
  return {
    items,
    hasNext: read.hasNextPage,
    incomplete: (pages ?? []).some(page => page.incomplete),
    isLoading: read.isLoading,
    isError: read.isError,
    error: read.error,
    loadFailed: read.isLoadingError,
    loadMoreFailed: read.isFetchNextPageError,
    refreshFailed: read.isRefetchError,
    isLoadingMore: read.isFetchingNextPage,
    loadMore: async () => {
      const before = items.length;
      const next = await read.fetchNextPage();
      const after = (next.data?.pages ?? []).reduce(
        (count, page) => count + page.items.length,
        0
      );
      return {
        added: Math.max(0, after - before),
        more: next.hasNextPage,
        failed: next.isFetchNextPageError,
      };
    },
    refetch: () => {
      void read.refetch();
    },
  };
}

/** The filters the reader may use, with their choices and the retention windows. */
export function useActivityLogFilters(): UseQueryResult<
  ActivityLogFilterChoices,
  Error
> {
  return useQuery<ActivityLogFilterChoices, Error>({
    queryKey: activityLogKeys.filters(),
    queryFn: getActivityLogFilters,
    staleTime: FILTERS_STALE_MS,
  });
}

/**
 * One row by its address, read only while `enabled`: for a details panel an
 * address opens on a row the loaded pages don't hold.
 */
export function useActivityLogRow(
  row: string | null,
  enabled: boolean
): UseQueryResult<ActivityLogItem, Error> {
  return useQuery<ActivityLogItem, Error>({
    queryKey: activityLogKeys.row(row ?? ""),
    queryFn: () => getActivityLogRow(row ?? ""),
    enabled: enabled && row !== null,
  });
}
