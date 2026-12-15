/**
 * What an author is told about removing a header & footer set, in one place,
 * so the guards and the API say the same thing. Sets are carried over to each
 * page's own header and footer and then removed by the carry-over itself, so
 * no person removes one: these say so.
 *
 * Imports nothing, so a browser module can read the sentences without
 * bringing any server module along.
 *
 * @module layout-removal/words
 */

/**
 * What a delete of the site's default set is told, by the default guard: the
 * one owner of that sentence, which the API says.
 */
const DEFAULT_LAYOUT_REFUSAL =
  "This is the site default header & footer, so it can't be deleted. It is removed once every page has its own header and footer.";

/** What an unpublish of the site's default set is told, by the same guard. */
const DEFAULT_LAYOUT_UNPUBLISH_REFUSAL =
  "This is the site default header & footer, so it can't be unpublished. It is removed once every page has its own header and footer.";

/** The default's refusal for a delete or an unpublish. */
export function defaultLayoutRefusal(action: "delete" | "unpublish"): string {
  return action === "delete"
    ? DEFAULT_LAYOUT_REFUSAL
    : DEFAULT_LAYOUT_UNPUBLISH_REFUSAL;
}

/** What a plain delete or unpublish of a set is told: who removes it. */
export const REMOVE_LAYOUT_REFUSAL =
  "Header & footer sets are removed once every page has its own header and footer, never one at a time.";

/** A second removal of a Layout already being removed. */
export const ALREADY_BEING_REMOVED =
  "This header & footer is already being removed.";

/**
 * A Layout edit while its removal is running: the removal holds the Layout as
 * its copy took it, and finishes or gives up within moments.
 */
export const LAYOUT_EDIT_DURING_REMOVAL =
  "This header & footer is being removed. Try again in a moment.";

/** Where a Layout a page tried to choose stands with Remove Layout. */
export type FencedLayoutState = "removing" | "unpublished" | "deleted";

/** What a page write naming a Layout behind Remove Layout's fence is told. */
export function pageLayoutRefusal(state: FencedLayoutState): string {
  switch (state) {
    case "removing":
      return "This header & footer is being removed, so pages can't choose it. Choose another header & footer.";
    case "unpublished":
      return "This header & footer was unpublished with Remove header & footer, so pages can't choose it until it is published again. Choose another header & footer.";
    case "deleted":
      return "This header & footer was deleted, so pages can't choose it. Choose another header & footer.";
  }
}
