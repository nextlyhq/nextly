/**
 * The Content panel: the Content menu's headings as the server arranges them
 * for the reader, in one list under one search (`ContentCollections`). Each
 * of the site's groups holds its collections and Singles together; the types
 * that name none sit under Collections and then Singles; a plugin placed in
 * the menu has a folded group of its own.
 *
 * Each heading shows how many items it lists for the search, and folds; the
 * folds are kept for the person on the server (`lib/content-folds`). A heading
 * holding nothing the reader may read is never answered, so it is never drawn.
 * The list, Single or View the person opens from the panel is kept for them
 * the same way, so another device can open the same one.
 */
import { type JSX, type MouseEvent, useCallback } from "react";

import { usePluginMatchCounts } from "@admin/components/features/dashboard/PluginMenuItems";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks/SectionErrorFallback";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import {
  lastListOfHref,
  useChangeMyPreferences,
  useDrawnPreferences,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { useWaitingScope } from "@admin/hooks/queries/useWaitingForMe";
import {
  useSidebarCollectionList,
  useSidebarSingleList,
} from "@admin/hooks/useSidebarContentLists";
import {
  searchSidebarCollections,
  searchSidebarSingles,
} from "@admin/lib/sidebar-landing";
import { cn } from "@admin/lib/utils";

import { ContentCollections } from "./ContentCollections";
import { useContentFolds } from "./lib/content-folds";
import { contentPanelView } from "./lib/content-rail";
import { PanelGhostRows } from "./RailColumn";
import { SidebarSearch } from "./SidebarSearch";

/**
 * What the panel says when its lists' read failed. The collections and Singles are one read: if
 * it failed, the panel says so and offers to ask again, rather than drawing headings over lists
 * that will never arrive. Asking either list again asks for both.
 */
function ContentReadFailure({
  lists,
}: {
  lists: ReadonlyArray<{ error: unknown; retry: () => void }>;
}): JSX.Element | null {
  const failed = lists.find(list => Boolean(list.error));
  if (failed === undefined) return null;
  return (
    <SectionErrorFallback
      title="Couldn't load your content"
      description="The list of collections and Singles didn't load."
      reset={failed.retry}
    />
  );
}

interface ContentPanelProps {
  search: string;
  onSearchChange: (value: string) => void;
  /** Whether the reader has collections to list. */
  hasCollections: boolean;
  /** Whether the reader has Singles to list. */
  hasSingles: boolean;
  isActive: (href?: string, exact?: boolean) => boolean;
}

/**
 * The panel's headings as the server arranges them, and whether it leads with
 * "Waiting for my review", known together. The review scope is read beside the
 * arrangement so the panel draws the link and the headings in one go: a link
 * arriving after the headings pushed every one of them down. The person's
 * folds are read beside them too, so a folded heading is drawn folded the
 * first time, never open and then closed. `arranging` holds while any of the
 * answers is on its way; a preferences read that failed draws the folds this
 * device last had.
 */
function usePanelArrangement() {
  const groups = useContentMenuGroups();
  const waitingScope = useWaitingScope();
  const preferences = useMyPreferences();
  return {
    groups,
    arranging:
      (groups.isPending && !groups.isError) ||
      waitingScope.isPending === true ||
      (preferences.isPending && !preferences.isError),
    leadsWithReviews: waitingScope.data?.reviews === true,
  };
}

/**
 * Keep the list, Single or View a link in the panel opens as the person's
 * last one. Caught once for the whole panel, as the click goes by: it never
 * stops or delays the link, and only a change is sent.
 */
function useKeepLastList(): (event: MouseEvent<HTMLElement>) => void {
  const change = useChangeMyPreferences();
  const drawn = useDrawnPreferences();
  return useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const href = target.closest("a[href]")?.getAttribute("href");
      if (!href) return;
      const lastList = lastListOfHref(href);
      if (lastList === null || drawn()?.contentLastList === lastList) return;
      change({ contentLastList: lastList });
    },
    [change, drawn]
  );
}

