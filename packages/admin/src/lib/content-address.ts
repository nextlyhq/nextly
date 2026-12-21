/**
 * Content's address from a Single, and the Single or collection a page is
 * open on.
 *
 * Kept apart from the sidebar's landing rules, importing nothing but the
 * routes: what sends a person's preferences reads a Single's page from here,
 * and is loaded lazily, with the first change, so it waits on as little as it
 * can.
 */

import { ROUTES } from "@admin/constants/routes";

/**
 * Content's address for someone leaving the Single `slug`: Content then opens
 * the next place to read rather than that Single, which may be the kept last
 * list. Every way from a Single to Content (its back link, its trail and the
 * panel's title) uses it, so none of them leads back to the Single being left.
 */
export function contentLeaving(slug: string): string {
  return `${ROUTES.CONTENT}?leaving=${encodeURIComponent(slug)}`;
}

// A Single's page: its form, or one of its own views (the Page Builder for a
// Homepage), spelled from the Single's route with a slug as the admin spells one.
const SINGLE_PAGE = new RegExp(
  `^${ROUTES.SINGLE_EDIT.replace("[slug]", "([A-Za-z0-9_-]+)")}(?:/[A-Za-z0-9_-]+)?/?$`
);

/** The Single a path is open on, in its form or one of its own views, or null. */
export function singleOnPath(path: string): string | null {
  return SINGLE_PAGE.exec(path)?.[1] ?? null;
}

// A collection's page: its list, its create form, or any page of a document.
const COLLECTION_PAGE = new RegExp(
  `^${ROUTES.COLLECTION_ENTRIES.replace("[slug]", "([^/?#]+)")}(?:[/?#]|$)`
);

/** The collection an address is open on, in its list or any page under it, or null. */
export function collectionOnPath(path: string): string | null {
  return COLLECTION_PAGE.exec(path)?.[1] ?? null;
}

/**
 * Content's address from the page at `path`: one naming the Single it is open
 * on as the one being left, or Content's own elsewhere.
 */
export function contentAddressFrom(path: string): string {
  const single = singleOnPath(path);
  return single === null ? ROUTES.CONTENT : contentLeaving(single);
}
