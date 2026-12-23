/**
 * The command palette's results for the signed-in reader, read from the same
 * hooks the menus draw from, so the palette and the menus never disagree
 * about what a reader may open or where it opens.
 *
 * @module components/shared/command-palette/use-palette-results
 */

import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useCreatableCollections } from "@admin/hooks/useCreatableCollections";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useSettingsNav } from "@admin/hooks/useSettingsNav";
import {
  useEveryListedCollection,
  useSidebarSingleList,
} from "@admin/hooks/useSidebarContentLists";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { mayUseBuilders } from "@admin/lib/permissions/authorization";
import type { ApiSingle } from "@admin/types/entities";

import {
  paletteResults,
  type PaletteResults,
  type PaletteSources,
} from "./palette-results";

/**
 * How far the Content panel's lists have got, so the palette never says
 * nothing matched while a collection or Single it would list is still on its
 * way, or on a page that failed to load.
 */
export interface PaletteListState {
  /** Every collection and every Single is in. */
  complete: boolean;
  /** A page of collections or Singles failed to load. */
  failed: boolean;
  /** Asks both lists again. */
  retry: () => void;
}

export function usePaletteResults(): PaletteResults & {
  lists: PaletteListState;
} {
  const { hasPermission, isSuperAdmin } = useCurrentUserPermissions();
  const branding = useBranding();
  const settingsNav = useSettingsNav();
  // The Content panel's own lists: every collection it lists, past its first
  // page, and every Single.
  const collections = useEveryListedCollection();
  const singles = useSidebarSingleList();
  const creatable = useCreatableCollections();
  const addressOf = useDocumentAddress();
  const failed = Boolean(collections.error || singles.error);
  const lists: PaletteListState = {
    complete: !collections.isLoading && singles.isComplete && !failed,
    failed,
    retry: () => {
      collections.retry();
      singles.retry();
    },
  };
  const sources: PaletteSources = {
    collections: collections.items,
    singles: singles.items,
    // Opened by the one rule the Content panel's link follows.
    singleHref: (single: ApiSingle) =>
      addressOf({ kind: "single", slug: single.slug }, { collection: single }),
    creatable: creatable.collections,
    hasPermission,
    isSuperAdmin,
    plugins: branding.plugins,
    // The Builders pages open only on the site's explicit yes (the builder
    // guard's rule): while the answer is in flight or failed, a pick would
    // land on a page that cannot open. And only for a reader the server lets
    // change the schema (`mayUseBuilders`), as the rail offers them.
    showBuilder: branding.showBuilder === true && mayUseBuilders(branding),
  };
  // The Settings panel's destinations, the pages plugins host there included.
  const results = paletteResults(sources, settingsNav);
  return { ...results, lists };
}
