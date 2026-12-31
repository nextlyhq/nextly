/**
 * The `siteHomePage` option, checked where it is given: who decides what the
 * site serves at `/`.
 *
 * @module home-page/option
 */

/**
 * Who decides what the site serves at `/`: `"pages"`, an author choosing one
 * of the site's pages as its home page, or `"code"`, the site's own route
 * file for `/`.
 */
export type SiteHomePage = "pages" | "code";

/** What a site that says nothing gets. */
const DEFAULT_SITE_HOME_PAGE: SiteHomePage = "pages";

/**
 * Who decides what the site serves at `/`, or a refusal naming the option
 * and both values.
 *
 * Checked at boot rather than trusted: a config written in JavaScript can
 * pass anything, and a typo read as the default would offer authors a home
 * page choice that a site drawing `/` in code never serves.
 */
export function siteHomePageOption(value: unknown): SiteHomePage {
  if (value === undefined) return DEFAULT_SITE_HOME_PAGE;
  if (value === "pages" || value === "code") return value;
  throw new Error(
    `[page-builder] siteHomePage must be "pages" or "code" (got ${JSON.stringify(value)})`
  );
}
