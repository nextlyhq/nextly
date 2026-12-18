/**
 * The entries and Singles the signed-in person opened last in their editor,
 * kept on the server so they follow the person to any device, and the record
 * of an open.
 *
 * The server decides what the person is shown: an item they may no longer
 * read, or one that was deleted, is left out, title and all. This hook only
 * reads that answer, and records an open when an editor shows its document.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";

import { protectedApi } from "@admin/lib/api/protectedApi";
import {
  deviceMemorySession,
  onDeviceMemoryChange,
} from "@admin/lib/device-memory/device-memory";

/** Every read of the person's recent items starts with this key. */
export const RECENT_ITEMS_KEY = ["me", "recent"] as const;

const RECENT_PATH = "/me/recent";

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

/** Which of the person's sessions this page is in, followed as it moves. */
function useSession(): number {
  return useSyncExternalStore(
    onDeviceMemoryChange,
    deviceMemorySession,
    deviceMemorySession
  );
}

/**
 * The person's newest `limit` items they may read now, newest first. Keyed by
 * the session as well, so a person confirmed in the page after another (a
 * sign-out, or a switch with none between) is never drawn the last one's.
 */
export function useRecentItems(
  limit: number,
  { enabled = true }: { enabled?: boolean } = {}
) {
  const session = useSession();
  return useQuery({
    queryKey: [...RECENT_ITEMS_KEY, session, limit],
    queryFn: async (): Promise<RecentItem[]> => {
      const answer = await protectedApi.get<{ items: RecentItem[] }>(
        `${RECENT_PATH}?limit=${limit}`
      );
      return answer.items;
    },
    enabled,
  });
}

/** One key per item, so an editor records each item it shows once. */
function targetKey(target: RecentTarget | null): string | null {
  if (target === null) return null;
  return JSON.stringify([
    target.targetType,
    target.targetSlug,
    target.targetType === "entry" ? target.entryId : "",
  ]);
}

/**
 * Record that the person opened `target`, once per item while the editor
 * stays on it, and read their recent items again. `null` until the editor
 * shows its document, so a page that fails to load records nothing.
 *
 * A failed record is not the person's concern: the editor goes on, and the
 * item is recorded on its next open.
 */
export function useRecordOpen(target: RecentTarget | null): void {
  const queryClient = useQueryClient();
  const key = targetKey(target);
  useEffect(() => {
    if (key === null) return;
    const [targetType, targetSlug, entryId] = JSON.parse(key) as [
      RecentTarget["targetType"],
      string,
      string,
    ];
    const body: RecentTarget =
      targetType === "entry"
        ? { targetType, targetSlug, entryId }
        : { targetType, targetSlug };
    void protectedApi.post(RECENT_PATH, body).then(
      () => queryClient.invalidateQueries({ queryKey: RECENT_ITEMS_KEY }),
      () => {
        // Recorded on the next open instead; nothing to tell the person.
      }
    );
  }, [key, queryClient]);
}
