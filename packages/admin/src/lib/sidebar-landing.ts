/**
 * Shared filter + sort helpers that decide which collections and Singles the
 * Content panel lists, and in what order. Reused by:
 *
 * - `DynamicCollectionNav` and `DynamicSingleNav` (the panel's lists)
 * - `contentLanding`, where a click on Content lands: the panel's first item,
 *   read from the same rows, Pinned first as the panel draws it
 *
 * Which types are listed is not decided here: it is the server's Content menu
 * answer, the types its headings list (`ContentMenuGroup`), so the panel and
 * the landing read exactly what the menu's arrangement does. Here they are
 * only narrowed to the reader's permissions and ordered.
 */

import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { singleOnPath } from "@admin/lib/content-address";
import { collectionSidebarGroup } from "@admin/lib/content-groups";
import { toAdminPath } from "@admin/lib/navigation";
import {
  filterCollectionItems,
  filterSingleItems,
} from "@admin/lib/permissions/authorization";
import type {
  ContentMenuGroup,
  ContentMenuItem,
} from "@admin/services/collectionApi";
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

/** Whether the reader may read each kind of content type at all. */
interface ContentKinds<T> {
  collections: T;
  singles: T;
}

/** The collections and Singles the reader may read, as the panel lists them. */
interface ContentLists {
  collections: readonly ApiCollection[];
  singles: readonly ApiSingle[];
}

/**
 * A Content menu item as the panel keys its rows and the person's last list
 * is kept: `collection:<slug>` or `single:<slug>`.
 */
function contentItemKey(item: ContentMenuItem): string {
  return `${item.kind}:${item.slug}`;
}

/**
 * The panel's everyday rows, by key: the collections and Singles of the kinds
 * the reader may read, less a collection removed from code, which the panel
 * lists under Removed instead. Every heading draws its items from this set,
 * so what the panel draws and what Content falls back to are one answer.
 */
export function everydayContentKeys(
  lists: ContentLists,
  available: ContentKinds<boolean>
): Set<string> {
  const collections = available.collections ? lists.collections : [];
  const singles = available.singles ? lists.singles : [];
  return new Set([
    ...collections
      .filter(collection => !isRemovedFromCode(collection))
      .map(collection => `collection:${collection.name}`),
    ...singles.map(single => `single:${single.slug}`),
  ]);
}

/**
 * The rows with the reader's pinned ones first, each part keeping its order:
 * a pin lifts a row to the top of its list, as the sidebar's own order does.
 */
export function pinnedFirst<T>(
  rows: readonly T[],
  isPinned: (row: T) => boolean
): T[] {
  return [...rows.filter(isPinned), ...rows.filter(row => !isPinned(row))];
}

/** Where a click on Content goes: a list, a Single or a View, or the page saying there is none. */
export type ContentLanding =
  | { kind: "open"; href: string }
  // Content lists something for the reader, and every one of them opens in
  // another menu: the page asks them to choose rather than switching menus.
  | { kind: "choose" }
  | { kind: "nothing-to-open" }
  // The landing reached a step whose answer is not in yet: the reader's pins
  // (`pinsKnown`), which plugin items they may open (`pluginItemsKnown`), or
  // whether a kept Scheduled View is theirs to open (`scheduledKnown`).
  // The caller waits, or, where that read failed, says it cannot tell.
  | { kind: "unknown"; on: "pins" | "plugin-items" | "scheduled" };

/**
 * The Single a person is leaving, as its back link names it on Content's own
 * address (`?leaving=<slug>`), or null for a value that names none: a slug as
 * the admin spells one, so a hand-made address cannot pass anything else on.
 */
export function singleLeftFrom(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,191}$/.test(value)
    ? value
    : null;
}

/** The address a kept last list names, or null for one this admin has no page for. */
function lastListHref(
  lastList: string,
  offered: { reviews: boolean; scheduled: boolean },
  singleHref: (slug: string) => string
): string | null {
  const at = lastList.indexOf(":");
  const kind = lastList.slice(0, at);
  const slug = lastList.slice(at + 1);
  if (kind === "collection") {
    return buildRoute(ROUTES.COLLECTION_ENTRIES, { slug });
  }
  if (kind === "single") return singleHref(slug);
  if (kind === "view") return viewHref(slug, offered);
  return null;
}

/**
 * The page of one of the panel's Views, while the panel offers it to the
 * reader: Recently edited and Drafts to everyone, Scheduled to a reader of
 * releases, and Waiting for my review while reviews can wait for them.
 */
function viewHref(
  name: string,
  offered: { reviews: boolean; scheduled: boolean }
): string | null {
  switch (name) {
    case "recent":
      return ROUTES.CONTENT_RECENT;
    case "drafts":
      return ROUTES.CONTENT_DRAFTS;
    case "scheduled":
      return offered.scheduled ? ROUTES.CONTENT_SCHEDULED : null;
    case "waiting":
      return offered.reviews ? ROUTES.CONTENT_WAITING : null;
    default:
      return null;
  }
}

