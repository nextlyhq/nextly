/**
 * What a site's value is for, as its author says it.
 *
 * Every reader of stored or imported values asks the one check here: the
 * stored record, a design token file, and a page, pattern or component file.
 * One that asked for itself would refuse a value another of them takes.
 *
 * @module style/token-purpose
 */

/**
 * What a value is for: one kind of spacing, any of them, or the width of a
 * block or a page's content. Stored in a site's data and in its exports, so a
 * word here is never renamed.
 */
export type TokenPurpose = "padding" | "margin" | "gap" | "any" | "width";

/** Each of them, held to the type so neither can be added to alone. */
const PURPOSES: Readonly<Record<TokenPurpose, true>> = {
  padding: true,
  margin: true,
  gap: true,
  any: true,
  width: true,
};

/**
 * Whether a stored value is a purpose this version knows. A newer one may
 * know more, so a reader that meets another keeps the value and leaves only
 * its purpose out.
 */
export function isTokenPurpose(value: unknown): value is TokenPurpose {
  return typeof value === "string" && Object.hasOwn(PURPOSES, value);
}
