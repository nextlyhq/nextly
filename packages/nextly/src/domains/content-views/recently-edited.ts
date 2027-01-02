/**
 * The Recently edited View: the entries and Singles the reader may read,
 * most recently saved first, by anyone, each with who saved it and when.
 *
 * Read from the trail's latest save per document (`getRecentEdits`), the
 * read the dashboard's Continue card makes, with each save's document
 * authorized as the reader there and its heading read now as the reader in
 * the language it was saved in (`readableHeadings`): a document they may not
 * read now, one deleted, and a type their Content menu does not list are
 * left out. Paged by the trail's own position (`before`), so a document
 * shown on one page is never shown again on the next.
 *
 * @module domains/content-views/recently-edited
 * @experimental
 */

import { z } from "zod";

import { getService } from "../../di/service-access";
import { readActivitySubjects } from "../../services/dashboard/activity-subjects";
import {
  bootedHeadingRegistries,
  headingKey,
  readableHeadings,
  type DocumentRef,
} from "../../services/dashboard/readable-headings";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { resolveReadableResources } from "../../services/dashboard/resolve-readable-resources";

import {
  changerOf,
  decodePosition,
  encodePosition,
  type ContentViewPage,
  type ContentViewRow,
  type ViewTypes,
} from "./view-rows";

/** The trail's position, as `getRecentEdits` hands it back as `next`. */
const editPosition = z.object({
  createdAt: z.string().datetime(),
  id: z.string().min(1).max(255),
});

/**
 * One page of the documents most recently saved, newest first, after
 * `before` when it is given.
 *
 * @experimental
 */
export async function recentlyEditedPage(
  caller: ReadCaller,
  types: ViewTypes,
  options: { limit: number; before?: string }
): Promise<ContentViewPage> {
  const before =
    options.before === undefined
      ? undefined
      : decodePosition(options.before, editPosition);
  const subjects = await readActivitySubjects();
  const { edits, next } = await getService("activityLogService").getRecentEdits(
    {
      limit: options.limit,
      scope: await resolveReadableResources(caller),
      caller,
      ...subjects,
      // The View's own types, asked of the trail's read, so a page holds
      // `limit` documents of them and never comes back short for saves of
      // types the menu does not list (a form's submissions).
      among: { collections: types.collections, singles: types.singles },
      ...(before ? { before } : {}),
    }
  );
  const refs: DocumentRef[] = edits.map(edit => ({
    kind: edit.subjectKind === "single" ? "single" : "collection",
    slug: edit.collection,
    entryId: edit.subjectKind === "single" ? "" : (edit.entryId ?? ""),
    locale: edit.locale,
  }));
  const headings = await readableHeadings(
    refs,
    caller,
    bootedHeadingRegistries()
  );
  const rows: ContentViewRow[] = edits.flatMap((edit, index) => {
    const ref = refs[index];
    const heading = headings.get(headingKey(ref));
    if (heading === undefined) return [];
    return [
      {
        kind: ref.kind,
        slug: ref.slug,
        entryId: ref.entryId,
        locale: edit.locale,
        title: heading.title,
        ...(heading.status === undefined ? {} : { status: heading.status }),
        at: new Date(edit.createdAt).toISOString(),
        by: changerOf(edit),
      },
    ];
  });
  return { rows, ...(next ? { next: encodePosition(next) } : {}) };
}
