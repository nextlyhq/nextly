/**
 * The Content panel: collections under a Collections heading, then Singles
 * under a Singles heading, in one list under one search.
 *
 * Each heading shows how many items it lists for the search, and folds; the
 * folds are remembered for the person (`lib/content-folds`). A kind the
 * reader may not read has no heading at all, so a reader of Singles alone
 * sees Singles alone. Collections that name an `admin.sidebarGroup` are listed
 * under a sub-heading of that group (`ContentCollections`).
 */
import type { JSX } from "react";

import { DynamicSingleNav } from "@admin/components/features/dashboard/DynamicSingleNav";
import {
  PluginMenuItems,
  usePluginMatchCounts,
} from "@admin/components/features/dashboard/PluginMenuItems";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks/SectionErrorFallback";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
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
import { ContentFold } from "./ContentFold";
import { useContentFolds } from "./lib/content-folds";
import { contentPanelView } from "./lib/content-rail";
import { SidebarSearch } from "./SidebarSearch";

import { SidebarMenu } from "./index";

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
  const folds = useContentFolds();
  // The panel leads with "Waiting for my review" where anything can ever wait for the reader's
  // review: any stage, of any collection or Single, whose next step they may take.
  const waitingScope = useWaitingScope();
  const hasWorkflows = waitingScope.data?.reviews === true;

  // Counts come from the same search the lists draw with, so a heading's
  // count can never disagree with what it lists.
  const matchedCollections = searchSidebarCollections(
    collections.items,
    search
  );
  const pluginMatches = usePluginMatchCounts(search);
  const pluginTotals = usePluginMatchCounts("");
  const matches = {
    collections: matchedCollections.length + pluginMatches.collections,
    singles:
      searchSidebarSingles(singles.items, search).length +
      pluginMatches.singles,
  };
  const { shows, nothingMatches } = contentPanelView({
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

      <nav aria-label="Content" className="space-y-4">
        {/* What waits for the reader's review, in the lists they already use (R-11). */}
        {hasWorkflows ? (
          <Link
            href={ROUTES.CONTENT_WAITING}
            aria-current={
              isActive(ROUTES.CONTENT_WAITING, true) ? "page" : undefined
            }
            className="block rounded-md px-2 py-1.5 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent"
          >
            Waiting for my review
          </Link>
        ) : null}
        {shows.collections ? (
          <ContentFold
            foldKey="collections"
            label="Collections"
            // Drawn once every page has arrived, as the empty-search line
            // waits: a count of a list still arriving would change under the
            // reader.
            count={collections.isComplete ? matches.collections : null}
            level="heading"
            folds={folds}
          >
            <ContentCollections
              matched={matchedCollections}
              pluginMatches={pluginMatches.collections}
              loading={collections.isLoading}
              search={search}
              isActive={isActive}
              folds={folds}
            />
          </ContentFold>
        ) : null}
        {shows.singles ? (
          <ContentFold
            foldKey="singles"
            label="Singles"
            count={singles.isComplete ? matches.singles : null}
            level="heading"
            folds={folds}
          >
            <SidebarMenu>
              <DynamicSingleNav isActive={isActive} search={search} />
              {/* The plugin menu items placed in Singles, as the narrow
                  sidebar lists them under Singles. */}
              <PluginMenuItems
                isActive={isActive}
                section="singles"
                search={search}
              />
            </SidebarMenu>
          </ContentFold>
        ) : null}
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
