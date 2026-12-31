/**
 * The publish question's section, fetched when first drawn or waited for: in
 * a module of its own, so the companion that waits for it and the part that
 * draws it ask for the same code through one function.
 *
 * @module admin/publish-offer-section-load
 */

import type * as Section from "./publish-offer-section";

/** The section's module, fetched once. */
export const loadSection = (): Promise<typeof Section> =>
  import("./publish-offer-section");
