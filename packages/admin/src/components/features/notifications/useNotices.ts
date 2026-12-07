"use client";

/**
 * The signed-in person's Inbox: the unread counts its button and tabs draw,
 * each tab's newest page while it is open, and marking items read or unread,
 * which refreshes them all. Read state is the server's alone: nothing
 * here is kept in the browser beyond React Query's own cache.
 *
 * @module components/features/notifications/useNotices
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

// From its own module: the kit's index also brings the form parts, which the
// admin's shell, where the Inbox lives, must not carry.
import { toast } from "@admin/components/ui/toaster";

import {
  noticesApi,
  type InboxCounts,
  type InboxPageQuery,
  type InboxPageResponse,
  type InboxTab,
  type InboxView,
  type MarkNoticesRead,
  type NoticeListResponse,
  type ReceivableKind,
} from "./notices-api";

/** Every Inbox read, so a mark refreshes them all at once. */
export const NOTICES_KEY = ["notices"] as const;

/** How often the count is asked again while the admin is visible. */
const INBOX_REFRESH_MS = 60_000;

/**
 * A tab's newest items, asked for only while the Inbox is open on it, and
 * asked again on the counts' own schedule (focus regained, every minute), so a
 * row read or made unread in another browser changes with the counts.
 */
export function useNoticeList(
  tab: InboxTab,
  enabled: boolean
): UseQueryResult<NoticeListResponse, Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "list", tab],
    queryFn: () => noticesApi.list(tab),
    enabled,
    staleTime: 10_000,
    refetchInterval: INBOX_REFRESH_MS,
    refetchOnWindowFocus: "always",
    retry: 1,
  });
}

/**
 * The Inbox's counts (`InboxCounts`): one request that the Inbox button and
 * both tab counts read, so they always agree. It is asked again when
 * the admin's browser tab regains focus and every minute while it is visible,
 * so a read in another browser or a new item shows without a reload.
 *
 * `freshOnMount` asks again as the caller mounts, for the popover: the tab it
 * opens on is chosen from these counts, so a count kept from before it opened
 * must not choose it.
 */
export function useUnreadNoticeCounts({
  freshOnMount = false,
}: { freshOnMount?: boolean } = {}): UseQueryResult<InboxCounts, Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "unread"],
    queryFn: () => noticesApi.unreadCounts(),
    staleTime: 10_000,
    refetchInterval: INBOX_REFRESH_MS,
    // The admin turns refetching on focus off by default; the count is the
    // one answer that must be current whenever the person comes back.
    refetchOnWindowFocus: "always",
    ...(freshOnMount ? { refetchOnMount: "always" as const } : {}),
    retry: 1,
  });
}

/**
 * The number a tab draws beside its name: For you its unread items, Alerts
 * its alerts still open, read or not, since an alert stays until it is fixed.
 */
export function tabCount(
  counts: InboxCounts | undefined,
  tab: InboxTab
): number {
  if (counts === undefined) return 0;
  return tab === "alerts" ? counts.alerts : counts.forYou;
}

/**
 * A tab's unread items: what "Mark all read" there would mark, and, for
 * Alerts, whether the Inbox opens on it. Alerts' is the unread rest of the
 * total.
 */
export function tabUnread(
  counts: InboxCounts | undefined,
  tab: InboxTab
): number {
  if (counts === undefined) return 0;
  return tab === "alerts" ? counts.total - counts.forYou : counts.forYou;
}

/**
 * One page of a view on the Inbox page, asked again on the counts' schedule
 * so a mark made in another browser shows here too. While another page of
 * the same view and filters loads, the page shown stays, so paging never
 * empties the list in between; another view or filter never shows the rows
 * of the one before it.
 */
export function useInboxPage(
  query: InboxPageQuery
): UseQueryResult<InboxPageResponse, Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "page", query],
    queryFn: () => noticesApi.page(query),
    placeholderData: (previous, previousQuery) =>
      previousQuery !== undefined &&
      sameQuestion(previousQuery.queryKey[2], query)
        ? previous
        : undefined,
    staleTime: 10_000,
    refetchInterval: INBOX_REFRESH_MS,
    refetchOnWindowFocus: "always",
    retry: 1,
  });
}

/** Whether a page asked before is of the same view and filters as `query`. */
function sameQuestion(asked: unknown, query: InboxPageQuery): boolean {
  if (typeof asked !== "object" || asked === null) return false;
  const before = asked as Partial<InboxPageQuery>;
  return (
    before.view === query.view &&
    before.kind === query.kind &&
    before.unread === query.unread &&
    before.limit === query.limit
  );
}

/** The items a collapsed row stands for, asked for only once it is opened. */
export function useInboxGroupMembers(
  query: { view: InboxView; kind: string; group: string; unread?: boolean },
  enabled: boolean
): UseQueryResult<InboxPageResponse, Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "group", query],
    queryFn: () => noticesApi.groupMembers(query),
    enabled,
    staleTime: 10_000,
    // On the page's own schedule, so the items listed change with its row.
    refetchInterval: INBOX_REFRESH_MS,
    refetchOnWindowFocus: "always",
    retry: 1,
  });
}

/**
 * The kinds the person may receive, for the kind filter. They change only
 * with the person's roles, so they are not asked for again on a schedule.
 */
export function useReceivableKinds(): UseQueryResult<ReceivableKind[], Error> {
  return useQuery({
    queryKey: [...NOTICES_KEY, "kinds"],
    queryFn: () => noticesApi.kinds(),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

/**
 * What a mark that failed says, so it never fails unseen. It may still have
 * been saved, when only the server's answer was lost, so it claims neither.
 */
function markFailed(): void {
  toast.error("Your Inbox could not be updated", {
    description: "It may not have been saved. Try again in a moment.",
  });
}

/** Mark items read, then read the counts and lists again, however it ended. */
export function useMarkNoticesRead(): UseMutationResult<
  { marked: number },
  Error,
  MarkNoticesRead
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MarkNoticesRead) => noticesApi.markRead(body),
    onError: markFailed,
    // Read again however it ended: a mark whose answer was lost may still
    // have been saved, and the Inbox shows what the server holds.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}

/** Make items unread again, then read the counts and lists again, however it ended. */
export function useMarkNoticesUnread(): UseMutationResult<
  { marked: number },
  Error,
  { ids: string[] }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[] }) => noticesApi.markUnread(body),
    onError: markFailed,
    // Read again however it ended, as marking read does.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}

/**
 * Mark items Done, then read every Inbox view again, however it ended. An
 * alert still open is refused by the server; the page offers Done only on
 * what may be Done, so a refusal is a race, said as any failed mark is.
 */
export function useMarkNoticesDone(): UseMutationResult<
  { marked: number },
  Error,
  { ids: string[] }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[] }) => noticesApi.markDone(body),
    onError: markFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}

/** "Move back to Inbox", then read every Inbox view again, however it ended. */
export function useMarkNoticesUndone(): UseMutationResult<
  { marked: number },
  Error,
  { ids: string[] }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { ids: string[] }) => noticesApi.markUndone(body),
    onError: markFailed,
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: [...NOTICES_KEY] }),
  });
}
