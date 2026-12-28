/**
 * The size a page of entries is held to. An entry can hold a whole article, so a page of 20 can be
 * far more than a terminal, or an agent's context, takes; the page is cut after a whole entry, and
 * the cursor goes on from the first one left out.
 *
 * @module operations/core/content/page-cap
 * @experimental
 */
import type { ContentItem } from "./input";

/** The most bytes a page's entries take, as JSON in UTF-8: 64 KB. */
export const PAGE_BYTES = 65_536;

/**
 * `items` from the first, whole, while their JSON fits in `most` bytes. The first is always kept,
 * however large: a page with none could never be gone past.
 */
export function withinBytes(
  items: readonly ContentItem[],
  most: number = PAGE_BYTES
): ContentItem[] {
  const kept: ContentItem[] = [];
  let bytes = 0;
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item), "utf8");
    if (kept.length > 0 && bytes > most) break;
    kept.push(item);
  }
  return kept;
}
