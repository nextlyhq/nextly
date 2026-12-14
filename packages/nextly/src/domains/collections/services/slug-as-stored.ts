/**
 * A slug as a collection stores it, the one rule for core's own writes and
 * for a plugin that says where an entry will land before it is written.
 *
 * @module domains/collections/services/slug-as-stored
 */
import { collectionDbOptions } from "./collection-id";
import {
  generateSlug,
  normalizeSlugPath,
  slugLengthProblem,
} from "./collection-utils";

/**
 * `value` as `collection` stores a slug: one segment, normalised by
 * {@link generateSlug}, so a `/` is dropped; or, where the collection's
 * `db.slugPaths` is on, a path of several, each normalised alike
 * ({@link normalizeSlugPath}), with the reason where it can't be one. Either
 * way by the letters the collection's addresses keep (`db.slugLetters`):
 * every script's by default, `a` to `z` where it is set to `"latin"`.
 */
export function slugAsStored(
  collection: string,
  value: string
): { readonly slug: string } | { readonly problem: string } {
  const options = collectionDbOptions(collection);
  const letters = options.slugLetters === "latin" ? "latin" : "any";
  if (options.slugPaths !== true) {
    // Refused past the column, as a path is, rather than cut.
    const slug = generateSlug(value, letters);
    return slugLengthProblem(slug) ?? { slug };
  }
  return normalizeSlugPath(value, letters);
}
