/**
 * Admin Authorization Module
 *
 * Utility functions for filtering sidebar navigation items and dynamic
 * content based on the current user's AdminCapabilities.
 *
 * Used by:
 * - SidebarNavigation (static items)
 * - DynamicCollectionNav (dynamic collection items)
 * - DynamicSingleNav (dynamic single items)
 * - DynamicPluginNav (plugin collection items)
 */

import type { NavigationItem } from "../../constants/navigation";
import { SYSTEM_RESOURCE_SET } from "../../constants/permissions";
import { ROUTES } from "../../constants/routes";
import type { AdminCapabilities } from "../../types/permissions";
import { isMultilingual, type LocalizationConfig } from "../localization";

import { USER_FIELDS_ROUTE_REQUIREMENT } from "./user-fields-route";

/**
 * Minimal collection shape for authorization filtering.
 * Matches the data returned by useCollections().
 */
interface FilterableCollection {
  name: string;
  slug?: string;
  id?: string;
  label?: string;
  labels?: { singular?: string; plural?: string };
  migrationStatus?: string;
  admin?: {
    hidden?: boolean;
    isPlugin?: boolean;
    group?: string;
    order?: number;
    sidebarGroup?: string;
    icon?: string;
  };
}

/**
 * Minimal single shape for authorization filtering.
 * Matches the data returned by useSingles().
 */
interface FilterableSingle {
  slug: string;
  label?: string;
  admin?: {
    hidden?: boolean;
    order?: number;
    sidebarGroup?: string;
    icon?: string;
  };
}

/**
 * Filter static sidebar navigation items based on user capabilities.
 *
 * - Items without `requiredPermission` are always visible (e.g., Dashboard)
 * - Super-admin sees everything
 * - For accordion items, sub-items are not filtered individually
 *   (the parent permission controls visibility of the whole group)
 *
 * @param items - Navigation items (may include requiredPermission)
 * @param capabilities - Current user's admin capabilities
 * @param hasPermission - The permission check the guards ask, for a system
 *   permission no capability flag stands for
 * @returns Filtered navigation items the user has permission to see
 */
export function filterNavigationItems(
  items: NavigationItem[],
  capabilities: AdminCapabilities,
  hasPermission: (permission: string) => boolean
): NavigationItem[] {
  if (capabilities.isSuperAdmin) return items;

  return items.filter(item => {
    // Items without requiredPermission are always visible
    if (!item.requiredPermission) return true;

    // A list is any-of: holding any one of the permissions shows the item.
    if (Array.isArray(item.requiredPermission)) {
      return item.requiredPermission.some(permission =>
        hasCapabilityForPermission(permission, capabilities, hasPermission)
      );
    }

    // Check against the user's permission set
    return hasCapabilityForPermission(
      item.requiredPermission,
      capabilities,
      hasPermission
    );
  });
}

/**
 * Filter dynamic collection items based on per-collection read permission.
 *
 * A collection is visible where the server's answer lets the user read it,
 * a super-admin's answer included, which gives every entity. The permission
 * list's super-admin flag is not consulted: it is a separate request, and an
 * older one would otherwise show what a newer answer refuses.
 * This runs AFTER the existing `admin.hidden` / `admin.isPlugin` filters.
 *
 * @param collections - Collections already filtered by hidden/plugin flags
 * @param capabilities - Current user's admin capabilities
 * @returns Collections the user has read permission for
 */
export function filterCollectionItems<T extends FilterableCollection>(
  collections: T[],
  capabilities: AdminCapabilities
): T[] {
  return collections.filter(collection => {
    const slug = collection.slug || collection.name;
    const collectionCaps = capabilities.collections[slug];
    return collectionCaps?.canRead === true;
  });
}

/**
 * Filter dynamic single items based on per-single read permission.
 *
 * A single is visible where the server's answer lets the user read it, as
 * for collections.
 * This runs AFTER the existing `admin.hidden` filter.
 *
 * @param singles - Singles already filtered by hidden flag
 * @param capabilities - Current user's admin capabilities
 * @returns Singles the user has read permission for
 */
