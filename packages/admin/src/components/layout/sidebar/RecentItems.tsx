/**
 * The Content panel's "Recent": the entries and Singles the person opened
 * last in their editor, newest first, each by its title and one click back to
 * it. The one being opened leads from the first draw (`recentRows`). Hidden
 * when there are none. The server leaves out what the person may no longer
 * read and what was deleted, titles included.
 */
import { useQueryClient } from "@tanstack/react-query";
import { type JSX, useEffect, useId, useRef } from "react";

import { Clock } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useKeepLastListOf } from "@admin/hooks/queries/useMyPreferences";
import {
  type RecentItem,
  recentItemHref,
  recentTargetOf,
  refreshRecentItems,
  useRecordPick,
} from "@admin/hooks/queries/useRecentItems";
import { useRouter } from "@admin/hooks/useRouter";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { cn } from "@admin/lib/utils";

import {
  type OpenedRecent,
  type RecentRow,
  recentRows,
  useRecentRoom,
  useRememberedRecentRows,
  waitingRows,
} from "./lib/recent-rows";
import { PanelGhostRow } from "./RailColumn";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./index";

export function RecentItems({
  items,
  opened = null,
  waiting = false,
  isActive,
}: {
  /** The person's items, newest first, as the server answered them. */
  items: readonly RecentItem[];
  /** The document the page is opening, which leads the list. */
  opened?: OpenedRecent | null;
  /** Whether the panel's answers are on their way: only its room is drawn. */
  waiting?: boolean;
  isActive: (href?: string, exact?: boolean) => boolean;
}): JSX.Element | null {
  useReadAgainOnNavigation();
  const keepLastListOf = useKeepLastListOf();
  const room = useRecentRoom(waiting);
  const drawn = waiting ? null : recentRows(items, opened, room);
  // What the list holds, not what this page had room for: a page that waited
  // with one row would otherwise leave room for one on every page after it.
  useRememberedRecentRows(waiting ? null : recentRows(items, opened));
  return (
    <RecentRows
      rows={drawn ?? waitingRows(room)}
      isActive={isActive}
      // Show all opens a View, which Content reopens next as it does a View
      // chosen in the panel's Views; the recent documents are not kept.
      onShowAll={() => keepLastListOf(ROUTES.CONTENT_RECENT)}
    />
  );
}

/** The block's heading over its rows; nothing where it has none. */
export function RecentRows({
  rows,
  isActive,
  onShowAll,
}: {
  rows: readonly RecentRow[];
  isActive: (href?: string, exact?: boolean) => boolean;
  /** Told when Show all is followed; never stops or delays the link. */
  onShowAll?: () => void;
}): JSX.Element | null {
  const labelId = useId();
  if (rows.length === 0) return null;
  return (
    <nav
      aria-labelledby={labelId}
      // With no row left to show, its place is kept until the next page, so
      // the menu below stays where it is; it is not seen or announced.
      className={cn(
        "space-y-1",
        rows.every(row => row.kind === "gone") && "invisible"
      )}
    >
      {/* The panel's group heading, as its folds draw theirs; Recent does not
          fold, so it is a label rather than a button. */}
      <div
        id={labelId}
        className="flex h-10 items-center px-3 text-xs font-bold uppercase tracking-wider text-sidebar-foreground lg:h-8"
      >
        Recent
      </div>
      <SidebarMenu>
        {rows.map(row => {
          switch (row.kind) {
            case "item":
              return (
                <RecentLink key={row.key} item={row.item} isActive={isActive} />
              );
            case "opening":
              return <PanelGhostRow key={row.key} as="li" />;
            case "gone":
              return <li key={row.key} aria-hidden="true" className="h-8" />;
          }
        })}
      </SidebarMenu>
      {/* The panel lists the last few only; the rest of what was edited
          lately, by anyone, is in the Recently edited View. */}
      <Link
        href={ROUTES.CONTENT_RECENT}
        // Named for where it leads; the name keeps the words it draws.
        aria-label="Show all recently edited"
        onClick={onShowAll}
        className="block rounded-md px-3 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        Show all
      </Link>
    </nav>
  );
}

/** One item: its title on one line, cut short where it is long. */
function RecentLink({
  item,
  isActive,
}: {
  item: RecentItem;
  isActive: (href?: string, exact?: boolean) => boolean;
}): JSX.Element {
  const addressOf = useDocumentAddress();
  const recordPick = useRecordPick();
  const href = recentItemHref(item, addressOf);
  const current = isActive(href, true);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip={item.title} isActive={current}>
        <Link
          href={href}
          aria-current={current ? "page" : undefined}
          // Recorded here as well as by the editor: what it opens in
          // (a plugin's document view, say) may record nothing.
          onClick={() => recordPick(recentTargetOf(item))}
        >
          <Clock
            aria-hidden="true"
            className={cn(
              "h-4 w-4 shrink-0",
              !current && "text-muted-foreground"
            )}
          />
          <span className="min-w-0 truncate">{item.title}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * Read the person's recent items again as the admin moves to another page:
 * a delete made from the editor goes back to its list, and a title edited
 * elsewhere shows on the next page. Not on the first draw, which the startup
 * request has just answered.
 */
function useReadAgainOnNavigation(): void {
  const queryClient = useQueryClient();
  const { pathname } = useRouter();
  const shownAt = useRef(pathname);
  useEffect(() => {
    if (shownAt.current === pathname) return;
    shownAt.current = pathname;
    refreshRecentItems(queryClient);
  }, [pathname, queryClient]);
}
