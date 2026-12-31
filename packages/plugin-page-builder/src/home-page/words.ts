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

/** Why the admin's delete is unavailable on the homepage. */
export const HOME_PAGE_DELETE_HINT = "Set another homepage first";

/** What a choice of homepage is told on a site that serves `/` from code. */
export const HOME_IN_CODE_REFUSAL =
  "This site's homepage is served by its code, so it can't be set here.";

/** How Site settings shows the homepage on such a site. */
export const HOME_IN_CODE_LABEL = "Served by your site's code";

/** What a choice is answered with once made. */
export const HOME_PAGE_CHOSEN = "Homepage updated.";

/** What clearing the choice is answered with. */
export const HOME_PAGE_CLEARED = "The site has no homepage now.";

/** What a choice of the page that is already the homepage is answered with. */
export const HOME_PAGE_UNCHANGED = "This page is already the homepage.";

/** What a choice of a page that is not published is told. */
export const HOME_PAGE_NOT_PUBLISHED =
  "Only a published page can be the homepage. Publish it first.";

/**
 * Why a page can't be the homepage: the site's root is already the address of
 * another page of the site, such as a Single served at `/`.
 */
export const HOME_ROOT_HELD =
  "Another page of this site is already served at /, so this page can't be the homepage. Give that page another address first.";

/**
 * Why a save of the homepage is refused where it would take a language's
 * root (one added since it was chosen) that another page already holds.
 */
export const HOME_ROOT_HELD_ON_SAVE =
  "Another page of this site is already served at / in a language this page would be the homepage in. Give that page another address first, then save again.";

/** Why "Set as homepage…" is unavailable on a draft. */
export const HOME_PAGE_PUBLISH_FIRST_HINT = "Publish this page first";

/** The row action that sets a page as the homepage. */
export const SET_AS_HOMEPAGE = "Set as homepage…";

/** The badge beside the homepage's title. */
export const HOMEPAGE_BADGE = "Homepage";

/** The confirmation's title, for the page about to be the homepage. */
export function setHomepageTitle(title: string): string {
  return `Set "${title}" as the homepage?`;
}

/** The confirmation's text, naming the homepage it replaces. */
export function setHomepageText(current: string | null): string {
  return current === null
    ? "Visitors will see this page at /."
    : `This replaces the current homepage: "${current}".`;
}

/** The confirmation's action. */
export const SET_HOMEPAGE_ACTION = "Set homepage";

/** What an unpublish of the homepage asks before it is made. */
export const HOME_PAGE_UNPUBLISH_TITLE = "Unpublish the homepage?";

/** Its text: what visitors to `/` meet until the homepage is back. */
export const HOME_PAGE_UNPUBLISH_TEXT =
  "Visitors to / will see “Page not found” until you publish it again or set another homepage.";

/** Site settings: the homepage setting's label and help line. */
export const HOMEPAGE_SETTING_LABEL = "Homepage";
export const HOMEPAGE_SETTING_HELP = "The page visitors see at /.";

/**
 * Page settings: the line under the homepage's address, `/` with its
 * Homepage badge, in one sentence (the badge already says it is the
 * homepage).
 */
export function homePageAddressLine(ownAddress: string): string {
  return `${ownAddress} redirects here.`;
}

/**
 * Page settings: the label of the homepage's own address, the one stored
 * and edited, under its address as visitors reach it (`/`).
 */
export const OWN_ADDRESS_LABEL = "Own address";

/** Page settings: what the homepage's own address is kept for. */
export const OWN_ADDRESS_NOTE = "Kept for when another page is the homepage.";
