/**
 * Whether an admin address opens inside Content for the signed-in person, as
 * the sidebar decides it: by the section the address's route resolves to, over
 * the same collections, plugins and permissions the sidebar reads. An address
 * in a plugin's own entry, or in Settings, opens beside that menu instead.
 *
 * @module hooks/useStaysInContent
 */
import { isContentSection } from "@admin/components/layout/sidebar/lib/content-rail";
import { resolveActiveSection } from "@admin/components/layout/sidebar/lib/resolve-section";
import { standalonePluginsVisibleTo } from "@admin/components/layout/sidebar/lib/standalone-plugins-visible-to";
import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import {
  NAV_COLLECTIONS_PARAMS,
  useCollections,
} from "@admin/hooks/queries/useCollections";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { toAdminPath } from "@admin/lib/navigation";
import { resolveCollectionPlacement } from "@admin/lib/plugins/collection-placement";
import { hasMainMenuPlace } from "@admin/lib/plugins/plugin-place";
import {
  arePluginPagesKnown,
  isPluginPageAddress,
} from "@admin/lib/plugins/plugin-route-registry";

export interface StaysInContent {
  /**
   * Whether an answer it rests on is still on its way: the admin's metadata,
   * and, on a site with a plugin in the main menu, the collections and the
   * permission list. With no such plugin, no address leaves Content for one.
   * A failed read is not waited on; the sidebar goes on without it too.
   */
  isPending: boolean;
  staysInContent: (href: string) => boolean;
}

export function useStaysInContent(): StaysInContent {
  const branding = useBranding();
  const metadata = useBrandingStatus();
  const { capabilities, hasPermission, hasAnswer, retrying, error } =
    useCurrentUserPermissions();
  // The sidebar's own read, so the two decide from one answer.
  const listed = useCollections(NAV_COLLECTIONS_PARAMS);
  const collections = listed.data?.items;

  const inMainMenu = (branding?.plugins ?? []).filter(hasMainMenuPlace);
  const standalonePlugins = standalonePluginsVisibleTo(inMainMenu, {
    collections: collections ?? [],
    capabilities,
    can: hasPermission,
  });
  const permissionsPending = !hasAnswer && (retrying || error === null);

  return {
    isPending:
      metadata.isPending ||
      (inMainMenu.length > 0 && (listed.isLoading || permissionsPending)),
    staysInContent: href => {
      const pathname = toAdminPath(href.split(/[?#]/, 1)[0] ?? "");
      // The plugins' pages are registered just after the admin's metadata
      // arrives. Until then a plugin page names no menu, which says nothing
      // of the one it belongs to.
      if (isPluginPageAddress(pathname) && !arePluginPagesKnown()) return true;
      const section = resolveActiveSection({
        pathname,
        collections,
        getCollectionPlacement: collection =>
          resolveCollectionPlacement(collection.name, branding?.plugins),
        standalonePlugins,
        showBuilder: branding?.showBuilder ?? true,
      });
      // An address no route answers is in no other menu.
      return section === undefined || isContentSection(section);
    },
  };
}
