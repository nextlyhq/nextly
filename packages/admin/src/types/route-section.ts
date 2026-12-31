import type {
  ActiveNavSection,
  NavSection,
  NoRailSection,
} from "@admin/constants/nav-sections";

import type { PluginMenuItemMeta } from "./branding";
import type { ApiCollection } from "./entities";

/**
 * The subset of a standalone plugin's metadata that section resolution reads.
 *
 * Narrower than `PluginMetadata` so a caller can supply a literal without
 * constructing fields this decision never consults.
 */
export interface StandalonePluginSummary {
  name: string;
  /** The plugin's own place: only one placed in the main menu claims its collections. */
  placement?: string;
  collections?: string[];
  /** The plugin's menu items: its entry holds a collection one of them links to. */
  menu?: readonly PluginMenuItemMeta[];
}

/**
 * Everything the active-section decision depends on.
 *
 * Placement arrives as a FUNCTION rather than as resolved values because the
 * caller memoises it over plugin metadata, and re-deriving it here would be a
 * second implementation of a question that already has one.
 */
export interface RouteSectionContext {
  pathname: string;
  /**
   * The `from` search param. Typed as the router reports it: a repeated param
   * parses to an array, which names no section and therefore falls through.
   */
  from?: string | string[];
  collections: ApiCollection[] | undefined;
  getCollectionPlacement: (collection: ApiCollection) => string | undefined;
  standalonePlugins: readonly StandalonePluginSummary[];
  showBuilder: boolean;
}

/**
 * Which rail section a route belongs to.
 *
 * A literal for the routes whose answer is fixed, and a function for the few
 * whose answer depends on data the URL does not carry — a collection's
 * placement, or which standalone plugin owns it. Both forms are DECLARATIONS
 * made by the route; neither is a guess made by the sidebar.
 *
 * The literal arm is `NavSection` rather than `ActiveNavSection` so a
 * standalone id cannot be written as a static literal. The resolver arm returns
 * the wider type, because resolving one at runtime is exactly its job. A route
 * that belongs to no rail entry declares `NO_RAIL_SECTION` instead.
 */
export type RouteSection =
  | NavSection
  | NoRailSection
  | ((context: RouteSectionContext) => ActiveNavSection);

/**
 * What a resolved route carries: either what a static route DECLARED, or the
 * entry a plugin surface was already resolved to at registration.
 *
 * Wider than `RouteSection` because a plugin page can legitimately land on a
 * standalone id, which a static declaration cannot name — that resolution
 * happens where the plugin's slug is known, and the result travels as a value.
 */
export type CarriedRouteSection = RouteSection | ActiveNavSection;
