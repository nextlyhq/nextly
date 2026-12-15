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
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  collectionTrailRoot,
  type TrailRoot,
} from "@admin/lib/navigation/collection-trail-root";

/**
 * Where the trail of `collection`'s list and documents starts, or `undefined`
 * where it keeps the page's usual first step (also for no collection). The
 * step links where the plugin's own entry opens for this reader: its landing,
 * else its first menu link, as the rail item decides them.
 */
export function useCollectionTrailRoot(
  collection: string | undefined
): TrailRoot | undefined {
  const plugins = useBranding()?.plugins;
  const { capabilities, hasPermission } = useCurrentUserPermissions();
  return useMemo(() => {
    if (collection === undefined || plugins === undefined) return undefined;
    // The plugin's landing, or its first menu link, as the reader may open
    // them. Its collections are left out: the list of every collection is a
    // read of its own, and the page on screen is already one of them.
    const reader = { collections: [], capabilities, can: hasPermission };
    return collectionTrailRoot(collection, plugins, plugin =>
      standalonePluginDestination(plugin, reader)
    );
  }, [collection, plugins, capabilities, hasPermission]);
}
