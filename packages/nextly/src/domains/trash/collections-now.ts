/**
 * The collection a trashed entry, or an entry its deletion took with it, is
 * in now: found by the registry id it kept, so a rename since the delete is
 * followed, and by its slug where it kept none. A restore, an emptying and the
 * daily clean-up all ask here, so none of them can find another collection
 * than the others do.
 *
 * @module domains/trash/collections-now
 */
import { getService } from "../../di/service-access";
import { collectionTableName } from "../collections/services/collection-utils";

import type { RestoreCollection } from "./restore-types";
import type { CollectionNow, DeletedWithEntry } from "./trash-records";

/**
 * The collection as a restore reads it now, with its slug now: by its
 * registry `id` where one is given, so a rename since the delete still finds
 * it, and by `slug` otherwise; undefined where gone.
 */
export async function collectionOf(
  slug: string,
  id?: string
): Promise<(RestoreCollection & { slug: string }) | undefined> {
  const registry = getService("collectionRegistryService");
  const record =
    id === undefined
      ? await registry.getCollectionBySlug(slug)
      : ((await registry.getAllCollections()).find(found => found.id === id) ??
        null);
  if (record === null) return undefined;
  return {
    slug: record.slug,
    tableName: collectionTableName(record, record.slug),
    fields: record.fields ?? [],
    lifecycle: record.status === true,
    id: record.id,
  };
}

/**
 * The collection each of `members` is in now, by the registry id it kept
 * (a rename since is followed): its slug and its table now, each collection
 * looked up once however many of its entries there are; undefined for one
 * gone since.
 */
export async function collectionsNowOf(
  members: readonly DeletedWithEntry[]
): Promise<Map<DeletedWithEntry, CollectionNow | undefined>> {
  const found = new Map<string, CollectionNow | undefined>();
  const now = new Map<DeletedWithEntry, CollectionNow | undefined>();
  for (const member of members) {
    const key = `${member.collectionId ?? ""}\u0000${member.collection}`;
    if (!found.has(key)) {
      const collection = await collectionOf(
        member.collection,
        member.collectionId
      );
      found.set(
        key,
        collection === undefined
          ? undefined
          : { slug: collection.slug, tableName: collection.tableName }
      );
    }
    now.set(member, found.get(key));
  }
  return now;
}