export function filterSingleItems<T extends FilterableSingle>(
  singles: T[],
  capabilities: AdminCapabilities
): T[] {
  return singles.filter(single => {
    const collectionCaps = capabilities.collections[single.slug];
    return collectionCaps?.canRead === true;
  });
}

/**
 * Check if a user has the capability corresponding to a permission slug.
 *
 * Maps well-known permission slugs to AdminCapabilities boolean flags. Any
 * other permission on a system resource is asked as the guards ask it
 * (`hasPermission`), a `manage-` permission counting as the plain ones it
 * stands for. Falls back to checking the permission slug against the
 * capabilities collections map for dynamic collection permissions.
 */
function hasCapabilityForPermission(
  permission: string,
  capabilities: AdminCapabilities,
  hasPermission: (permission: string) => boolean
): boolean {
  // Map well-known permissions to capability flags
  switch (permission) {
    case "read-users":
      return capabilities.canViewUsers;
    case "read-roles":
      return capabilities.canViewRoles;
    case "read-media":
      return capabilities.canViewMedia;
    case "create-users":
    case "update-users":
      return capabilities.canManageUsers;
    case "create-roles":
    case "update-roles":
      return capabilities.canManageRoles;
    // Webhooks are a system resource with no collection-capability entry. Any
    // webhook grant reveals the nav item: read/update view the list, create
    // reaches the create form from it.
    case "read-webhooks":
    case "update-webhooks":
    case "create-webhooks":
      return capabilities.canViewWebhooks;
    // Content releases are a system resource too, so the generic branch below
    // would look them up in the per-collection map, find nothing, and answer
    // false for a caller who holds the grant.
    case "read-content-releases":
    case "create-content-releases":
    case "publish-content-releases":
      return capabilities.canViewReleases;
    default: {
      // For dynamic permissions like "read-posts", parse and check collections
      const dashIdx = permission.indexOf("-");
      if (dashIdx === -1) return false;

      const action = permission.slice(0, dashIdx);
      const resource = permission.slice(dashIdx + 1);
      // Settings and the Email hub are system resources, with no entry in the
      // per-collection map: their permissions are the permission list's.
      if (SYSTEM_RESOURCE_SET.has(resource)) return hasPermission(permission);
      const collectionCaps = capabilities.collections[resource];

      if (!collectionCaps) return false;

      switch (action) {
        case "read":
          return collectionCaps.canRead;
        case "create":
          return collectionCaps.canCreate;
        case "update":
          return collectionCaps.canUpdate;
        case "delete":
          return collectionCaps.canDelete;
        case "publish":
          return collectionCaps.canPublish;
        case "unpublish":
          return collectionCaps.canUnpublish;
        default:
          return false;
      }
    }
  }
}

/**
 * Whether the reader may use the Builders: the server shows the builder, and
 * says this reader may change the schema. `mayChangeSchema` is the server's
 * own answer, judged by the check its definition routes make, so the admin
 * offers the Builders exactly where a save there would be allowed. Only an
 * explicit `true` counts: absent means the answer has not arrived, not that
 * the reader may.
 */
export function mayUseBuilders(workspace: {
  showBuilder?: boolean;
  mayChangeSchema?: boolean;
}): boolean {
  return workspace.showBuilder !== false && workspace.mayChangeSchema === true;
}

/**
 * Where the Builders entry leads the reader: the collections the builder
 * opens on, for a reader who may change the schema, and the user fields for
 * one admitted only by those (`userFieldsOpenTo`), whose schema screens are
 * closed to them. Every way into Builders reads it, so none leads to a page
 * that refuses the reader.
 */
export function buildersLanding(workspace: {
  showBuilder?: boolean;
  mayChangeSchema?: boolean;
}): string {
  return mayUseBuilders(workspace)
    ? ROUTES.BUILDER_COLLECTIONS
    : ROUTES.USERS_FIELDS;
}

/**
 * A link to one of the schema builder's screens, as this reader may follow it:
 * the screen, for a reader the server lets change the schema; none for anyone
 * else, whom that screen refuses, and none while the answer has not arrived.
 * A card keeps its figure without it.
 */