export function ContentPanel({
  search,
  onSearchChange,
  hasCollections,
  hasSingles,
  isActive,
}: ContentPanelProps): JSX.Element {
  const collections = useSidebarCollectionList();
  // Singles are listed beside collections, so their pages are walked
  // whenever the reader may read any.
  const singles = useSidebarSingleList({ enabled: hasSingles });
  const { groups, arranging, leadsWithReviews } = usePanelArrangement();
  const folds = useContentFolds();
  const keepLastList = useKeepLastList();

  // Counts come from the same search the lists draw with, so a heading's
  // count can never disagree with what it lists.
  const matchedCollections = searchSidebarCollections(
    collections.items,
    search
  );
  const matchedSingles = searchSidebarSingles(singles.items, search);
  const pluginMatches = usePluginMatchCounts(search);
  const pluginTotals = usePluginMatchCounts("");
  const matches = {
    collections: matchedCollections.length + pluginMatches.collections,
    singles: matchedSingles.length + pluginMatches.singles,
  };
  const { nothingMatches } = contentPanelView({
    search,
    available: { collections: hasCollections, singles: hasSingles },
    totals: {
      collections: collections.items.length + pluginTotals.collections,
      singles: singles.items.length + pluginTotals.singles,
    },
    matches,
    // Complete, not merely loaded: a search may say nothing matched only
    // once every page has arrived.
    complete: {
      collections: collections.isComplete,
      singles: singles.isComplete,
    },
  });

  return (
    <div className="space-y-4 px-4 py-6">
      <SidebarSearch
        placeholder="Search content"
        label="Search content"
        value={search}
        onChange={onSearchChange}
      />

      <ContentReadFailure lists={[collections, singles]} />

      <nav
        aria-label="Content"
        className="space-y-4"
        onClickCapture={keepLastList}
      >
        {arranging ? (
          // Neutral rows where the headings will be, while the arrangement
          // or the review scope is on its way.
          <PanelGhostRows />
        ) : (
          <>
            {leadsWithReviews ? (
              <WaitingForReviewLink isActive={isActive} />
            ) : null}
            <ContentCollections
              groups={groups.data ?? []}
              listed={{
                collections: collections.items,
                singles: singles.items,
                plugin: pluginTotals,
              }}
              matched={{
                collections: matchedCollections,
                singles: matchedSingles,
                plugin: pluginMatches,
              }}
              available={{ collections: hasCollections, singles: hasSingles }}
              // Complete, not merely loaded: counts are drawn only once every
              // page of a kind has arrived.
              complete={{
                collections: collections.isComplete,
                singles: singles.isComplete,
              }}
              search={search}
              isActive={isActive}
              folds={folds}
            />
          </>
        )}
      </nav>

      {/* Always in the document, so the line is announced as it appears. */}
      <p
        role="status"
        className={cn(
          "px-3 text-sm text-muted-foreground",
          !nothingMatches && "sr-only"
        )}
      >
        {nothingMatches ? `Nothing matches “${search}”.` : null}
      </p>
    </div>
  );
}

/**
 * The panel's lead link, "Waiting for my review", drawn where anything can
 * ever wait for the reader's review: any stage, of any collection or Single,
 * whose next step they may take. It opens what waits for them, in the lists
 * they already use. The panel decides whether to draw it, from the review
 * scope it reads beside the arrangement.
 */
function WaitingForReviewLink({
  isActive,
}: {
  isActive: (href?: string, exact?: boolean) => boolean;
}): JSX.Element {
  return (
    <Link
      href={ROUTES.CONTENT_WAITING}
      aria-current={isActive(ROUTES.CONTENT_WAITING, true) ? "page" : undefined}
      className="block rounded-md px-2 py-1.5 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent"
    >
      Waiting for my review
    </Link>
  );
}
