/**
 * Reading and removing the trash's records.
 *
 * A record leaves the trash for good when it is emptied or when its purge
 * date passes. The item's history ended at its delete, as a delete's always
 * did; while the item is in the trash, retention keeps that history whatever
 * the activity log's window, and once it leaves, the window applies again.
 * The history of each entry its deletion took stays open while it is in the
 * trash, and ends when the record leaves for good (`endMemberLives`).
 *
 * @module domains/trash/trash-records
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import { SYSTEM_ACTOR } from "../../auth/request-actor";
import {
  TRASH_TABLE,
  type DeletedWithMember,
  type TrashedEntry,
  type TrashKind,
} from "../../schemas/trash";
import { systemRunTargetFor, type SystemRunTarget } from "../audit/system-run";

import { collectionsNowOf } from "./collections-now";
import { endMemberLives } from "./end-member-lives";
import { recordPurged } from "./trash-removal-activity";

/** One trash record, its stored rows parsed. */
export interface TrashRecord {
  id: string;
  kind: TrashKind;
  scopeSlug: string;
  itemId: string;
  label: string | null;
  stored: TrashedEntry;
  trashedByKind: string | null;
  trashedById: string | null;
  trashedByName: string | null;
  /** The history event that recorded the entry's deletion, where recorded. */
  deletedEventId: string | null;
  trashedAt: Date;
  purgeAt: Date;
}

/**
 * A record as a list shows it: everything but its stored rows. `deletedWith` is how many other
 * entries its deletion took with it, which go for good with it, of the collections the caller may
 * read; `deletedWithMore` that it took others besides, of collections they may not. Both are set
 * where an answer is asked for before an emptying, and absent elsewhere.
 */
export type TrashListItem = Omit<TrashRecord, "stored"> & {
  deletedWith?: number;
  deletedWithMore?: true;
};

/** An entry a record's deletion took with it, as who may act on it is judged: where it is. */
export type DeletedWithEntry = Pick<
  DeletedWithMember,
  "collection" | "collectionId" | "entryId"
>;

/** The collection an entry a deletion took is in now: its slug and its table now. */
export interface CollectionNow {
  slug: string;
  tableName: string;
}

/**
 * What the records a removal takes took with them at their deletion, and
 * where those entries' collections are now.
 */
export interface RemovedMembers {
  /** What each record's deletion took with it, by record id (`deletedWithOf`). */
  deletedWith: ReadonlyMap<string, readonly DeletedWithEntry[]>;
  /** The collection each of those entries is in now; none where it is gone. */
  collectionsNow: ReadonlyMap<DeletedWithEntry, CollectionNow | undefined>;
}

/** No entry taken: what a batch whose members were not asked for is handed. */
const NO_MEMBERS: RemovedMembers = {
  deletedWith: new Map(),
  collectionsNow: new Map(),
};

/** How many records one read of their stored rows takes. */
const MEMBERS_CHUNK = 100;

/**
 * The entries each record of `ids` keeps beside its own, taken with it by its deletion
 * (`TrashedEntry.deletedWith`), each by its collection and id: read from the stored rows, in
 * chunks, only for the records named. A record keeping none is left out.
 */
export async function deletedWithOf(
  db: Pick<DrizzleAdapter, "select">,
  ids: readonly string[]
): Promise<Map<string, DeletedWithEntry[]>> {
  const members = new Map<string, DeletedWithEntry[]>();
  for (let start = 0; start < ids.length; start += MEMBERS_CHUNK) {
    const rows = await db.select<{ id: string; stored: unknown }>(TRASH_TABLE, {
      columns: ["id", "stored"],
      where: {
        and: [
          {
            column: "id",
            op: "IN",
            value: ids.slice(start, start + MEMBERS_CHUNK),
          },
        ],
      },
    });
    for (const row of rows) {
      const stored = (
        typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
      ) as Partial<TrashedEntry> | null;
      const kept = (stored?.deletedWith ?? []).map(member => ({
        collection: member.collection,
        ...(member.collectionId === undefined
          ? {}
          : { collectionId: member.collectionId }),
        entryId: member.entryId,
      }));
      if (kept.length > 0) members.set(String(row.id), kept);
    }
  }
  return members;
}

/** The columns a list reads: never the stored rows, which can be large. */
const LIST_COLUMNS = [
  "id",
  "kind",
  "scopeSlug",
  "itemId",
  "label",
  "trashedByKind",
  "trashedById",
  "trashedByName",
  "deletedEventId",
  "trashedAt",
  "purgeAt",
] as const;

/** A read the pool and a transaction both answer. */
type TrashReader = Pick<TransactionContext, "select">;

