/**
 * What the reads behind the libraries' admin lists answer: how many pages use
 * each component and how many entries each collection template draws (the
 * lists' "Used on" column), and which components are the site's default
 * header and footer (the Components list's "Site default" mark).
 *
 * FREE OF RUNTIME IMPORTS, so the admin's bundle reads the shapes without the
 * routes' server reads, as `library-contract.ts` is for the same reason.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 * @module library-lists-contract
 */

/** Where the Components list reads how many pages use its rows. */
export const COMPONENT_USED_ON_ROUTE_PATH = "/components/used-on";

/** The query parameter naming the components asked about, comma-separated. */
export const USED_ON_IDS_PARAM = "ids";

/**
 * The most components one read is asked about: a list's longest page. Each is
 * counted on its own, so a read asking for more is refused rather than left
 * to run for every component on the site.
 */
export const USED_ON_MAX_IDS = 100;

/**
 * How many pages draw one component: placed on them, inside another
 * component they place, or as their header or footer, the site's default
 * included. `floor` says the count stopped at a bound, so there may be more:
 * said as "at least".
 */
export interface ComponentUsedOn {
  readonly pages: number;
  readonly floor: boolean;
}

/**
 * Each component asked about that the caller may read, by id, with its
 * count. A component the caller may not read, or one that could not be
 * counted, is absent: the list then says nothing for it rather than a number
 * nobody counted.
 */
export type ComponentUsedOnResponse = Readonly<
  Record<string, ComponentUsedOn>
>;

/** Where the Collection templates list reads how many entries each draws. */
export const TEMPLATE_USES_ROUTE_PATH = "/templates/used-on";

/**
 * Each collection template the caller may read, by id, with how many entries
 * it draws: for a collection's default, its entries less those with a design
 * of their own and those that picked a published alternate; for an
 * alternate, the entries that picked it. An entry's own design is absent.
 */
export type TemplateUsesResponse = Readonly<
  Record<string, { readonly entries: number }>
>;

/**
 * Where the Components list reads which components are the site's default
 * header and footer, under the read of components rather than the site's
 * settings permission, so every reader of the list sees the mark.
 */
export const SITE_DEFAULTS_ROUTE_PATH = "/site/parts/defaults";

/**
 * The site's default header and footer, each by the component's id, or null
 * where the part is None, never chosen, drawn by the site's code, or names a
 * component the caller may not read. Nothing else of the site's settings.
 */
export interface SiteDefaultsRead {
  readonly header: string | null;
  readonly footer: string | null;
}
