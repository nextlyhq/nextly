"use client";

/**
 * The step a collection's trail starts at for the reader: see
 * `lib/navigation/collection-trail-root`.
 *
 * @module hooks/useCollectionTrailRoot
 */
import { useMemo } from "react";

import { standalonePluginDestination } from "@admin/components/layout/sidebar/lib/standalone-plugin-landing";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import {
  capabilitiesAllow,
  useCurrentUserPermissions,
} from "@admin/hooks/useCurrentUserPermissions";
import {
  collectionTrailRoot,
  type TrailRoot,
} from "@admin/lib/navigation/collection-trail-root";

/**
 * Where the trail of `collection`'s list and documents starts, or `undefined`
 * where it keeps the page's usual first step (also for no collection). The
 * step links where the plugin's own entry opens for this reader: its landing,
 * else its first menu link, as the rail item decides them, else the first of
 * its collections they may read.
 */
export function useCollectionTrailRoot(
  collection: string | undefined
): TrailRoot | undefined {
  const plugins = useBranding()?.plugins;
  const { capabilities, hasPermission } = useCurrentUserPermissions();
  return useMemo(() => {
    if (collection === undefined || plugins === undefined) return undefined;
    // The plugin's landing, or its first menu link, as the reader may open
    // them; else the first of its own collections the reader may read, in
    // the order it lists them. The list of every collection the rail reads is
    // a read of its own, so the plugin's own list stands for it here.
    const reader = { collections: [], capabilities, can: hasPermission };
    return collectionTrailRoot(collection, plugins, plugin => {
      const destination = standalonePluginDestination(plugin, reader);
      if (destination !== undefined) return destination;
      const first = (plugin.collections ?? []).find(slug =>
        capabilitiesAllow(capabilities, slug, "read")
      );
      return first === undefined
        ? undefined
        : buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: first });
    });
  }, [collection, plugins, capabilities, hasPermission]);
}