/** A Content menu item's own page: a collection's list or a Single, where it opens. */
function itemHref(
  item: ContentMenuItem,
  singleHref: (slug: string) => string
): string {
  return item.kind === "collection"
    ? buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: item.slug })
    : singleHref(item.slug);
}

/** A Single's form, where one opens when nothing says it opens elsewhere. */
const singleForm = (slug: string) => buildRoute(ROUTES.SINGLE_EDIT, { slug });

/** One run of a heading: consecutive items of one kind, drawn through that kind's list. */
export interface ContentRun {
  kind: ContentMenuItem["kind"];
  items: ContentMenuItem[];
}

/**
 * The runs a heading draws, in the server's order: its items the reader's
 * lists hold (`held`, as `everydayContentKeys` gives them), split wherever the
 * kind changes. The Content panel draws each run through its kind's list,
 * less what Pinned draws, and where Content lands reads the same runs, so the
 * item it opens first is the row the panel draws first.
 */
export function headingRuns(
  group: ContentMenuGroup,
  held: ReadonlySet<string>
): ContentRun[] {
  const runs: ContentRun[] = [];
  for (const item of group.items) {
    if (!held.has(contentItemKey(item))) continue;
    const last = runs.at(-1);
    if (last?.kind === item.kind) last.items.push(item);
    else runs.push({ kind: item.kind, items: [item] });
  }
  return runs;
}

/**
 * Whether the reader may still read the kept list: a View is judged where it
 * opens (`lastListHref`), a collection or Single by the lists the panel reads.
 */
function keptListReadable(
  lastList: string,
  lists: ContentLists,
  available: ContentKinds<boolean>
): boolean {
  if (lastList.startsWith("view:")) return true;
  const collectionKept =
    available.collections &&
    lists.collections.some(
      collection => `collection:${collection.name}` === lastList
    );
  return (
    collectionKept ||
    (available.singles &&
      lists.singles.some(single => `single:${single.slug}` === lastList))
  );
}

/**
 * The first collection or Single the panel draws, passing over `left`: under
 * Pinned, which the panel draws above every heading, oldest pin first; then
 * under its headings, in the server's order, less what Pinned draws, as the
 * panel's headings leave it out (`ContentCollections`).
 */
function firstPanelItem(
  groups: readonly ContentMenuGroup[],
  lists: ContentLists,
  available: ContentKinds<boolean>,
  pinned: readonly ContentMenuItem[],
  left: string | null,
  opensHere: (item: ContentMenuItem) => boolean
): ContentMenuItem | undefined {
  const everyday = everydayContentKeys(lists, available);
  const canOpen = (item: ContentMenuItem) =>
    contentItemKey(item) !== left && opensHere(item);
  // A pin of something the panel's rows do not hold is not drawn under Pinned.
  const drawnPinned = pinned.filter(item => everyday.has(contentItemKey(item)));
  const firstPinned = drawnPinned.find(canOpen);
  if (firstPinned !== undefined) return firstPinned;
  const pinnedKeys = new Set(drawnPinned.map(contentItemKey));
  const underHeadings = new Set(
    [...everyday].filter(key => !pinnedKeys.has(key))
  );
  for (const group of groups) {
    // The runs as the panel draws them, found before the Single being left is
    // passed over: leaving it out first would join the runs either side of it.
    for (const run of headingRuns(group, underHeadings)) {
      const first = run.items.find(canOpen);
      if (first !== undefined) return first;
    }
  }
  return undefined;
}

/** A collection removed from code (listed under Removed) to open, passing over `left`. */
function removedCollectionToOpen(
  lists: ContentLists,
  available: ContentKinds<boolean>,
  left: string | null,
  opensHere: (item: ContentMenuItem) => boolean
): ContentLists["collections"][number] | undefined {
  if (!available.collections) return undefined;
  return lists.collections.find(
    collection =>
      isRemovedFromCode(collection) &&
      `collection:${collection.name}` !== left &&
      opensHere({ kind: "collection", slug: collection.name })
  );
}

/**
 * Where a click on Content lands: the list, Single or View the person last
 * opened from the panel, while they may still read it; otherwise the first
 * collection or Single the panel draws: the oldest of the reader's pins it
 * draws under Pinned, then the first under its headings, in the server's
 * order; and with neither, the page saying there is no content they can open.
 *
 * The first item is a collection or Single, never a View: a View is a filtered
 * page, and Content opens a list. A kept View is still opened while it is
 * offered. The same fallback serves a person with no kept list and one whose
 * list was removed, hidden, or no longer granted, so there is one rule for
 * where Content opens. Past the panel's everyday rows, a collection removed
 * from code (listed under Removed) and then a plugin's item placed under
 * Collections or Singles are opened before the page says there is nothing.
 *
 * `staysInContent` says whether an address opens inside Content. One that
 * opens in another menu (a collection a plugin's own entry holds) is passed
 * over, kept or first: the sidebar would switch to that menu, and the rest of
 * the reader's content would look gone. Where that leaves nothing, the page
 * asks them to choose from Content's own panel.
 *
 * `leaving` names the Single a person is leaving by its back link, which
 * leads here: that Single is never where they land, kept or first, so the way
 * out of a full-screen editor never loops back into it. With nothing else to
 * open, they land on the dashboard.
 *
 * "May still read" is asked of the lists the panel reads, so a removed grant
 * or a deleted type falls back at once; a collection removed from code is
 * still readable there, and opens. Pure, so where Content lands is one
 * question with one answer, whichever address led to it.
 */