export function builderLinkFor(
  workspace: RailWorkspace,
  route: string
): string | undefined {
  return mayUseBuilders(workspace ?? {}) ? route : undefined;
}

/**
 * Where a way back from a content screen to its list leads this reader, and
 * what it says: the builder's list, for a reader who may change the schema;
 * for anyone else, and while the answer has not arrived, the Dashboard, which
 * every reader may open. Not Content's landing: it reopens the list or Single
 * the reader last opened, often the very page being left. So no Cancel or
 * back link ends on a screen that refuses the reader, or where it started.
 */
export function wayBackFor(
  workspace: RailWorkspace,
  list: "collections" | "singles"
): { href: string; label: string } {
  const builderList =
    list === "collections"
      ? { route: ROUTES.BUILDER_COLLECTIONS, label: "Collections" }
      : { route: ROUTES.BUILDER_SINGLES, label: "Singles" };
  const href = builderLinkFor(workspace, builderList.route);
  if (href !== undefined) return { href, label: builderList.label };
  return { href: ROUTES.DASHBOARD, label: "Dashboard" };
}

/**
 * The grant the user fields pages ask besides their route's own: their guard
 * (`UserFieldsGuard`) opens them only to a reader who may also read users.
 */
const USER_FIELDS_ALSO_REQUIRE = "read-users";

/**
 * Whether the reader may open the user-field screens, as their route admits a
 * reader: where the Builder is, if the route asks for it, and to whoever holds
 * its grant and the users read its guard asks. The Builders panel offers them
 * by it, and the rail shows Builders by it too, beside `mayUseBuilders`: the
 * user-field screens ask a settings permission of their own, not every one a
 * schema change asks.
 */
export function userFieldsOpenTo(
  hasPermission: (permission: string) => boolean,
  showBuilder: boolean
): boolean {
  // The route's own requirement, read from the declaration the route table
  // spreads, not from the table: this check runs in the rail, on every screen.
  const route = USER_FIELDS_ROUTE_REQUIREMENT;
  return (
    (!route.requiresBuilder || showBuilder) &&
    hasPermission(route.requiredPermission) &&
    hasPermission(USER_FIELDS_ALSO_REQUIRE)
  );
}

/**
 * Whether Translations is for the reader: the site has two or more languages,
 * and the server names at least one collection or Single with translated
 * fields that the reader may update in a language they could translate into
 * (`translatableEntities`). That answer is the server's, asked as each
 * translation's save is judged, in each language but the default, so the
 * menu and the save cannot disagree about a reader whose rule answers by
 * language. Absent means the answer has not arrived, not that the reader may.
 */
export function mayUseTranslations(
  locales: LocalizationConfig,
  translatableEntities: readonly string[] | undefined
): boolean {
  return isMultilingual(locales) && (translatableEntities?.length ?? 0) > 0;
}

/** What the rail reads of the workspace answer, which may not have arrived yet. */
type RailWorkspace =
  | {
      showBuilder?: boolean;
      mayChangeSchema?: boolean;
      locales?: LocalizationConfig;
      translatableEntities?: readonly string[];
    }
  | null
  | undefined;

/**
 * The Builders entry as this reader sees it: shown where the builder is on, to
 * one the server lets change the schema (`mayUseBuilders`) or who may open the
 * user-field screens, which ask a settings permission of their own
 * (`userFieldsOpenTo`); and where it leads (`buildersLanding`). The panel then
 * lists only what the reader may use.
 */
export function buildersEntry(
  workspace: RailWorkspace,
  hasPermission: (permission: string) => boolean
): { shown: boolean; href: string } {
  const answer = workspace ?? {};
  const builderOn = answer.showBuilder !== false;
  return {
    shown:
      mayUseBuilders(answer) ||
      (builderOn && userFieldsOpenTo(hasPermission, builderOn)),
    href: buildersLanding(answer),
  };
}

/** Whether Translations is for this reader, from the workspace answer (`mayUseTranslations`). */
export function translationsFor(workspace: RailWorkspace): boolean {
  return mayUseTranslations(
    workspace?.locales,
    workspace?.translatableEntities
  );
}
