/**
 * The entries and Singles each person opened in their editor, most recent
 * first: their last {@link MAX_RECENT_PER_PERSON}.
 *
 * A thin repository over `nextly_recent_items`: it records an open, trims a
 * person's records to their newest, and reads them back. It decides nothing
 * about who may open what or which records a person is shown; the service
 * asks those of the read rules.
 *
 * Until `nextly migrate` creates the table, nothing is recorded and a person
 * has no records, so a site that has not migrated yet works as before.
 *
 * @module domains/recent-items/recent-items
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors/nextly-error";
import { RECENT_ITEMS_TABLE } from "../../schemas/recent-items/table-name";
import { uuidV7 } from "../../utils/uuid-v7";
import {
  type DashboardLogger,
  type TableProbe,
  tablePresence,
} from "../dashboard/table-presence";
import type { VersionsWhere } from "../versions/db-api";
import { lockPerson } from "../versions/history-locks";

/**
 * The most records one person keeps. Recent shows their last few; the rest
 * are kept so that a record falling out of view is not lost at once.
 */
export const MAX_RECENT_PER_PERSON = 20;

/**
 * Whether the table exists yet, asked once per database and remembered once
 * found ({@link tablePresence}): one answer per database for the repository
 * and for each delete path that removes a deleted item's records. A path that
 * opens its own transaction asks BEFORE it opens; one inside a transaction
 * its caller holds asks `via` that transaction's connection
 * (`transactionTableProbe`), never the pool. Either way no statement against
 * a missing table can abort the transaction on PostgreSQL.
 */
const presenceByDb = new WeakMap<
  TableProbe,
  (via?: TableProbe) => Promise<boolean>
>();

export function recentItemsPresent(
  db: TableProbe,
  logger?: DashboardLogger,
  via?: TableProbe
): Promise<boolean> {
  let present = presenceByDb.get(db);
  if (present === undefined) {
    present = tablePresence(
      db,
      RECENT_ITEMS_TABLE,
      "Recent items are not being kept",
      logger
    );
    presenceByDb.set(db, present);
  }
  return present(via);
}

/** What a record names: an entry of a collection, or a Single. */
export type RecentTarget =
  | { targetType: "entry"; targetSlug: string; entryId: string }
  | { targetType: "single"; targetSlug: string };

/** One person's record of an item, as stored. */
export interface RecentItem {
  id: string;
  userId: string;
  targetType: "entry" | "single";
  targetSlug: string;
  /** The opened entry's id; "" for a Single. */
  entryId: string;
  openedAt: Date;
}

/** The database surface the repository reads and writes through. */
export interface RecentItemsDb extends TableProbe {
  transaction<T>(callback: (tx: TransactionContext) => Promise<T>): Promise<T>;
  select<T = unknown>(
    table: string,
    options?: {
      columns?: string[];
      where?: VersionsWhere;
      orderBy?: { column: string; direction?: "asc" | "desc" }[];
      limit?: number;
    }
  ): Promise<T[]>;
}

/** A record as the list reads it: the item it names, and when. */
export type ListedRecentItem = Pick<
  RecentItem,
  "targetType" | "targetSlug" | "entryId" | "openedAt"
>;

/** A record's item columns, and its id, as the write reads them. */
type StoredRecord = Pick<
  RecentItem,
  "id" | "targetType" | "targetSlug" | "entryId"
>;

/**
 * A target's columns. A Single has no entry, so its `entryId` is "" rather
 * than NULL: the unique index over (person, item) then holds on every dialect
 * without a partial index.
 */
export function targetColumns(target: RecentTarget): {
  targetType: "entry" | "single";
  targetSlug: string;
  entryId: string;
} {
  return {
    targetType: target.targetType,
    targetSlug: target.targetSlug,
    entryId: target.targetType === "entry" ? target.entryId : "",
  };
}

/** The newest first, the order a person's records are listed and trimmed in. */
const NEWEST_FIRST = [
  { column: "openedAt", direction: "desc" as const },
  { column: "id", direction: "desc" as const },
];

