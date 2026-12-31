/**
 * Which waiting suggestions have nothing left to wait beside: their field is no longer the
 * collection's, or their entry was deleted for good.
 *
 * An entry in the trash can come back, so its suggestions wait with it, and an entry another one's
 * deletion took along is in the trash too, under that one's record. Its history tells them apart: the
 * life of an entry deleted for good has ended, and no trash record names the deletion that ended it.
 * What can't be told is answered as still there: a collection that isn't found, and an entry whose
 * history doesn't say.
 *
 * @module domains/ai/ai-suggestions-left-behind
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { WhereCondition } from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors/nextly-error";
import { CONTENT_EVENTS_TABLE } from "../../schemas/content-events";
import { TRASH_TABLE } from "../../schemas/trash/table-name";
import { addressableFields } from "../../shared/addressable-fields";
import { collectionTableName } from "../collections/services/collection-utils";
import { idChunks } from "../trash/id-chunks";
import { idsPresent } from "../trash/put-back-references";
import { resolvedCollectionView } from "../versions/resolved-collection-view";

/** @experimental One field of one entry a suggestion waits beside. */
export interface AISuggestionPlace {
  readonly collection: string;
  readonly id: string;
  readonly field: string;
}

type Db = Pick<DrizzleAdapter, "select" | "tableExists">;

/**
 * @experimental For each of `places`, in their order, whether a suggestion waiting there has nothing
 * left to wait beside. Asked in bulk, a few reads for each collection however many places it has.
 * For a clean-up: it asks nobody's permission, and tells nothing of an entry.
 */
export async function aiSuggestionsLeftBehind(
  places: readonly AISuggestionPlace[]
): Promise<readonly boolean[]> {
  const db: Db = getService("adapter");
  const left = new Map<string, (place: AISuggestionPlace) => boolean>();
  for (const slug of new Set(places.map(({ collection }) => collection))) {
    const ids = places
      .filter(({ collection }) => collection === slug)
      .map(({ id }) => id);
    left.set(slug, await leftIn(db, slug, [...new Set(ids)]));
  }
  return places.map(place => left.get(place.collection)?.(place) ?? false);
}

/** Judges places in one collection, `ids` being the entries they name. */
async function leftIn(
  db: Db,
  slug: string,
  ids: readonly string[]
): Promise<(place: AISuggestionPlace) => boolean> {
  const found = await getService("collectionsHandler")
    .getCollection({ collectionName: slug })
    .catch((error: unknown) => {
      if (NextlyError.is(error) && error.code === "NOT_FOUND") return undefined;
      throw error;
    });
  if (!found?.success) return () => false;
  const { fields } = resolvedCollectionView(found.data);
  const names = new Set(
    addressableFields(fields).map(each => (each as { name?: unknown }).name)
  );
  const table = collectionTableName(found.data, slug);
  const present = await idsPresent(db, table, ids);
  const gone = await deletedForGood(
    db,
    slug,
    ids.filter(id => !present.has(id))
  );
  return ({ id, field }) => !names.has(field) || gone.has(id);
}

/**
 * Of `ids`, entries that aren't there, those whose life has ended and that no trash record holds. One
 * made again under its id lives another life, open as long as the trash holds it with the entry whose
 * deletion took it.
 */
async function deletedForGood(
  db: Db,
  slug: string,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0 || !(await db.tableExists(CONTENT_EVENTS_TABLE))) {
    return new Set();
  }
  const ended = await withEvent(db, slug, ids, {
    column: "endsSubject",
    op: "=",
    value: true,
  });
  const held = await inTrash(db, slug, [...ended]);
  const gone = [...ended].filter(id => !held.has(id));
  const open = await withEvent(db, slug, gone, {
    column: "endedBy",
    op: "IS NULL",
  });
  return new Set(gone.filter(id => !open.has(id)));
}

/** Of `ids`, the entries of `slug` whose history has an event that `is` so. */
async function withEvent(
  db: Db,
  slug: string,
  ids: readonly string[],
  is: WhereCondition
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const part of idChunks(ids)) {
    const rows = await db.select<{ subjectId: string }>(CONTENT_EVENTS_TABLE, {
      columns: ["subjectId"],
      distinct: true,
      where: {
        and: [
          { column: "subjectKind", op: "=", value: "collection" },
          { column: "subjectSlug", op: "=", value: slug },
          { column: "subjectId", op: "IN", value: part },
          is,
        ],
      },
    });
    for (const { subjectId } of rows) found.add(subjectId);
  }
  return found;
}

/** Of `ids`, the entries of `slug` with a trash record of their own. */
async function inTrash(
  db: Db,
  slug: string,
  ids: readonly string[]
): Promise<Set<string>> {
  const held = new Set<string>();
  if (ids.length === 0 || !(await db.tableExists(TRASH_TABLE))) return held;
  for (const part of idChunks(ids)) {
    const rows = await db.select<{ itemId: string }>(TRASH_TABLE, {
      columns: ["itemId"],
      where: {
        and: [
          { column: "kind", op: "=", value: "entry" },
          { column: "scopeSlug", op: "=", value: slug },
          { column: "itemId", op: "IN", value: part },
        ],
      },
    });
    for (const { itemId } of rows) held.add(itemId);
  }
  return held;
}