export function contentLanding({
  lastList,
  groups,
  lists,
  available,
  reviewsOffered,
  scheduledOffered = false,
  scheduledKnown = true,
  pinned = [],
  leaving = null,
  pluginItemHrefs = [],
  pluginItemsKnown = true,
  pinsKnown = true,
  singleHref = singleForm,
  staysInContent = () => true,
}: {
  /** The kept last list, or null when none is kept or it may not be trusted yet. */
  lastList: string | null;
  /** The Content menu's headings, as the server arranges them for the reader. */
  groups: readonly ContentMenuGroup[];
  /** Every collection and Single the reader may read, as the panel lists them. */
  lists: ContentLists;
  /** Which kinds the reader may read. */
  available: ContentKinds<boolean>;
  /** Whether "Waiting for my review" is offered to this reader. */
  reviewsOffered: boolean;
  /** Whether the Scheduled View is offered to this reader: a reader of releases. */
  scheduledOffered?: boolean;
  /**
   * Whether `scheduledOffered` is an answer: it is judged by the permission
   * list, a read of its own. A kept Scheduled View waits for it, so a
   * permission still on its way never reads as one refused.
   */
  scheduledKnown?: boolean;
  /**
   * The reader's pins, oldest first, as the panel draws them under Pinned
   * (`usePinnedItems`), above every heading and not again in their group.
   */
  pinned?: readonly ContentMenuItem[];
  /** The slug of the Single the person is leaving, never landed on. */
  leaving?: string | null;
  /**
   * The plugin items placed under Collections or Singles the reader may open,
   * by the addresses they open in the admin, in the panel's order.
   */
  pluginItemHrefs?: readonly string[];
  /**
   * Whether the plugin items the reader may open are known: they are judged
   * by the permission list, a read of its own. Asked only where the landing
   * gets that far, so a reader with a collection or Single never waits on it.
   */
  pluginItemsKnown?: boolean;
  /**
   * Whether the reader's pins are read: the panel draws a pinned row first,
   * so the first item waits for them. A valid kept list does not.
   */
  pinsKnown?: boolean;
  /**
   * Where a Single opens, as the panel's own link for it does: its form, or
   * the view it opens in (the Page Builder for a Homepage).
   */
  singleHref?: (slug: string) => string;
  /** Whether an address opens inside Content, rather than in another menu. */
  staysInContent?: (href: string) => boolean;
}): ContentLanding {
  const left = leaving === null ? null : `single:${leaving}`;
  let passedOver = false;
  const opensHere = (href: string): boolean => {
    const stays = staysInContent(href);
    if (!stays) passedOver = true;
    return stays;
  };
  const itemOpensHere = (item: ContentMenuItem) =>
    opensHere(itemHref(item, singleHref));
  if (
    lastList !== null &&
    lastList !== left &&
    keptListReadable(lastList, lists, available)
  ) {
    if (lastList === "view:scheduled" && !scheduledKnown) {
      return { kind: "unknown", on: "scheduled" };
    }
    const href = lastListHref(
      lastList,
      { reviews: reviewsOffered, scheduled: scheduledOffered },
      singleHref
    );
    if (href !== null && opensHere(href)) return { kind: "open", href };
  }
  // The panel draws a pinned row first: the first item waits for the pins.
  if (!pinsKnown) return { kind: "unknown", on: "pins" };
  const first = firstPanelItem(
    groups,
    lists,
    available,
    pinned,
    left,
    itemOpensHere
  );
  if (first !== undefined) {
    return { kind: "open", href: itemHref(first, singleHref) };
  }
  const removed = removedCollectionToOpen(
    lists,
    available,
    left,
    itemOpensHere
  );
  if (removed !== undefined) {
    return {
      kind: "open",
      href: buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: removed.name }),
    };
  }
  if (!pluginItemsKnown) return { kind: "unknown", on: "plugin-items" };
  // A plugin's link to the Single being left is that Single again, written
  // with the admin prefix or without it: read as the forward will open it.
  const pluginItem = pluginItemHrefs.find(
    href =>
      (leaving === null ||
        singleOnPath(toAdminPath(href.split(/[?#]/, 1)[0] ?? "")) !==
          leaving) &&
      opensHere(href)
  );
  if (pluginItem !== undefined) return { kind: "open", href: pluginItem };
  if (passedOver) return { kind: "choose" };
  // The Single being left was all there was: the way out is the dashboard.
  if (left !== null) return { kind: "open", href: ROUTES.DASHBOARD };
  return { kind: "nothing-to-open" };
}
