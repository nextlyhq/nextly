/**
 * Names the placement fixtures and their browser spec share: the two plugins'
 * admin slugs, their pages, the components that draw them and the
 * permissions that guard them.
 *
 * @module plugins/placement-fixture/constants
 */

/** The plugin that names a place for each of its items. */
export const PLACED_SLUG = "placement-fixture";
/** The plugin a site's override puts in the retired Plugins place. */
export const UNPLACED_SLUG = "placement-fixture-unplaced";

/** Opens its main page; the built-in Admin and Editor roles hold it. */
export const READ_PERMISSION = "read-placement-fixture";
/** Opens its settings page; only the built-in Admin role holds it. */
export const MANAGE_PERMISSION = "manage-placement-fixture";

/** The placed plugin's pages, by path, and the place each is given. */
export const PLACED_PAGES = {
  main: "main",
  guide: "guide",
  settings: "settings",
  inCollections: "in-collections",
  inSingles: "in-singles",
  inUsers: "in-users",
} as const;

/**
 * The unplaced plugin's pages: a hub, a page reached only from it, and a page
 * drawn on its own, outside the admin's frame, and one nobody may frame, at the
 * address kept for such pages.
 */
export const UNPLACED_PAGES = {
  hub: "hub",
  hidden: "hidden",
  solo: "solo",
  unframed: "unframed",
} as const;

/** The admin address of one of a plugin's pages. */
export function pageHref(slug: string, path: string): string {
  return `/admin/plugins/${slug}/${path}`;
}

/** The registry names of the components that draw the pages. */
export const COMPONENTS = {
  page: "playground/placement-fixture#Page",
  hub: "playground/placement-fixture#Hub",
  solo: "playground/placement-fixture#Solo",
} as const;
