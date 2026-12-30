/**
 * The entries and Singles the signed-in person opened last in their editor,
 * kept on the server so they follow the person to any device, and the record
 * of an open.
 *
 * The server decides what the person is shown: an item they may no longer
 * read, or one that was deleted, is left out, title and all. This hook only
 * reads that answer, and records an open when an editor shows its document.
 */
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { protectedApi } from "@admin/lib/api/protectedApi";
import { takeStartupResponse } from "@admin/lib/api/startup-request";
import {
  deviceMemorySession,
  onDeviceMemoryChange,
} from "@admin/lib/device-memory/device-memory";
import {
  type OpenedOutcome,
  useReportOpened,
} from "@admin/lib/navigation/opened-document";
import type { DocumentAddressOf } from "@admin/lib/navigation/useDocumentAddress";

/** Every read of the person's recent items starts with this key. */
const RECENT_ITEMS_KEY = ["me", "recent"] as const;

/**
 * The one read of the person's recent items, as the startup request names it:
 * the server's newest five, which ⌘K lists and the panel lists the first of.
 * One path, so the startup request's answer is taken by whichever asks first.
 */
export const RECENT_PATH = "/me/recent";

/** What an open names: an entry of a collection, or a Single. */
export type RecentTarget =
  | { targetType: "entry"; targetSlug: string; entryId: string }
  | { targetType: "single"; targetSlug: string };

/** One item as the person is shown it. */
export interface RecentItem {
  targetType: "entry" | "single";
  targetSlug: string;
  /** The opened entry's id; "" for a Single. */
  entryId: string;
  /** From its title field, or a Single's label: never an id. */
  title: string;
  /** Its collection's or Single's icon, where it names one. */
  icon?: string;
  openedAt: string;
}

/** What an item names, as a record of it sends it. */
export function recentTargetOf(item: RecentItem): RecentTarget {
  return item.targetType === "single"
    ? { targetType: "single", targetSlug: item.targetSlug }
    : {
        targetType: "entry",
        targetSlug: item.targetSlug,
        entryId: item.entryId,
      };
}

/** Where an item opens: where every other link to its document opens. */
export function recentItemHref(
  item: RecentItem,
  addressOf: DocumentAddressOf
): string {
  return item.targetType === "single"
    ? addressOf({ kind: "single", slug: item.targetSlug })
    : addressOf({
        kind: "collection",
        slug: item.targetSlug,
        id: item.entryId,
      });
}

/**
 * Read the person's recent items again: after an open is recorded, after an
 * entry is deleted (the server leaves deleted items out, so the read drops
 * it), and as the admin moves to another page. The one way every path asks
 * for them again.
 */
export function refreshRecentItems(queryClient: QueryClient): void {
  // The page-load answer no longer holds: taken and dropped here, so a read
  // that comes after (⌘K opened for the first time, say) asks the server
  // rather than answering with the list from before.
  void takeStartupResponse(RECENT_PATH);
  void queryClient.invalidateQueries({ queryKey: RECENT_ITEMS_KEY });
}

/**
 * Record that the person opened `target`, then read their recent items
 * again. A failed record is not the person's concern: whatever opened the
 * item goes on, and it is recorded on its next open.
 */
function recordOpen(queryClient: QueryClient, target: RecentTarget): void {
  // Dropped before the record as well, so no read made while it is on its
  // way is answered from the page load.
  void takeStartupResponse(RECENT_PATH);
  void protectedApi.post(RECENT_PATH, target).then(
    () => refreshRecentItems(queryClient),
    () => {
      // Recorded on the next open instead; nothing to tell the person.
    }
  );
}

/** Which of the person's sessions this page is in, followed as it moves. */
function useSession(): number {
  return useSyncExternalStore(
    onDeviceMemoryChange,
    deviceMemorySession,
    deviceMemorySession
  );
}

/**
 * The person's newest items they may read now, newest first (the server's
 * five). Keyed by the session as well, so a person confirmed in the page
 * after another (a sign-out, or a switch with none between) is never drawn
 * the last one's.
 */
export function useRecentItems({
  enabled = true,
  readOnMount = false,
}: {
  enabled?: boolean;
  /**
   * Ask the server again each time the caller is drawn, whatever the cache
   * holds: ⌘K is drawn as it opens, so it lists what is true then.
   */
  readOnMount?: boolean;
} = {}) {
  const session = useSession();
  return useQuery({
    queryKey: [...RECENT_ITEMS_KEY, session],
    ...(readOnMount ? { refetchOnMount: "always" as const } : {}),
    queryFn: async (): Promise<RecentItem[]> => {
      const answer = await protectedApi.get<{ items: RecentItem[] }>(
        RECENT_PATH
      );
      return answer.items;
    },
    enabled,
    // Not asked again on a failure: the Content panel waits for this read,
    // and a read that failed hides Recent rather than holding the panel.
    retry: false,
  });
}

/** One key per item, so an editor records each item it shows once. */
export function recentTargetKey(target: RecentTarget): string {
  return JSON.stringify([
    target.targetType,
    target.targetSlug,
    target.targetType === "entry" ? target.entryId : "",
  ]);
}

/**
 * Say what became of the document the editor's address names, and, once it is
 * on screen, record that the person opened it: once per item while the editor
 * stays on it, then their recent items are read again. `outcome` is
 * `undefined` until the document's read answers, and a page that fails to
 * load it records nothing.
 */
export function useRecordOpen(
  target: RecentTarget | null,
  outcome: OpenedOutcome | undefined
): void {
  const queryClient = useQueryClient();
  const key = target === null ? null : recentTargetKey(target);
  useReportOpened(key, outcome);
  const onScreen = typeof outcome === "object";
  useEffect(() => {
    if (key === null || !onScreen) return;
    const [targetType, targetSlug, entryId] = JSON.parse(key) as [
      RecentTarget["targetType"],
      string,
      string,
    ];
    recordOpen(
      queryClient,
      targetType === "entry"
        ? { targetType, targetSlug, entryId }
        : { targetType, targetSlug }
    );
  }, [key, onScreen, queryClient]);
}

/**
 * Record an item the person picked to open from somewhere other than its
 * editor (⌘K): what it opens in, an editor or a collection's own view, may
 * record nothing itself. Recording an open twice keeps one record.
 */
export function useRecordPick(): (target: RecentTarget) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (target: RecentTarget) => recordOpen(queryClient, target),
    [queryClient]
  );
}
