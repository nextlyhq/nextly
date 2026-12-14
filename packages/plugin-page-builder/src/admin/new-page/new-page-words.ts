/**
 * What the New page dialog says, in one place, so its words read the same
 * from the Pages list and from the builder.
 *
 * @module admin/new-page/new-page-words
 */
import { inSentence } from "../entry-designs-client";

/**
 * The dialog asks for a title alone. The page URL is made from it and shown
 * as a hint, "Page URL: /black-friday · change it any time in Page
 * settings", named as the page editor names the address and the panel that
 * changes it; the button names what it makes.
 */
export const NEW_PAGE_WORDS = {
  title: "Title",
  titleNeeded: "Give the page a title to create it.",
  pageUrl: "Page URL",
  changeLater: "change it any time in Page settings",
  /** Said only where a new page is published at once: it has no draft. */
  visibleAtOnce: "Visitors can see it as soon as it is created.",
  cancel: "Cancel",
  createPage: "Create page",
  creating: "Creating…",
  alsoNeeded: "This page also needs:",
  openForm: "Open the form",
  save: "Save",
  discard: "Discard",
  keepEditing: "Keep editing",
} as const;

/** The dialog's title: "New page", the collection's name in a sentence. */
export function newPageTitle(singular: string): string {
  return `New ${inSentence(singular)}`;
}

/** The hint under Title: the page URL a page made now would get. */
export function pageUrlHint(path: string): string {
  return `${NEW_PAGE_WORDS.pageUrl}: ${path} · ${NEW_PAGE_WORDS.changeLater}`;
}

/**
 * Said beside the address where the title leaves nothing to make it from,
 * naming the address the page will get (`/page`, or `/page-2` where that
 * is taken).
 */
export function fallbackWords(path: string): string {
  return `This page will use ${path}. You can edit the address.`;
}

/** Said under the hint where the URL made from the title is in use. */
export function movedOnWords(wanted: string, slug: string): string {
  return `${wanted} is in use, so this page gets ${slug}.`;
}

/** The question asked before making a page while the one on screen is unsaved. */
export function saveFirstQuestion(title: string): string {
  return `Save changes to ${title} first?`;
}

/** What the ask says under its question. */
export const SAVE_FIRST_DETAIL =
  "The new page opens once this one is saved or its changes are discarded.";

/** A field's name for a person, from its path: `seoTitle` → "Seo title". */
export function fieldWords(path: string): string {
  const last = path.split(".").pop() ?? path;
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words === "" ? path : words[0]?.toUpperCase() + words.slice(1);
}
