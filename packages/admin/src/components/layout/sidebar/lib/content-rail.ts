/**
 * The rail's Content item and the two sections it stands for.
 *
 * Routes still belong to `collections` or `singles`, the sections the route
 * registry declares, and the panel lists both, each under its heading. Only
 * the rail folds them into one item, so this is the one place that says which
 * sections that item covers: the rail's selected state, its visibility and the
 * panel's open state all read it rather than listing the two sections again.
 */

/** The rail id of the Content item. */
export const CONTENT_RAIL_ID = "content";

/** The sections the Content item covers, in the order the panel lists them. */
const CONTENT_SECTIONS = ["collections", "singles"] as const;

export type ContentSection = (typeof CONTENT_SECTIONS)[number];

/** Whether a section is one of the Content item's. */
export function isContentSection(section: string): section is ContentSection {
  return (CONTENT_SECTIONS as readonly string[]).includes(section);
}

/** The rail item a section is shown under: Content for both content sections. */
export function railItemOf(section: string): string {
  return isContentSection(section) ? CONTENT_RAIL_ID : section;
}

/**
 * The section selecting the Content item opens.
 *
 * Selecting it opens the panel (and, where the item is a link, where a click
 * on Content lands). Already in a content section the reader can see, it
 * stays there; otherwise it opens the first kind the reader may read, so a
 * reader of Singles alone is never shown a section they cannot open.
 */
export function contentSectionToOpen(
  current: string,
  available: Readonly<Record<ContentSection, boolean>>
): ContentSection {
  if (isContentSection(current) && available[current]) return current;
  return available.collections ? "collections" : "singles";
}

/**
 * The section the sidebar shows for a selection: a content section is read
 * against what the reader can see now, so one chosen before the lists settled
 * (Collections, while a Singles-only reader's collections were still loading)
 * gives way to the kind there is. Any other section shows as selected.
 */
export function sectionShown<S extends string>(
  selected: S,
  available: Readonly<Record<ContentSection, boolean>>
): S | ContentSection {
  return isContentSection(selected)
    ? contentSectionToOpen(selected, available)
    : selected;
}

/**
 * The rail ids the panel reads to decide whether it is open: the Content item
 * expanded into whichever of its sections the reader can see, since the panel
 * shows a section, not the item.
 */
export function panelSectionIds(
  railIds: readonly string[],
  available: Readonly<Record<ContentSection, boolean>>
): string[] {
  return railIds.flatMap(id =>
    id === CONTENT_RAIL_ID ? CONTENT_SECTIONS.filter(s => available[s]) : [id]
  );
}
