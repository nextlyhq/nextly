/**
 * Shared filter + sort helpers that decide which collections and Singles the
 * Content panel lists, and in what order. Reused by:
 *
 * - `DynamicCollectionNav` and `DynamicSingleNav` (the panel's lists)
 * - the Content overview, whose tables list the same ones in the same order
 *
 * Which types are listed is not decided here: it is the server's Content menu
 * answer, the types its headings list (`ContentMenuGroup`), so the panel and
 * the overview list exactly what the menu's arrangement does. Here they are
 * only narrowed to the reader's permissions and ordered.
 */

import { collectionSidebarGroup } from "@admin/lib/content-groups";
import {
  filterCollectionItems,
  filterSingleItems,
} from "@admin/lib/permissions/authorization";
import type { ContentMenuGroup } from "@admin/services/collectionApi";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";
import type { AdminCapabilities } from "@admin/types/permissions";

/**
 * What the sidebar's "Collections" section is drawn for. Exported so a view
 * that groups types as the sidebar does (the dashboard's New menu) asks for
 * the same three things and hands them here, rather than keeping its own copy
 * of which collections are listed and in what order.
 */
export interface CollectionsLandingDeps {
  /** From `useContentMenuGroups()`: the headings, and so the types, Content lists. */
  groups: readonly ContentMenuGroup[];
  /** From `useCurrentUserPermissions().capabilities`. */
  capabilities: AdminCapabilities;
  /** From `useSidebarPins({ storageKey: PINNED_COLLECTIONS_STORAGE_KEY }).pinned`. */
  pinnedCollections: Set<string>;
}

interface SinglesLandingDeps {
  /** From `useContentMenuGroups()`, as for collections. */
  groups: readonly ContentMenuGroup[];
  /** From `useCurrentUserPermissions().capabilities`. */
  capabilities: AdminCapabilities;
  /** From `useSidebarPins({ storageKey: PINNED_SINGLES_STORAGE_KEY }).pinned`. */
  pinnedSingles: Set<string>;
}

/**
 * The slugs of `kind` the Content menu's headings list: the one answer to
 * "which collections (or Singles) does Content list". Hidden types, and a
 * plugin's collections its own place lists instead, are in no heading.
 */
function listedInContentMenu(
  groups: readonly ContentMenuGroup[],
  kind: "collection" | "single"
): ReadonlySet<string> {
  return new Set(
    groups.flatMap(group =>
      group.items.filter(item => item.kind === kind).map(item => item.slug)
    )
  );
}

/**
 * Build the comparator the sidebar uses to order items: pinned first,
 * then `admin.order` ascending (default 100), then display name asc.
 */
function makeSidebarComparator<T>(opts: {
  getKey: (item: T) => string;
  getOrder: (item: T) => number;
  getDisplayName: (item: T) => string;
  pinned: Set<string>;
}): (a: T, b: T) => number {
  const { getKey, getOrder, getDisplayName, pinned } = opts;
  return (a, b) => {
    const aPinned = pinned.has(getKey(a));
    const bPinned = pinned.has(getKey(b));
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    const orderA = getOrder(a);
    const orderB = getOrder(b);
    if (orderA !== orderB) return orderA - orderB;
    return getDisplayName(a).localeCompare(getDisplayName(b));
  };
}

/** The name the sidebar shows for a collection, and searches by. */
export function collectionDisplayName(c: ApiCollection): string {
  return c.labels?.plural || c.label || c.name;
}

/** The name the sidebar shows for a Single, and searches by. */
export function singleDisplayName(s: ApiSingle): string {
  const baseLabel = s.label || s.slug;
  if (!baseLabel) return baseLabel;
  return baseLabel.charAt(0).toUpperCase() + baseLabel.slice(1);
}

/**
 * The collections the sidebar lists for a search: those whose shown name
 * contains it, ignoring case. The list draws from this and the Content panel
 * counts matches with it, so a count never disagrees with the list.
 */
export function searchSidebarCollections(
  collections: ApiCollection[],
  search: string
): ApiCollection[] {
  if (!search) return collections;
  const needle = search.toLowerCase();
  return collections.filter(c =>
    collectionDisplayName(c).toLowerCase().includes(needle)
  );
}

/** The Singles the sidebar lists for a search, as for collections. */
export function searchSidebarSingles(
  singles: ApiSingle[],
  search: string
): ApiSingle[] {
  if (!search) return singles;
  const needle = search.toLowerCase();
  return singles.filter(s =>
    singleDisplayName(s).toLowerCase().includes(needle)
  );
}

/**
 * Apply the sidebar's "Collections" section filter + permission filter
 * + pinned/order/name sort to the supplied list. Returns the items in
 * the EXACT order the sidebar would render them: each `sidebarGroup` in
 * the order its first collection appears, then the collections naming no
 * group, each run sorted pinned/order/name.
 *
 * A group's place is read from the order and name alone, not the pins, so
 * pinning a collection moves it to the top of its own run without moving
 * its group past the others.
 */
export function getSidebarCollectionsForLanding(
  items: readonly ApiCollection[],
  deps: CollectionsLandingDeps
): ApiCollection[] {
  const listed = listedInContentMenu(deps.groups, "collection");
  const visible = items.filter(c => listed.has(c.name));
  const permitted = filterCollectionItems(visible, deps.capabilities);
  const comparatorWith = (pinned: Set<string>) =>
    makeSidebarComparator<ApiCollection>({
      getKey: c => c.name,
      getOrder: c => c.admin?.order ?? 100,
      getDisplayName: collectionDisplayName,
      pinned,
    });
  // Each group's place: 0, 1, 2, ... as groups first appear in the unpinned
  // order, and after every group for the collections naming none.
  const groupPlace = new Map<string, number>();
  for (const collection of [...permitted].sort(comparatorWith(new Set()))) {
    const group = collectionSidebarGroup(collection);
    if (group !== null && !groupPlace.has(group)) {
      groupPlace.set(group, groupPlace.size);
    }
  }
  const placeOf = (c: ApiCollection) => {
    const group = collectionSidebarGroup(c);
    return group === null ? groupPlace.size : (groupPlace.get(group) ?? 0);
  };
  const comparator = comparatorWith(deps.pinnedCollections);
  return [...permitted].sort(
    (a, b) => placeOf(a) - placeOf(b) || comparator(a, b)
  );
}

/**
 * Apply the sidebar's "Singles" section filter + permission filter +
 * pinned/order/name sort. Returns items in sidebar render order.
 */
export function getSidebarSinglesForLanding(
  items: ApiSingle[],
  deps: SinglesLandingDeps
): ApiSingle[] {
  const listed = listedInContentMenu(deps.groups, "single");
  const visible = items.filter(s => listed.has(s.slug));
  const permitted = filterSingleItems(visible, deps.capabilities);
  const comparator = makeSidebarComparator<ApiSingle>({
    getKey: s => s.slug,
    getOrder: s => s.admin?.order ?? 100,
    getDisplayName: singleDisplayName,
    pinned: deps.pinnedSingles,
  });
  return [...permitted].sort(comparator);
}