/** A date column as a `Date`, whichever way the driver gave it. */
function asDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

/** A row of the list's columns, typed. */
function listItemOf(row: Record<string, unknown>): TrashListItem {
  return {
    id: String(row.id),
    kind: row.kind as TrashKind,
    scopeSlug: String(row.scopeSlug),
    itemId: String(row.itemId),
    label: (row.label as string | null) ?? null,
    trashedByKind: (row.trashedByKind as string | null) ?? null,
    trashedById: (row.trashedById as string | null) ?? null,
    trashedByName: (row.trashedByName as string | null) ?? null,
    deletedEventId: (row.deletedEventId as string | null) ?? null,
    trashedAt: asDate(row.trashedAt),
    purgeAt: asDate(row.purgeAt),
  };
}

/** `record` as a list shows it: everything but the rows it keeps. */
export function listItemOfRecord(record: TrashRecord): TrashListItem {
  return {
    id: record.id,
    kind: record.kind,
    scopeSlug: record.scopeSlug,
    itemId: record.itemId,
    label: record.label,
    trashedByKind: record.trashedByKind,
    trashedById: record.trashedById,
    trashedByName: record.trashedByName,
    deletedEventId: record.deletedEventId,
    trashedAt: record.trashedAt,
    purgeAt: record.purgeAt,
  };
}

/** The record `trashId`, its stored rows parsed; undefined when not there. */
export async function readTrashRecord(
  db: TrashReader,
  trashId: string
): Promise<TrashRecord | undefined> {
  const [row] = await db.select<Record<string, unknown>>(TRASH_TABLE, {
    where: { and: [{ column: "id", op: "=", value: trashId }] },
    limit: 1,
  });
  if (row === undefined) return undefined;
  // SQLite keeps the JSON as text.
  const stored = (
    typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
  ) as TrashedEntry;
  return { ...listItemOf(row), stored };
}

/**
 * The field each of the records `ids` took its list label from, as the
 * record kept it; a record kept before it was has none. Reads the kept rows
 * whole, so it is asked only of the few records whose label needs judging.
 */
export async function labelFieldsOf(
  db: TrashReader,
  ids: readonly string[]
): Promise<Map<string, string | undefined>> {
  const fields = new Map<string, string | undefined>();
  if (ids.length === 0) return fields;
  const rows = await db.select<{ id: unknown; stored: unknown }>(TRASH_TABLE, {
    columns: ["id", "stored"],
    where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
  });
  for (const row of rows) {
    // SQLite keeps the JSON as text.
    const stored = (
      typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
    ) as TrashedEntry;
    fields.set(String(row.id), stored.labelField);
  }
  return fields;
}

/** Which records a list or an emptying takes. */
export interface TrashSelection {
  /** The collections it takes; every collection where left out. */
  collections?: readonly string[];
  /**
   * The registry ids those collections have now: a record of a collection
   * made again under one of their slugs is left out. A record kept without
   * one is judged by its slug alone.
   */
  collectionIds?: readonly string[];
  /** The item ids it takes; every item where left out. */
  itemIds?: readonly string[];
  /** The record ids it takes; every record where left out. */
  ids?: readonly string[];
  /** Only records whose purge date is at or before this. */
  purgeDueBy?: Date;
}

/**
 * The where clause of `selection`; undefined for the whole trash. Shared with
 * the write that takes one entry's records out (`findTrashedForWrite`), so a
 * record of a collection made again under the slug is told apart one way.
 */
export function whereOf(selection: TrashSelection): WhereClause | undefined {
  const and: NonNullable<WhereClause["and"]> = [];
  if (selection.collections !== undefined) {
    and.push({
      column: "scopeSlug",
      op: "IN",
      value: [...selection.collections],
    });
  }
  if (selection.collectionIds !== undefined) {
    and.push({
      or: [
        { column: "collectionId", op: "IS NULL" },
        {
          column: "collectionId",
          op: "IN",
          value: [...selection.collectionIds],
        },
      ],
    });
  }
  if (selection.itemIds !== undefined) {
    and.push({ column: "itemId", op: "IN", value: [...selection.itemIds] });
  }
  if (selection.ids !== undefined) {
    and.push({ column: "id", op: "IN", value: [...selection.ids] });
  }
  if (selection.purgeDueBy !== undefined) {
    and.push({ column: "purgeAt", op: "<=", value: selection.purgeDueBy });
  }
  return and.length === 0 ? undefined : { and };
}

/** Whether a selection names an empty set of something, so takes nothing. */
function selectsNothing(selection: TrashSelection): boolean {
  return (
    selection.collections?.length === 0 ||
    selection.collectionIds?.length === 0 ||
    selection.itemIds?.length === 0 ||
    selection.ids?.length === 0
  );
}

