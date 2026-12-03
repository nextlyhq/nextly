/**
 * The publish question's section, fetched when first drawn or waited for: in
 * a module of its own, so the companion that waits for it and the part that
 * draws it ask for the same code through one function.
 *
 * @module admin/publish-offer-section-load
 */

/** The section's module, fetched once. */
export const loadSection = (): Promise<
  typeof import("./publish-offer-section")
> => import("./publish-offer-section");
