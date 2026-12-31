/**
 * The name the generated files give an entity's type, made from its slug: the one place both
 * generators ask, so the types file and the Zod schemas name an entity alike.
 *
 * @module domains/schema/services/type-identifiers
 */

/**
 * `slug` as a type name that is valid TypeScript, whatever the slug holds.
 *
 * Each run of characters an identifier cannot hold, and each underscore, separates words; each
 * word is written with its first letter upper and the rest lower (`blog-posts`, `blog_posts` and
 * `blog posts` are all `BlogPosts`). A name that cannot start an identifier, one starting with a
 * digit or an empty one, is prefixed with `_` (`404` is `_404`). A slug whose name compiled
 * before keeps it: only a character no identifier holds, or a leading digit, changes the name.
 */
export function typeIdentifierOf(slug: string): string {
  const name = slug
    .split(/[^\p{ID_Continue}$\u200c\u200d]+|_/u)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join("");
  return /^[\p{ID_Start}$_]/u.test(name) ? name : `_${name}`;
}