/**
 * A place in the list's order (`trashedAt` newest first, then `id`): the
 * record a page ended on, which the next page starts after.
 */
export interface TrashPosition {
  trashedAt: Date;
  id: string;
}

/**
 * The records strictly after `position` in the list's order. Spelled as the
 * two-branch disjunction rather than a row comparison, which is not portable
 * across the three dialects.
 */
function afterPosition(position: TrashPosition): WhereClause {
  return {
    or: [
      { and: [{ column: "trashedAt", op: "<", value: position.trashedAt }] },
      {
        and: [
          { column: "trashedAt", op: "=", value: position.trashedAt },
          { column: "id", op: ">", value: position.id },
        ],
      },
    ],
  };
}

/**
 * A page of the trash, newest first, with how many records it holds: from
 * `offset`, or after `after`, the record the page before ended on. The total
 * counts the whole selection, whichever page this is.
 */
export async function listTrash(
  db: Pick<DrizzleAdapter, "select" | "count">,
  selection: TrashSelection,
  page: { limit: number; offset: number; after?: TrashPosition }
): Promise<{ items: TrashListItem[]; total: number }> {
  if (selectsNothing(selection)) return { items: [], total: 0 };
  const where = whereOf(selection);
  const rowsWhere =
    page.after === undefined
      ? where
      : where === undefined
        ? afterPosition(page.after)
        : { and: [where, afterPosition(page.after)] };
  const rows = await db.select<Record<string, unknown>>(TRASH_TABLE, {
    columns: [...LIST_COLUMNS],
    ...(rowsWhere === undefined ? {} : { where: rowsWhere }),
    orderBy: [
      { column: "trashedAt", direction: "desc" },
      { column: "id", direction: "asc" },
    ],
    limit: page.limit,
    offset: page.offset,
  });
  const total = await db.count(
    TRASH_TABLE,
    where === undefined ? undefined : { where }
  );
  return { items: rows.map(listItemOf), total };
}

/** The collections whose trash holds a record `selection` takes. */
export async function collectionsHoldingItem(
  db: Pick<DrizzleAdapter, "select">,
  selection: TrashSelection
): Promise<Set<string>> {
  if (selectsNothing(selection)) return new Set();
  const where = whereOf(selection);
  // One row per record of one item: a handful, read whole.
  const rows = await db.select<{ scopeSlug: string }>(TRASH_TABLE, {
    columns: ["scopeSlug"],
    ...(where === undefined ? {} : { where }),
  });
  return new Set(rows.map(row => String(row.scopeSlug)));
}

/** Records removed per transaction, so one emptying never holds a long lock. */
const REMOVE_BATCH = 100;

/** The most record ids one statement names. */
const IDS_PER_STATEMENT = 200;

/** Whether `until` has come; never where none is set. */
function pastDeadline(until: Date | undefined): boolean {
  return until !== undefined && Date.now() >= until.getTime();
}

/**
 * Records what one batch removed, on the batch's own transaction `tx`, after
 * its deletes: a failure rolls the batch back, so no record leaves the trash
 * unrecorded. Called only for a batch that removed something. `members` is
 * what the batch's records took with them, where `members` was asked for
 * (`RemoveFromTrashOptions.members`), and none otherwise.
 */
export type RecordTrashRemoval = (
  tx: TransactionContext,
  removed: readonly TrashListItem[],
  members: RemovedMembers
) => Promise<void>;

/** How {@link removeFromTrash} takes its batches. */
export interface RemoveFromTrashOptions {
  /**
   * When to stop taking another batch: one batch is always removed, so a
   * pass makes progress, and the rest is left to the next.
   */
  until?: Date;
  /** What records each batch's removal, in its transaction. */
  record?: RecordTrashRemoval;
  /**
   * What each batch's records took with them, read before the batch's
   * transaction opens and handed to `record`. A record's stored rows never
   * change while it is in the trash, so reading them first is reading what
   * the batch removes; only the records it took are recorded.
   */
  members?: (items: readonly TrashListItem[]) => Promise<RemovedMembers>;
}

/**
 * Many named records, taken a bounded number at a time, so no one statement
 * names more ids than a driver binds.
 */
async function removeNamedInChunks(
  db: Pick<DrizzleAdapter, "select" | "transaction">,
  selection: TrashSelection & { ids: readonly string[] },
  options: RemoveFromTrashOptions
): Promise<TrashListItem[]> {
  const removed: TrashListItem[] = [];
  for (let at = 0; at < selection.ids.length; at += IDS_PER_STATEMENT) {
    const ids = selection.ids.slice(at, at + IDS_PER_STATEMENT);
    removed.push(
      ...(await removeFromTrash(db, { ...selection, ids }, options))
    );
    if (pastDeadline(options.until)) break;
  }
  return removed;
}

