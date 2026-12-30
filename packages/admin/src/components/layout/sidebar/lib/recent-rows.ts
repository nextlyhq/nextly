/**
 * The rows the Content panel's Recent draws: the person's newest items, and
 * first the document they are opening, whose place is kept from the first
 * draw so the menu below never moves as its title arrives.
 *
 * Its room is held before anything has answered, too (`useRecentRoom`): as
 * many rows as the person's list last held on this device, at least one where a
 * document is being opened, and that many until the person goes to another page.
 */
import { useEffect, useState } from "react";

import { ROUTES } from "@admin/constants/routes";
import {
  type RecentItem,
  type RecentTarget,
  recentTargetKey,
  recentTargetOf,
} from "@admin/hooks/queries/useRecentItems";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useRouter } from "@admin/hooks/useRouter";
import {
  recallLayout,
  rememberLayout,
} from "@admin/lib/device-memory/device-memory";
import {
  type OpenedOutcome,
  useOpenedOutcome,
} from "@admin/lib/navigation/opened-document";
import type { RouteResult } from "@admin/lib/routing";

/** How many of the person's items the panel lists: its list stays short. */
const RECENT_IN_PANEL = 3;

/** The name the list's row count is kept under on this device. */
const RECENT_ROWS_PART = "recent-rows";

/** The document the address opens, and what became of it once that is known. */
export interface OpenedRecent {
  target: RecentTarget;
  outcome: OpenedOutcome | undefined;
}

/**
 * One row: an item; `opening`, a neutral row until the document's own read
 * answers; or `gone`, the empty place of one that did not open.
 */
export type RecentRow =
  | { kind: "item"; key: string; item: RecentItem }
  | { kind: "opening" | "gone"; key: string };

function itemRow(item: RecentItem): RecentRow {
  return { kind: "item", key: recentTargetKey(recentTargetOf(item)), item };
}

/** The opened document's row. Its title is the server's, or its own read's. */
function openedRow(
  { target, outcome }: OpenedRecent,
  key: string,
  listed: RecentRow | undefined
): RecentRow {
  if (outcome === "not-opened") return { kind: "gone", key };
  if (listed) return listed;
  if (outcome === undefined) return { kind: "opening", key };
  return itemRow({
    entryId: "",
    ...target,
    title: outcome.title,
    openedAt: "",
  });
}

/** `items`, newest first, led by the document being opened. */
function listedRows(
  items: readonly RecentItem[],
  opened: OpenedRecent | null
): RecentRow[] {
  const rows = items.map(itemRow);
  if (opened === null) return rows;
  const key = recentTargetKey(opened.target);
  const listed = rows.find(row => row.key === key);
  return [
    openedRow(opened, key, listed),
    ...rows.filter(row => row !== listed),
  ];
}

/**
 * The rows drawn: the first few of `items`, newest first, led by the document
 * being opened, so where the list is full the oldest item gives up its row at
 * once. Where the block held `room` rows while it waited, that many and no
 * other number: an item too many waits for the next page, and a row too few is
 * an empty place.
 */
export function recentRows(
  items: readonly RecentItem[],
  opened: OpenedRecent | null,
  room = 0
): RecentRow[] {
  const rows = listedRows(items, opened).slice(0, room || RECENT_IN_PANEL);
  return [...rows, ...rowsOf("gone", room - rows.length)];
}

/** `count` rows that name nothing. */
function rowsOf(kind: "opening" | "gone", count: number): RecentRow[] {
  return Array.from({ length: Math.max(0, count) }, (_, place) => ({
    kind,
    key: `${kind}-${place}`,
  }));
}

/** The rows of a block that waits, with room for `room` of them. */
export function waitingRows(room: number): RecentRow[] {
  return rowsOf("opening", room);
}

/**
 * How many rows to hold for Recent before the person's items are known: as
 * many as their list last held on this device, and at least one while a document
 * is opened.
 */
export function recentRoom(opensDocument: boolean): number {
  const kept = recallLayout(RECENT_ROWS_PART) ?? 0;
  return Math.min(RECENT_IN_PANEL, Math.max(kept, opensDocument ? 1 : 0));
}

/**
 * The room Recent holds on the page at `pathname`: what it waited with, until
 * the person goes to another page; none where it never waited there. Coming
 * back to a page is another visit, which holds nothing of the one before.
 */
export function useRecentRoom(waiting: boolean): number {
  const { pathname, route } = useRouter();
  const [held, setHeld] = useState({ pathname, room: 0 });
  const kept = held.pathname === pathname ? held.room : 0;
  const room = waiting ? recentRoom(targetOnRoute(route) !== null) : kept;
  // Set while rendering, so no frame is drawn without the room.
  if (held.pathname !== pathname || held.room !== room) {
    setHeld({ pathname, room });
  }
  return room;
}

/**
 * Keep how many `rows` the person's list holds, once they are known, for the
 * next visit: all it would draw, whatever room this page had for them.
 */
export function useRememberedRecentRows(rows: readonly RecentRow[] | null) {
  const count = rows?.filter(row => row.kind !== "gone").length;
  useEffect(() => {
    if (count !== undefined) rememberLayout(RECENT_ROWS_PART, count);
  }, [count]);
}

/**
 * The document a route opens in its editor or one of its views, the pages
 * that record an open; null on every other page.
 */
export function targetOnRoute(
  route: Pick<RouteResult, "pattern" | "params"> | null | undefined
): RecentTarget | null {
  const { slug, id } = route?.params ?? {};
  if (typeof slug !== "string") return null;
  switch (route?.pattern) {
    case ROUTES.COLLECTION_ENTRY_EDIT:
    case ROUTES.COLLECTION_ENTRY_VIEW:
      return typeof id === "string"
        ? { targetType: "entry", targetSlug: slug, entryId: id }
        : null;
    case ROUTES.SINGLE_EDIT:
    case ROUTES.SINGLE_VIEW:
      return { targetType: "single", targetSlug: slug };
    default:
      return null;
  }
}

/**
 * The document the person is opening, known from the address before its page
 * has loaded. Where they may not read its collection or Single it did not
 * open, whatever the page says, so its row names nothing.
 */
export function useOpenedRecent(): OpenedRecent | null {
  const { route } = useRouter();
  const { canAccessCollection, content } = useCurrentUserPermissions();
  const target = targetOnRoute(route);
  const outcome = useOpenedOutcome(
    target === null ? null : recentTargetKey(target)
  );
  if (target === null) return null;
  if (canAccessCollection(target.targetSlug, "read")) {
    return { target, outcome };
  }
  // Not a refusal while the answer is on its way.
  return { target, outcome: content.isLoading ? undefined : "not-opened" };
}
