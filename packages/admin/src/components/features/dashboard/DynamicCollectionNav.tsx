"use client";
import type React from "react";

import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import {
  RemovedFromCodeDescription,
  RemovedFromCodeMark,
  removedFromCodeMarkId,
} from "@admin/components/features/entries/RemovedFromCodeNotice";
import { Bookmark } from "@admin/components/icons";
import {
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@admin/components/layout/sidebar";
import { PanelGhostRows } from "@admin/components/layout/sidebar/RailColumn";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { useSidebarCollectionList } from "@admin/hooks/useSidebarContentLists";
import { collectionSidebarGroup } from "@admin/lib/content-groups";
import { contentIcon } from "@admin/lib/content-icons";
import {
  collectionDisplayName,
  pinnedFirst,
  searchSidebarCollections,
} from "@admin/lib/sidebar-landing";
import { cn } from "@admin/lib/utils";
import type { ApiCollection } from "@admin/types/entities";

/**
 * Props for the DynamicCollectionNav component
 */
interface DynamicCollectionNavProps {
  /** Function to check if a route is active */
  isActive: (href?: string) => boolean;
  /** Search query to filter collections */
  search?: string;
  /**
   * The collections to list, by slug, in this order: the run of one Content
   * menu heading, as the server arranges the menu. Absent lists the
   * collections that name no group, in the sidebar's order, as the older
   * sidebar draws them beside its group lists.
   */
  slugs?: readonly string[];
  /**
   * Which collections removed from code to list: `kept` leaves them out (the
   * everyday lists), `only` lists them alone (the panel's Removed fold), and
   * absent lists every collection as it comes.
   */
  removed?: "kept" | "only";
}

/**
 * The panel's rows while the collections load: neutral shapes where the links
 * will be, still, so nothing in the panel spins or names a list not known yet.
 */
function CollectionSkeleton() {
  return <PanelGhostRows as="li" />;
}

/**
 * Dynamic Collection Navigation Component
 *
 * Lists the collections of one Content menu heading (or every one) that match
 * the search, each with its pin.
 */
export function DynamicCollectionNav({
  isActive,
  search = "",
  slugs,
  removed: removedFilter,
}: DynamicCollectionNavProps): React.JSX.Element | null {
  const { state } = useSidebar();
  const isCollapsed = state === "collapsed";
  // The listed collections, their pins and their search come from the hook and
  // helper the Content panel also reads, so its match count can't disagree.
  const {
    items: baseCollections,
    isLoading,
    error,
    isPinned,
    togglePin,
  } = useSidebarCollectionList();

  const matched = searchSidebarCollections(baseCollections, search);
  // A heading's run, in the order the server arranged it; a slug the reader's
  // list does not hold (not loaded yet, or not drawn by the admin) is skipped.
  const listed =
    slugs === undefined
      ? matched.filter(c => collectionSidebarGroup(c) === null)
      : pinnedFirst(
          slugs.flatMap(slug => matched.find(c => c.name === slug) ?? []),
          c => isPinned(c.name)
        );
  const collections =
    removedFilter === "only"
      ? // The Removed fold lists every removed collection, whatever heading
        // it is under: it is one list of what is left to retire.
        matched.filter(isRemovedFromCode)
      : listed.filter(c => removedFilter !== "kept" || !isRemovedFromCode(c));

  if (isLoading) {
    if (isCollapsed) return null;
    return <CollectionSkeleton />;
  }
  if (error || collections.length === 0) {
    return null;
  }

  const getCollectionUrl = (collection: ApiCollection) => {
    return buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: collection.name });
  };

  return (
    <>
      {collections.map(collection => {
        const url = getCollectionUrl(collection);
        const isActiveItem = isActive(url);
        const collectionPinned = isPinned(collection.name);
        const displayName = collectionDisplayName(collection);

        // The icon it names, else the list that marks a collection.
        const IconComponent = contentIcon("collection", collection.admin?.icon);
        // A collection removed from code stays listed, marked, with the step
        // that retires it as the link's description.
        const removed = isRemovedFromCode(collection)
          ? {
              entity: {
                kind: "collection" as const,
                label: displayName,
                slug: collection.name,
              },
              state: collection.removedFromCodeState,
            }
          : null;

        return (
          <SidebarMenuItem key={collection.id}>
            <SidebarMenuButton
              asChild
              tooltip={displayName}
              isActive={isActiveItem}
            >
              <Link
                href={url}
                aria-describedby={
                  removed ? removedFromCodeMarkId(removed.entity) : undefined
                }
              >
                <IconComponent
                  aria-hidden="true"
                  className={cn(
                    "h-4 w-4 shrink-0",
                    !isActiveItem && "text-muted-foreground"
                  )}
                />
                {!isCollapsed && (
                  <>
                    {/* Truncated itself: the button truncates only its last
                        span, which the mark would otherwise be. */}
                    <span className="min-w-0 truncate">{displayName}</span>
                    {removed ? <RemovedFromCodeMark {...removed} /> : null}
                  </>
                )}
              </Link>
            </SidebarMenuButton>
            {removed ? <RemovedFromCodeDescription {...removed} /> : null}
            {!isCollapsed && (
              <SidebarMenuAction
                showOnHover={!collectionPinned}
                onClick={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  // Named in a toast, as the row names it, should the pin
                  // not save.
                  togglePin(collection.name, displayName);
                  e.currentTarget.blur();
                }}
                // Named for the collection it pins ("Pin Posts").
                aria-label={
                  collectionPinned
                    ? `Unpin ${displayName}`
                    : `Pin ${displayName}`
                }
                aria-pressed={collectionPinned}
                title={
                  collectionPinned
                    ? `Unpin ${displayName}`
                    : `Pin ${displayName}`
                }
                // Always shown where nothing can hover (a touch screen), as
                // well as on hover and keyboard focus. A 24px target, the
                // smallest a pointer target may be (WCAG 2.5.8), centred in
                // the 32px row.
                className={cn(
                  "w-6 top-1 peer-data-[size=default]/menu-button:top-1",
                  "[@media(hover:none)]:opacity-100",
                  collectionPinned &&
                    "opacity-100 text-sidebar-accent-foreground"
                )}
              >
                <Bookmark
                  className={
                    collectionPinned
                      ? "h-4 w-4 fill-current cursor-pointer"
                      : "cursor-pointer"
                  }
                />
              </SidebarMenuAction>
            )}
          </SidebarMenuItem>
        );
      })}
    </>
  );
}