export class RecentItems {
  private readonly present: () => Promise<boolean>;

  constructor(
    private readonly db: RecentItemsDb,
    logger?: DashboardLogger
  ) {
    this.present = () => recentItemsPresent(db, logger);
  }

  /**
   * Record that `userId` opened `target` now: it becomes their most recent,
   * once, and their records past {@link MAX_RECENT_PER_PERSON} go, oldest
   * first. Nothing is recorded until the table exists.
   *
   * 🔴 One step under the person's lock: the transaction first locks their
   * account row (`lockPerson`), as pins and account deletion do, so two opens
   * of one person take turns and the second sees the first; the records are
   * read with a locking read too, so MySQL reads the latest committed rows
   * rather than its snapshot. Without it two opens at 20 records could each
   * keep 21, or both insert the same item.
   *
   * Opening an item again replaces its record rather than updating it: the
   * new row's id is issued now, and ids are issued in ascending order, so
   * when two opens share a timestamp (SQLite keeps whole seconds) the one
   * opened last still sorts first. Every write is an insert, so every record's
   * time is stored the same way.
   */
  async record(userId: string, target: RecentTarget): Promise<void> {
    if (!(await this.present())) return;
    const columns = targetColumns(target);
    await this.db.transaction(async tx => {
      if (!(await lockPerson(tx, userId))) {
        throw NextlyError.notFound({
          logContext: { userId, reason: "opening person has no account" },
        });
      }
      const records = await tx.select<StoredRecord>(RECENT_ITEMS_TABLE, {
        columns: ["id", "targetType", "targetSlug", "entryId"],
        where: { and: [{ column: "userId", op: "=", value: userId }] },
        orderBy: NEWEST_FIRST,
        forUpdate: true,
      });
      const same = records.find(
        row =>
          row.targetType === columns.targetType &&
          row.targetSlug === columns.targetSlug &&
          row.entryId === columns.entryId
      );
      // The others, newest first, after the one about to be opened: those
      // past the limit go, and so does the item's own earlier record, which
      // the new one replaces.
      const others = records.filter(row => row !== same);
      const gone = [
        ...(same === undefined ? [] : [same.id]),
        ...others.slice(MAX_RECENT_PER_PERSON - 1).map(row => row.id),
      ];
      if (gone.length > 0) {
        await tx.delete(RECENT_ITEMS_TABLE, {
          and: [{ column: "id", op: "IN", value: gone }],
        });
      }
      await tx.insert(RECENT_ITEMS_TABLE, {
        id: uuidV7(),
        userId,
        ...columns,
        openedAt: new Date(),
      });
    });
  }

  /** `userId`'s newest `limit` records, newest first; none until the table exists. */
  async list(userId: string, limit: number): Promise<ListedRecentItem[]> {
    if (!(await this.present())) return [];
    return this.db.select<ListedRecentItem>(RECENT_ITEMS_TABLE, {
      columns: ["targetType", "targetSlug", "entryId", "openedAt"],
      where: { and: [{ column: "userId", op: "=", value: userId }] },
      orderBy: NEWEST_FIRST,
      limit,
    });
  }
}

/**
 * Remove every person's records of a deleted item, on the delete's own
 * transaction: one entry (`entryId`), every entry of a deleted collection, or
 * a deleted Single (`entryId` absent). Skipped when `present` says the table
 * does not exist yet: the caller asked before opening its transaction, where
 * a statement against a missing table would abort it on PostgreSQL.
 */
export async function deleteRecentOfTarget(
  tx: { delete(table: string, where: VersionsWhere): Promise<number> },
  present: boolean,
  target: {
    targetType: "entry" | "single";
    targetSlug: string;
    entryId?: string;
  }
): Promise<number> {
  if (!present) return 0;
  return tx.delete(RECENT_ITEMS_TABLE, {
    and: [
      { column: "targetType", op: "=", value: target.targetType },
      { column: "targetSlug", op: "=", value: target.targetSlug },
      ...(target.entryId === undefined
        ? []
        : [{ column: "entryId", op: "=" as const, value: target.entryId }]),
    ],
  });
}
