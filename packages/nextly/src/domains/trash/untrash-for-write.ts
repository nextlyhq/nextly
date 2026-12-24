/**
 * An entry a write brings back under its id, taken out of the trash by that
 * write.
 *
 * The restore write keeps an entry's id. Its entry has no row under that id
 * while it is in the trash, so the write puts it back as an entry new to the
 * collection, and the trash would still hold a record of the same id: the
 * entry live and listed as deleted at once, and the record's own restore
 * refused as an id taken. So the write finds the id's records first, locking
 * them before it locks the entry's row (the order the trash's own restore
 * takes, so neither waits on the other in turn), and once its rows are
 * written takes them out in its own transaction, recorded as the trash's own
 * restore records it: the life the deletion ended goes on.
 *
 * A record whose deletion took other entries with it is never taken out this
 * way: removing it would drop their kept copies without the emptying of their
 * collections being judged. The write is refused instead, naming no other
 * collection, until the record is restored from the trash or emptied.
 *
 * @module domains/trash/untrash-for-write
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors";
import { TRASH_TABLE, type TrashedEntry } from "../../schemas/trash";
import { reopenEndedLife } from "../content-events/reopen-life";

import { whereOf } from "./trash-records";

/** An entry a write brings back under its id, as the trash finds its records. */
export interface ItemBackByWrite {
  /** Its collection's slug now. */
  collection: string;
  /** Its collection's registry id now, where it has one. */
  collectionId?: string;
  itemId: string;
}

/**
 * The item a write of the entry `itemId` of the collection `slug` brings
 * back, its collection's registry row as the collection service reads it: its
 * registry id read as the delete's move to the trash reads it.
 */
export function itemBackByWrite(
  slug: string,
  registry: unknown,
  itemId: string
): ItemBackByWrite {
  const registryId =
    typeof registry === "object" && registry !== null
      ? (registry as { id?: unknown }).id
      : undefined;
  return {
    collection: slug,
    ...(typeof registryId === "string" ? { collectionId: registryId } : {}),
    itemId,
  };
}

/** The records of that entry the write found and locked. */
export interface TrashedForWrite {
  item: ItemBackByWrite;
  /** By `id`, the order they were locked in. */
  records: { id: string; deletedEventId: string | null }[];
  /** Whether any record's deletion took other entries with it. */
  tookOthers: boolean;
}

/**
 * The refusal of a write whose id is in the trash with other entries its
 * deletion took: the issue code a refused restore write names.
 */
export const IN_TRASH_WITH_OTHERS = "IN_TRASH_WITH_OTHERS";

/** A record's stored rows, which SQLite keeps as text. */
function storedOf(value: unknown): Partial<TrashedEntry> | null {
  return (
    typeof value === "string" ? JSON.parse(value) : value
  ) as Partial<TrashedEntry> | null;
}

/**
 * Locks and reads, on `tx`, every trash record of `item`: an entry's, of its
 * collection's slug and its id, and of its registry id where the record keeps
 * one (a record kept without one is judged by its slug alone, as a list
 * judges it). Ids are compared as the database compares them, as the entry's
 * table compares its own. Undefined where there is none, and where the trash
 * table is not in the database yet (asked first: a statement against a table
 * not there would abort the transaction on PostgreSQL).
 */
export async function findTrashedForWrite(
  tx: TransactionContext,
  adapter: Pick<DrizzleAdapter, "tableExistsThrough">,
  item: ItemBackByWrite
): Promise<TrashedForWrite | undefined> {
  if (!(await adapter.tableExistsThrough(tx, TRASH_TABLE))) return undefined;
  const selected = whereOf({
    collections: [item.collection],
    ...(item.collectionId === undefined
      ? {}
      : { collectionIds: [item.collectionId] }),
    itemIds: [item.itemId],
  });
  const rows = await tx.select<{
    id: string;
    deletedEventId: string | null;
    stored: unknown;
  }>(TRASH_TABLE, {
    // The stored rows are read only to tell whether the deletion took others:
    // one entry's records are a handful.
    columns: ["id", "deletedEventId", "stored"],
    where: {
      and: [
        { column: "kind", op: "=", value: "entry" },
        ...(selected === undefined ? [] : [selected]),
      ],
    },
    // Locked in `id` order, the order an emptying and the daily clean-up
    // remove records in, so neither takes one entry's records in an order
    // that crosses this write's. On MySQL it is also the order the lookup by
    // slug and id scans, and so locks, them in.
    orderBy: [{ column: "id", direction: "asc" }],
    forUpdate: true,
  });
  if (rows.length === 0) return undefined;
  return {
    item,
    records: rows.map(row => ({
      id: String(row.id),
      deletedEventId: row.deletedEventId ?? null,
    })),
    tookOthers: rows.some(
      row => (storedOf(row.stored)?.deletedWith?.length ?? 0) > 0
    ),
  };
}

/**
 * Refuses a write over `found` where a record's deletion took other entries
 * with it, as a validation error whose one issue, on `id`, is
 * {@link IN_TRASH_WITH_OTHERS}: the refused write turns it into its answer.
 * The message names no other collection, which the writer may not read.
 */
export function refuseWriteOverOthers(
  found: TrashedForWrite | undefined
): void {
  if (found?.tookOthers !== true) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "id",
        code: IN_TRASH_WITH_OTHERS,
        message:
          "This entry is in the trash with other entries its deletion took with it. Restore it from the trash, or empty it from the trash, before writing it again.",
      },
    ],
    logContext: {
      reason: "restore-write-in-trash-with-others",
      collection: found.item.collection,
      itemId: found.item.itemId,
    },
  });
}

/**
 * Takes the item `found` out of the trash on `tx`, as an untrash: each of its
 * records is removed, and the life the latest deletion ended goes on
 * (`reopenEndedLife`). The latest is told by the deletion events' own ids,
 * which are time-ordered and are what history orders events by: two records
 * trashed within one second share a `trashedAt` where it is kept to the
 * second. An older record's life stays ended, by its own deletion, so
 * retention applies to it again; a record kept before deletions were named
 * reopens nothing. Nothing is done where nothing was found. Its caller
 * records the restore in the entry's history, once the life is open again,
 * and calls this only once its write has succeeded, in the same transaction.
 */
export async function untrashForWrite(
  tx: TransactionContext,
  found: TrashedForWrite | undefined
): Promise<void> {
  if (found === undefined) return;
  for (const record of found.records) {
    await tx.delete(TRASH_TABLE, {
      and: [{ column: "id", op: "=", value: record.id }],
    });
  }
  const latest = found.records
    .flatMap(record =>
      record.deletedEventId === null ? [] : [record.deletedEventId]
    )
    .sort()
    .at(-1);
  if (latest !== undefined) await reopenEndedLife(tx, latest);
}
