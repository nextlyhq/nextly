/**
 * How much of a page a saved section is, in the words an author reads, and
 * which sizes may be chosen: one answer for the save dialog, the Saved
 * sections admin form and the collection's own option labels (what a list
 * or a filter shows), so none of them offers different sizes or calls one
 * by two names.
 *
 * Each stored value keeps its spelling (`element`, `group`, `section`,
 * `page`); only what is shown changes. "Section" means the Section block
 * alone, so no size is called that.
 *
 * Free of React and of the editor, so the collection's config reads it on
 * the server. The words are the builder glossary's
 * (`SAVED_SECTION_SIZE_WORDS`), which this module's test holds them to.
 *
 * @module saved-section-sizes
 */
import {
  PATTERN_GRANULARITIES,
  isInsertableGranularity,
  type PatternGranularity,
} from "./library-contract";

/**
 * Each size's name and the line under it.
 *
 * A RECORD over the closed vocabulary rather than a list beside it: a size
 * added to the contract fails to compile here until somebody writes the
 * sentence an author will read.
 */
export const SAVED_SECTION_SIZES: Readonly<
  Record<PatternGranularity, { readonly label: string; readonly hint: string }>
> = {
  element: {
    label: "One block",
    hint: "One block, styled the way you want it.",
  },
  group: {
    label: "A few blocks",
    hint: "A few blocks that belong together, like a heading and a button.",
  },
  section: {
    label: "A full-width band",
    hint: "A band across the page, like a hero.",
  },
  // Never offered: the Add panel offers a page-sized saved section nowhere.
  // Named only on a row that already holds it.
  page: {
    label: "A whole page",
    hint: "A whole page, which the Add panel doesn't offer.",
  },
};

/**
 * The sizes a saved section may be given: those the Add panel can offer
 * back. DERIVED from the question the panel asks, so a size it starts to
 * offer is offered here without a second list.
 */
export const OFFERED_SIZES: readonly PatternGranularity[] =
  PATTERN_GRANULARITIES.filter(value => isInsertableGranularity(value));

/**
 * The sizes a form shows for a row holding `current`: the offered ones, and
 * the row's own stored size where it is no longer offered, so the row opens
 * showing what it holds and saves unchanged.
 */
export function sizesShownFor(current: unknown): readonly PatternGranularity[] {
  const own = PATTERN_GRANULARITIES.find(value => value === current);
  return own === undefined || OFFERED_SIZES.includes(own)
    ? OFFERED_SIZES
    : [...OFFERED_SIZES, own];
}
