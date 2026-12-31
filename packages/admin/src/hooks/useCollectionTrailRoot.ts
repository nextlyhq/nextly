"use client";

/**
 * The step a collection's trail starts at for the reader: see
 * `lib/navigation/collection-trail-root`.
 *
 * @module hooks/useCollectionTrailRoot
 */
import { useMemo } from "react";

import { standalonePluginDestination } from "@admin/components/layout/sidebar/lib/standalone-plugin-landing";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import {
  NAV_COLLECTIONS_PARAMS,
  useCollections,
} from "@admin/hooks/queries/useCollections";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  collectionTrailRoot,
  type TrailRoot,
} from "@admin/lib/navigation/collection-trail-root";

/**
 * Where the trail of `collection`'s list and documents starts, or `undefined`
 * where it keeps the page's usual first step (also for no collection). The
 * step links where the plugin's own entry opens for this reader, as its rail
 * item decides it (`standalonePluginDestination`).
 */
export function useCollectionTrailRoot(
  collection: string | undefined
): TrailRoot | undefined {
  const plugins = useBranding()?.plugins;
  const { capabilities, hasPermission } = useCurrentUserPermissions();
  // The collections the sidebar lists, from its own read (the same cached
  // query), so the step leads where the plugin's rail item does.
  const listed = useCollections(NAV_COLLECTIONS_PARAMS).data?.items;
  return useMemo(() => {
    if (collection === undefined || plugins === undefined) return undefined;
    // The plugin's destination as its rail item decides it: its landing, the
    // first of its collections its panel lists for the reader, or its first
    // menu link.
    const reader = {
      collections: listed ?? [],
      capabilities,
      can: hasPermission,
    };
    return collectionTrailRoot(collection, plugins, listed, plugin =>
      standalonePluginDestination(plugin, reader)
    );
  }, [collection, plugins, listed, capabilities, hasPermission]);
}