/**
 * Remove the records `selection` takes for good, in batches. Returns the
 * records removed. Each batch that removed something is recorded by
 * `options.record` in the batch's own transaction, beside its deletes.
 */
export async function removeFromTrash(
  db: Pick<DrizzleAdapter, "select" | "transaction">,
  selection: TrashSelection,
  options: RemoveFromTrashOptions = {}
): Promise<TrashListItem[]> {
  if (selectsNothing(selection)) return [];
  const ids = selection.ids;
  if (ids !== undefined && ids.length > IDS_PER_STATEMENT) {
    return removeNamedInChunks(db, { ...selection, ids }, options);
  }
  const removed: TrashListItem[] = [];
  const where = whereOf(selection);
  for (;;) {
    const batch = await db.select<Record<string, unknown>>(TRASH_TABLE, {
      columns: [...LIST_COLUMNS],
      ...(where === undefined ? {} : { where }),
      orderBy: [{ column: "id", direction: "asc" }],
      limit: REMOVE_BATCH,
    });
    if (batch.length === 0) break;
    const items = batch.map(listItemOf);
    // Read before the transaction opens, so a lookup the members need never
    // waits for a connection while the batch holds one.
    const members =
      options.members === undefined ? NO_MEMBERS : await options.members(items);
    const batchRemoved = await db.transaction(async tx => {
      const taken: TrashListItem[] = [];
      for (const item of items) {
        const gone = await tx.delete(TRASH_TABLE, {
          and: [{ column: "id", op: "=", value: item.id }],
        });
        // Restored or removed by another caller since the read.
        if (gone === 0) continue;
        taken.push(item);
      }
      // On this transaction, so the batch and its record commit together.
      if (taken.length > 0 && options.record !== undefined) {
        await options.record(tx, taken, members);
      }
      return taken;
    });
    // Only once committed: a batch rolled back removed nothing.
    removed.push(...batchRemoved);
    if (batch.length < REMOVE_BATCH || pastDeadline(options.until)) break;
  }
  return removed;
}

/**
 * The daily clean-up: remove every record past its purge date, as of `now`.
 * Safe to run again: a record already removed is not there to remove twice.
 *
 * Each batch it removes is recorded as one System row in the batch's own
 * transaction (`recordPurged`): how many entries, from which collections. A
 * pass that removed nothing writes none. Each entry a removed record's
 * deletion took has its history ended there too, as the system's, under its
 * collection's slug now (`endMemberLives`).
 */
export async function purgeExpiredTrash(
  db: Pick<DrizzleAdapter, "select" | "transaction" | "tableExists">,
  now: Date = new Date(),
  until?: Date
): Promise<TrashListItem[]> {
  // A database the trash has not reached yet has nothing to clean up.
  if (!(await db.tableExists(TRASH_TABLE))) return [];
  // The database the records leave is the one their row is written to.
  const target = systemRunTargetFor(db);
  return removeFromTrash(
    db,
    { purgeDueBy: now },
    {
      ...(until === undefined ? {} : { until }),
      ...(target === undefined ? {} : purgeRecording(target)),
    }
  );
}

/**
 * What the clean-up records of each batch on `target`'s database, the
 * database its records leave: the history of each entry their deletions took
 * ended, as the system's, and the batch's System row. Both on the batch's
 * transaction, so they commit or roll back with it. A narrower stand-in for
 * the database records neither.
 */
function purgeRecording(
  target: SystemRunTarget
): Pick<RemoveFromTrashOptions, "members" | "record"> {
  return {
    members: items => removedMembersOf(target.adapter, items),
    record: async (tx, removed, members) => {
      await endMemberLives(tx, target.adapter, removed, members, {
        actor: SYSTEM_ACTOR,
      });
      await recordPurged(target, tx, removed);
    },
  };
}

/**
 * What `items` took with them at their deletion, each entry with the
 * collection it is in now, found as an emptying finds it
 * (`collectionsNowOf`).
 */
async function removedMembersOf(
  db: Pick<DrizzleAdapter, "select">,
  items: readonly TrashListItem[]
): Promise<RemovedMembers> {
  const deletedWith = await deletedWithOf(
    db,
    items.map(item => item.id)
  );
  return {
    deletedWith,
    collectionsNow: await collectionsNowOf([...deletedWith.values()].flat()),
  };
}
