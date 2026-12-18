/**
 * ⌘K's "Recently visited": the entries and Singles the person opened last,
 * listed while the box is empty, each by its title with where it lives beside
 * it, opening where every other link to it opens.
 */
import {
  type RecentItem,
  recentItemHref,
} from "@admin/hooks/queries/useRecentItems";
import type { DocumentAddressOf } from "@admin/lib/navigation/useDocumentAddress";

import type { PaletteLinkRow } from "./palette-results";

/** How many of the person's items ⌘K lists: enough to fill its empty box. */
export const RECENTLY_VISITED_IN_PALETTE = 5;

/** A row's id, unique across every group, for the item it names. */
export function recentRowId(item: RecentItem): string {
  return `recent:${item.targetType}:${item.targetSlug}:${item.entryId}`;
}

/**
 * The person's items as the palette's rows, in the server's order. Each
 * row's value holds its id as well as its title, so two items of one title
 * stay two rows. Beside each, where it lives: its collection's name, or
 * "Single".
 */
export function recentlyVisitedRows(
  items: readonly RecentItem[],
  addressOf: DocumentAddressOf,
  collectionLabel: (slug: string) => string | undefined
): PaletteLinkRow[] {
  return items.map(item => {
    const id = recentRowId(item);
    const hint =
      item.targetType === "single"
        ? "Single"
        : collectionLabel(item.targetSlug);
    return {
      id,
      label: item.title,
      value: `${item.title} ${id}`,
      href: recentItemHref(item, addressOf),
      ...(hint === undefined ? {} : { hint }),
    };
  });
}
