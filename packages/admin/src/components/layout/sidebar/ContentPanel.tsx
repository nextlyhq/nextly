/**
 * The Content panel, top to bottom: one box, "Search or jump to…", that opens
 * the command palette and never filters the panel (`PaletteSearchBox`); the
 * person's Recent items (`RecentItems`), hidden when they have none and are
 * opening none; the Views' place, which today holds "Waiting for my review" where reviews can
 * wait for the reader; then the Content menu's headings as the server arranges
 * them for the reader (`ContentCollections`). Pinned (`PinnedItems`), the
 * collections and Singles the person pinned, in pin order, sits after Recent
 * and before the headings, and a pinned item is not drawn again in its group.
 * Each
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
import { useDashboardPins } from "@admin/hooks/queries/useDashboardPins";
import {
  useKeepLastListOf,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { useRecentItems } from "@admin/hooks/queries/useRecentItems";
import { useWaitingScope } from "@admin/hooks/queries/useWaitingForMe";
import {
  useSidebarCollectionList,
  useSidebarSingleList,
} from "@admin/hooks/useSidebarContentLists";

import { ContentCollections } from "./ContentCollections";
import { useContentFolds } from "./lib/content-folds";
import { useOpenedRecent } from "./lib/recent-rows";
import { PinnedItems, pinnedKey, usePinnedItems } from "./PinnedItems";
import { PanelGhostRows } from "./RailColumn";
import { RecentItems } from "./RecentItems";
import { PaletteSearchBox } from "./SidebarSearch";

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
 * first time, never open and then closed; and so are their pins, which lead
 * the headings and leave them a row shorter. `arranging` holds while any of
 * the answers is on its way; a preferences read that failed draws the folds
 * this device last had, and a pins read that failed draws no Pinned.
 */
function usePanelArrangement() {
  const groups = useContentMenuGroups();
  const waitingScope = useWaitingScope();
  const preferences = useMyPreferences();
  const pins = useDashboardPins();
  return {
    groups,
    arranging:
      (groups.isPending && !groups.isError) ||
      waitingScope.isPending === true ||
      (preferences.isPending && !preferences.isError) ||
      (pins.isPending && !pins.isError),
    leadsWithReviews: waitingScope.data?.reviews === true,
  };
}

/**
 * What the panel's Recent draws. The person's items are waited for with the
 * headings (`arriving`), its room held meanwhile, so the list does not move
 * down when they arrive; a read that failed lists none. The document being opened has its row from
 * the first draw, before it is recorded, for the same reason.
 */
function usePanelRecent() {
  const recent = useRecentItems();
  return {
    items: recent.data ?? [],
    opened: useOpenedRecent(),
    arriving: recent.isPending && !recent.isError,
  };
}

/**
 * Keep the list, Single or View a link in the panel opens as the person's
 * last one. Caught once for the whole panel, as the click goes by: it never
 * stops or delays the link, and only a change is sent.
 */
function useKeepLastList(): (event: MouseEvent<HTMLElement>) => void {
  const keepLastListOf = useKeepLastListOf();
  return useCallback(
    (event: MouseEvent<HTMLElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const href = target.closest("a[href]")?.getAttribute("href");
      if (href) keepLastListOf(href);
    },
    [keepLastListOf]
  );
}

export function ContentPanel({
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
  const { arriving, ...recent } = usePanelRecent();
  const waiting = arranging || arriving;

  // How many plugin menu items each heading lists, beside its types.
  const pluginTotals = usePluginMatchCounts("");
  // The person's pins the panel lists, oldest pin first, and their keys,
  // which their groups leave out.
  const pinnedItems = usePinnedItems({
    collections: collections.items,
    singles: singles.items,
  });
  const pinnedKeys = new Set(pinnedItems.map(pinnedKey));

  return (
    <div className="space-y-4 px-4 py-6">
      <PaletteSearchBox />

      <ContentReadFailure lists={[collections, singles]} />

      {/* Outside the Content nav: opening a recent item is not choosing the
          list Content opens next. */}
      <RecentItems {...recent} waiting={waiting} isActive={isActive} />

      <nav
        aria-label="Content"
        className="space-y-4"
        onClickCapture={keepLastList}
      >
        {waiting ? (
          // Neutral rows where the headings will be, while the arrangement,
          // the review scope, the pins or the recent items are on their way.
          <PanelGhostRows />
        ) : (
          <>
            <PinnedItems items={pinnedItems} isActive={isActive} />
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
              available={{ collections: hasCollections, singles: hasSingles }}
              // Complete, not merely loaded: counts are drawn only once every
              // page of a kind has arrived.
              complete={{
                collections: collections.isComplete,
                singles: singles.isComplete,
              }}
              isActive={isActive}
              folds={folds}
              pinned={pinnedKeys}
            />
          </>
        )}
      </nav>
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
