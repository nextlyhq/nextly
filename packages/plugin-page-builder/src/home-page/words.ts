/**
 * What an author is told about the site's homepage, in one place, so the
 * route, the guards and the admin say the same thing.
 *
 * Imports nothing, so the admin can read the sentences without bringing any
 * server module into the browser.
 *
 * @module home-page/words
 */

/** What a delete of the homepage is told, whichever way it is made. */
export const HOME_PAGE_DELETE_REFUSAL =
  "This is the homepage. Set another homepage first.";

/** What a choice of homepage is told on a site that serves `/` from code. */
export const HOME_IN_CODE_REFUSAL =
  "This site's homepage is served by its code, so it can't be set here.";

/** What a choice is answered with once made. */
export const HOME_PAGE_CHOSEN = "Homepage updated.";

/** What clearing the choice is answered with. */
export const HOME_PAGE_CLEARED = "The site has no homepage now.";

/** What a choice of the page that is already the homepage is answered with. */
export const HOME_PAGE_UNCHANGED = "This page is already the homepage.";

/** What a choice of a page that is not published is told. */
export const HOME_PAGE_NOT_PUBLISHED =
  "Only a published page can be the homepage. Publish it first.";
