import {
  NO_RAIL_SECTION,
  type ActiveNavSection,
  type NavSection,
} from "@admin/constants/nav-sections";
import {
  isPlacedInMainMenu,
  pluginPlace,
} from "@admin/lib/plugins/plugin-place";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import type { RouteSectionContext } from "@admin/types/route-section";

/**
 * Section resolvers for the routes whose rail entry is not fixed by the route
 * alone.
 *
 * Each is a DECLARATION a route makes about how to decide, rather than logic
 * the sidebar applies to every URL it sees. A route that needs none of these
 * declares a plain section name instead.
 *
 * @module lib/navigation/section-resolvers
 */

/**
 * The rail entry a `from` search param names, if it names one.
 *
 * `from` records which rail the user navigated out of, so a schema page opened
 * from Collections keeps Collections selected rather than jumping to Builders.
 * A repeated param parses to an array, which names nothing and is ignored.
 */
function sectionFromParam(
  from: string | string[] | undefined
): NavSection | undefined {
  if (from === "builders") return "builders";
  if (from === "collections") return "collections";
  if (from === "singles") return "singles";
  return undefined;
}

/**
 * A fixed section that an explicit `from` may override.
 *
 * Which routes honour `from` was previously decided by where each URL check
 * happened to sit relative to the `from` check, so it was a property of the
 * ordering rather than a choice. Naming it per route makes it a decision:
 * Dashboard declares a bare section and is not overridable, while the content
 * and settings routes declare this and are.
 */
export function overridableBy(
  fallback: NavSection
): (context: RouteSectionContext) => ActiveNavSection {
  return context => sectionFromParam(context.from) ?? fallback;
}

/**
 * Which rail entry owns a schema-management URL.
 *
 * Builders is hidden in production by default. Reached by deep link while
 * hidden, the per-kind panel is surfaced instead so there is somewhere to
 * navigate to rather than an empty sub-sidebar.
 */
export function builderSection(
  whenHidden: NavSection
): (context: RouteSectionContext) => ActiveNavSection {
  return context => {
    const fromParam = sectionFromParam(context.from);
    if (fromParam) return fromParam;
    return context.showBuilder ? "builders" : whenHidden;
  };
}

/**
 * The main-menu entry whose plugin lists the collection at `pathname`, if
 * any. Only a plugin placed in the main menu lists its collections in its own
 * entry; one placed elsewhere leaves them to the panel of its place.
 */
function mainMenuClaim(
  pathname: string,
  standalonePlugins: RouteSectionContext["standalonePlugins"]
): ActiveNavSection | undefined {
  const owner = standalonePlugins.find(
    plugin =>
      isPlacedInMainMenu(plugin) &&
      (plugin.collections ?? []).some(name =>
        pathname.includes(`/admin/collections/${name}`)
      )
  );
  return owner === undefined
    ? undefined
    : `standalone-${pluginSlug(owner.name)}`;
}

/**
 * Which rail entry owns a collection's CONTENT url.
 *
 * A collection's URL is always `/admin/collections/<name>`, so the URL cannot
 * answer this: the same shape belongs to Collections, to Settings, to a
 * standalone plugin's own entry, or to no entry at all, depending on who owns
 * the collection and where that owner placed it. Ownership is therefore
 * consulted before the generic answer, and `from` is consulted only after — a
 * plugin that placed a collection under Settings means it, whatever rail the
 * user came from.
 */
export function collectionContentSection(
  context: RouteSectionContext
): ActiveNavSection {
  const { pathname, collections, getCollectionPlacement, standalonePlugins } =
    context;

  const claimed = mainMenuClaim(pathname, standalonePlugins);
  if (claimed !== undefined) return claimed;

  const pluginCollections = (collections ?? []).filter(c => c.admin?.isPlugin);
  const owner = pluginCollections.find(collection =>
    pathname.includes(`/admin/collections/${collection.name}`)
  );

  if (owner) {
    const placement = pluginPlace(undefined, getCollectionPlacement(owner));
    // User management is rendered inside the Settings sub-sidebar, so a
    // collection placed there highlights Settings rather than an entry of
    // its own.
    if (placement === "users" || placement === "settings") return "settings";
    if (placement === "collections") return "collections";
    if (placement === "singles") return "singles";
    // Placed nowhere, a retired place, or standalone in an entry this reader
    // is not shown: no panel lists it, so no rail entry is lit.
    return NO_RAIL_SECTION;
  }

  return sectionFromParam(context.from) ?? "collections";
}

/**
 * Which rail entry a plugin's own surface belongs to.
 *
 * Resolved once, at registration, because that is the only place all three
 * facts are in hand: what the surface declared, what its plugin declared, and
 * which slug a standalone entry would be addressed by.
 *
 * The place is the surface's own, deferring to its plugin's (`pluginPlace`),
 * so an item and a page contributed by one plugin cannot disagree about where
 * that plugin lives. A page placed nowhere, or naming no place there is (a
 * retired "plugins" from an older server included), lights no rail entry and
 * opens no panel, as the person's own account page does: there is no Plugins
 * place to fall back to, and lighting a panel that does not list the page
 * would point the reader at the wrong menu.
 */
export function pluginSurfaceSection(
  declared: string | undefined,
  pluginPlacement: string | undefined,
  slug: string
): ActiveNavSection {
  const place = pluginPlace(declared, pluginPlacement);
  switch (place) {
    case "standalone":
      return `standalone-${slug}`;
    // "users" is rendered inside the Settings sub-sidebar rather than a rail
    // entry of its own, matching how a plugin collection placed there behaves.
    case "users":
      return "settings";
    case "none":
      return NO_RAIL_SECTION;
    default:
      return place;
  }
}
