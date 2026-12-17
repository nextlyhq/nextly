/**
 * The collections and Singles the sidebar lists, in the order it lists them.
 *
 * One hook per kind, read by the list that draws it and by the Content panel,
 * which counts matches in the part that isn't showing. Computing those counts
 * separately would be a second answer to "what does the sidebar list for this
 * search", and the two would drift: a dot saying Singles has matches over a
 * Singles list showing none.
 *
 * @module hooks/useSidebarContentLists
 */
import {
  useContentMenuCollections,
  useContentMenuGroups,
  useContentMenuSingles,
} from "@admin/hooks/queries/useContentMenu";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useSidebarPins } from "@admin/hooks/useSidebarPins";
import {
  getSidebarCollectionsForLanding,
  getSidebarSinglesForLanding,
} from "@admin/lib/sidebar-landing";
import type { ApiCollection } from "@admin/types/entities";

const PINNED_COLLECTIONS_STORAGE_KEY = "nextly:sidebar:pinned-collections";
const PINNED_SINGLES_STORAGE_KEY = "nextly:sidebar:pinned-singles";

/**
 * The collections the reader pinned to the top of the sidebar's Collections
 * section. Its own hook so a view that orders types as that section does (the
 * dashboard's New menu) reads the same pins without reading the sidebar's one
 * page of collections.
 */
export function useSidebarCollectionPins(): ReturnType<typeof useSidebarPins> {
  return useSidebarPins({ storageKey: PINNED_COLLECTIONS_STORAGE_KEY });
}

/** The collections the sidebar lists, before any search, with their pins. */
export function useSidebarCollectionList() {
  const { capabilities } = useCurrentUserPermissions();
  // The reader's content types, whole, from the one read every listing place
  // shares, so the panel never lists a type the Content page or the palette
  // leaves out; and the menu's headings from the same answer, which decide
  // which of them Content lists.
  const query = useContentMenuCollections();
  const groups = useContentMenuGroups();
  const pins = useSidebarCollectionPins();

  // The filter and sort the Content overview's tables read too, so the
  // panel and the overview list the same collections in the same order.
  const items: ApiCollection[] = getSidebarCollectionsForLanding(
    query.data ?? [],
    {
      groups: groups.data ?? [],
      capabilities,
      pinnedCollections: pins.pinned,
    }
  );

  return {
    items,
    data: query.data,
    isLoading: query.isLoading,
    // The read answers every collection at once, so once it has arrived a
    // search that matched nothing may say so.
    isComplete: query.data !== undefined,
    error: query.error,
    retry: () => void query.refetch(),
    isPinned: pins.isPinned,
    togglePin: pins.togglePin,
  };
}

/**
 * Every collection the Content panel lists: for the Content overview and the
 * palette, which list them all. The same read, filter and order as the
 * panel's list.
 */
export function useEveryListedCollection() {
  const { capabilities } = useCurrentUserPermissions();
  const query = useContentMenuCollections();
  const groups = useContentMenuGroups();
  const pins = useSidebarCollectionPins();
  return {
    items: getSidebarCollectionsForLanding(query.data ?? [], {
      groups: groups.data ?? [],
      capabilities,
      pinnedCollections: pins.pinned,
    }),
    // One read of every collection: once it settles the list is whole.
    isLoading: query.isLoading,
    error: query.error,
    retry: () => void query.refetch(),
  };
}

/** The Singles the sidebar lists, before any search, with their pins. */
export function useSidebarSingleList({
  enabled = true,
}: {
  /**
   * Whether to ask for them at all. A reader that only needs Singles once a
   * search asks for them leaves this off until then; an answer another reader
   * already asked for is still read from the cache.
   */
  enabled?: boolean;
} = {}) {
  // The reader's Singles, whole, from the same read as the collections.
  const query = useContentMenuSingles({ enabled });
  const groups = useContentMenuGroups({ enabled });

  const { capabilities } = useCurrentUserPermissions();
  const pins = useSidebarPins({ storageKey: PINNED_SINGLES_STORAGE_KEY });

  // The filter and sort the Content overview's Singles table reads too.
  const items = getSidebarSinglesForLanding(query.data ?? [], {
    groups: groups.data ?? [],
    capabilities,
    pinnedSingles: pins.pinned,
  });

  return {
    items,
    isLoading: query.isLoading,
    // Whether the whole list has arrived: a search that matched nothing may
    // only say so once it has.
    isComplete: enabled && query.data !== undefined,
    // Whether the list is in this tab's cache, asked for by this reader or
    // another: what the device remembers of the list waits for this.
    hasArrived: query.data !== undefined,
    // A read that failed: until it is retried, the list is not whole, and a
    // reader must not take it as everything.
    error: query.error,
    retry: () => void query.refetch(),
    isPinned: pins.isPinned,
    togglePin: pins.togglePin,
  };
}
