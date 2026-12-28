/**
 * The size a page of entries is held to. An entry can hold a whole article, so a page of 20 can be
 * far more than a terminal, or an agent's context, takes. A page over the size is read again with
 * fewer entries, so it holds whole ones and its cursor goes on right after them.
 *
 * @module operations/core/content/page-cap
 * @experimental
 */
import type { ContentItem } from "./input";

/** The most bytes a page's entries take, as JSON in UTF-8: 64 KB. */
export const PAGE_BYTES = 65_536;

/**
 * How many of `items`, whole and from the first, take at most `most` bytes as JSON: all of them
 * where the page fits. Never fewer than one, however large that one is, since a page with none
 * could not be gone past.
 */
export function howManyFit(
  items: readonly ContentItem[],
  most: number = PAGE_BYTES
): number {
  let bytes = 0;
  for (const [at, item] of items.entries()) {
    bytes += Buffer.byteLength(JSON.stringify(item), "utf8");
    if (at > 0 && bytes > most) return at;
  }
  return items.length;
}
