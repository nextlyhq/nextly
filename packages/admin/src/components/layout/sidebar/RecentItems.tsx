/**
 * The Content panel's "Recent": the entries and Singles the person opened
 * last in their editor, newest first, each by its title and one click back to
 * it. Hidden when there are none. The server leaves out what the person may
 * no longer read and what was deleted, titles included.
 */
import { useQueryClient } from "@tanstack/react-query";
import { type JSX, useEffect, useId, useRef } from "react";

import { Clock } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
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

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./index";

/** How many of the person's items the panel lists: its list stays short. */
export const RECENT_IN_PANEL = 3;

export function RecentItems({
  items,
  isActive,
}: {
  /** The person's items, newest first, as the server answered them. */
  items: readonly RecentItem[];
  isActive: (href?: string, exact?: boolean) => boolean;
}): JSX.Element | null {
  const labelId = useId();
  const addressOf = useDocumentAddress();
  const recordPick = useRecordPick();
  useReadAgainOnNavigation();
  if (items.length === 0) return null;
  return (
    <nav aria-labelledby={labelId} className="space-y-1">
      {/* The panel's group heading, as its folds draw theirs; Recent does not
          fold, so it is a label rather than a button. */}
      <div
        id={labelId}
        className="flex h-10 items-center px-3 text-xs font-bold uppercase tracking-wider text-sidebar-foreground lg:h-8"
      >
        Recent
      </div>
      <SidebarMenu>
        {items.map(item => {
          const href = recentItemHref(item, addressOf);
          const current = isActive(href, true);
          return (
            <SidebarMenuItem
              key={`${item.targetType}:${item.targetSlug}:${item.entryId}`}
            >
              <SidebarMenuButton
                asChild
                tooltip={item.title}
                isActive={current}
              >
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
        })}
      </SidebarMenu>
    </nav>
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
