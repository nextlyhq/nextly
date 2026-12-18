/**
 * An entry's frame: the published design the site draws it with, read the
 * way the site reads it, for the page editor to draw around the entry's own
 * design.
 *
 * One resolution, never two: the design is found by `readEntryDesign`, the
 * read the content route draws the entry's page with (its own design, else
 * the alternate it picked, else its collection's default), published only
 * and as a visitor reads it, so the editor shows exactly what the site
 * wraps the entry in. Only its title is read besides, by its id, as a
 * visitor reads it too.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/entry-frame-read
 */
import {
  readEntryDesign,
  type PageBuilderContentDirectApi,
} from "../page-content";

import type { EntryFrame } from "./entry-designs-contract";

/** The template field an author names a design by. */
const TITLE_FIELD = "title";

/**
 * The published design `entry` is drawn with on the site, in `locale` (the
 * site's default where undefined), with its title, or null where none is
 * published. The caller decides first whether the
 * person asking may read the entry: this read is a visitor's.
 */
export async function readEntryFrame(
  api: PageBuilderContentDirectApi,
  stores: { readonly templates: string; readonly picks: string },
  entry: { readonly collection: string; readonly id: string },
  locale: string | undefined
): Promise<EntryFrame | null> {
  const design = await readEntryDesign(api, stores, entry, locale);
  if (design === null) return null;
  const { items } = await api.find({
    collection: stores.templates,
    where: { id: { equals: design.id } },
    status: "published",
    overrideAccess: false,
    select: { id: true, [TITLE_FIELD]: true },
    limit: 1,
    depth: 0,
    ...(locale === undefined ? {} : { locale }),
  });
  const row = items[0] as Record<string, unknown> | undefined;
  const title = row?.[TITLE_FIELD];
  return {
    id: design.id,
    title: typeof title === "string" && title.trim() !== "" ? title : design.id,
    document: design.document,
    ...(design.own === true ? { own: true as const } : {}),
  };
}
