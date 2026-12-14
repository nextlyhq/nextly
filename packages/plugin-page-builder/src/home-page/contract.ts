/**
 * What the homepage route reads and writes, shared by the route and the
 * admin, so the two cannot disagree on a field's name.
 *
 * Imports nothing, so the admin can read it without bringing any server
 * module into the browser.
 *
 * @module home-page/contract
 */

/** Where the route answers, under the plugin's namespace. */
export const HOME_PAGE_ROUTE_PATH = "/home-page";

/**
 * Where the admin asks why a page's Delete can't run, and what the question
 * before its Unpublish says (`views.pages.actionHolds`).
 */
export const HOME_PAGE_HOLDS_PATH = "/home-page/holds";

/** Who decides what `/` serves: an author (`pages`) or the site's code. */
export type HomePageMode = "pages" | "code";

/** The homepage as the admin shows it. */
export interface HomePageSummary {
  /** The Pages collection's slug, as the host named it. */
  readonly collection: string;
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly status: string;
}

/** What GET answers. */
export interface HomePageRead {
  /** The page `/` serves, or null when none is set. */
  readonly page: HomePageSummary | null;
  readonly mode: HomePageMode;
  /**
   * The collection the homepage is chosen from, the plugin's own Pages as
   * the host named it: a surface listing other collections' entries offers
   * the choice on this one's alone.
   */
  readonly pages: string;
  /**
   * The page asked about (`?candidate=<id>`), for a surface asking whether
   * one page may be set as the homepage; null where it is not found.
   */
  readonly candidate?: HomePageSummary | null;
}

/** The query parameter naming the page a GET also asks about. */
export const HOME_PAGE_CANDIDATE_PARAM = "candidate";

/** What POST is sent: the page to set as the homepage, or null for none. */
export interface SetHomePageRequest {
  readonly page: string | null;
}

/** What POST answers, inside the mutation envelope's `item`. */
export interface HomePageChosen {
  readonly page: string | null;
  readonly previous: string | null;
}
