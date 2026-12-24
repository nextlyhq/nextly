/**
 * The rows the Content panel's Recent draws: the person's newest items, and
 * first the document they are opening, whose place is kept from the first
 * draw so the menu below never moves as its title arrives.
 */
import {
  type RecentItem,
  type RecentTarget,
  recentTargetKey,
  recentTargetOf,
} from "@admin/hooks/queries/useRecentItems";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useRouter } from "@admin/hooks/useRouter";
import {
  type OpenedOutcome,
  useOpenedOutcome,
} from "@admin/lib/navigation/opened-document";
import type { RouteResult } from "@admin/lib/routing";
import { ROUTES } from "@admin/constants/routes";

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

/**
 * The first `most` rows of `items`, newest first, led by the document being
 * opened: where the list is full, the oldest item gives up its row at once.
 */
export function recentRows(
  items: readonly RecentItem[],
  opened: OpenedRecent | null,
  most: number
): RecentRow[] {
  const rows = items.map(itemRow);
  if (opened === null) return rows.slice(0, most);
  const key = recentTargetKey(opened.target);
  const listed = rows.find(row => row.key === key);
  return [
    openedRow(opened, key, listed),
    ...rows.filter(row => row !== listed),
  ].slice(0, most);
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
 * has loaded. Null where they may not read its collection or Single, so no
 * row says it is there.
 */
export function useOpenedRecent(): OpenedRecent | null {
  const { route } = useRouter();
  const { canAccessCollection } = useCurrentUserPermissions();
  const target = targetOnRoute(route);
  const readable =
    target !== null && canAccessCollection(target.targetSlug, "read")
      ? target
      : null;
  const outcome = useOpenedOutcome(
    readable === null ? null : recentTargetKey(readable)
  );
  return readable === null ? null : { target: readable, outcome };
}
