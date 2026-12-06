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
  type InboxTab,
  type MarkNoticesRead,
  type NoticeListResponse,
} from "./notices-api";

/** Every Inbox read, so a mark refreshes them all at once. */
const NOTICES_KEY = ["notices"] as const;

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
