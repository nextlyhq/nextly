/**
 * What each person pinned: entries and Singles, which the dashboard shows,
 * and whole collections, which the Content panel shows beside the Singles.
 * One store, so a Single pinned in either place shows in both, and one limit
 * over every kind.
 *
 * A thin repository over `nextly_dashboard_pins`: it stores and reads pins,
 * and decides nothing about who may pin what or which pins a reader is shown;
 * the dashboard asks those of the read rules.
 *
 * Until `nextly migrate` creates the table, a reader has no pins and a pin is
 * refused with a message naming the command, so a site that has not migrated
 * yet works as before rather than failing.
 *
 * @module domains/dashboard/dashboard-pins
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors/nextly-error";
import { DASHBOARD_PINS_TABLE } from "../../schemas/dashboard-pins/table-name";
import { uuidV7 } from "../../utils/uuid-v7";
import type { VersionsWhere, VersionsWhereCondition } from "../versions/db-api";
import { lockPerson } from "../versions/history-locks";

import {
  type DashboardLogger,
  type TableProbe,
  tablePresence,
} from "./table-presence";

/**
 * The most pins one reader keeps. A short list of what to come back to: past
 * it, pinning stops being a choice of what matters.
 */
export const MAX_PINS_PER_READER = 20;

/**
 * Whether the pins table exists yet, asked once per database and remembered
 * once found ({@link tablePresence}). One answer per database for every
 * caller: the repository, and each delete path that sweeps a deleted entry's
 * or Single's pins. A path that opens its own transaction asks BEFORE it
 * opens; one inside a transaction its caller holds asks `via` that
 * transaction's connection (`transactionTableProbe`), never the pool. Either
 * way no statement against a missing table can abort the transaction on
 * PostgreSQL.
 */
const presenceByDb = new WeakMap<
  TableProbe,
  (via?: TableProbe) => Promise<boolean>
>();

export function dashboardPinsPresent(
  db: TableProbe,
  logger?: DashboardLogger,
  via?: TableProbe
): Promise<boolean> {
  let present = presenceByDb.get(db);
  if (present === undefined) {
    present = tablePresence(
      db,
      DASHBOARD_PINS_TABLE,
      "Dashboard pins are not being kept",
      logger
    );
    presenceByDb.set(db, present);
  }
  return present(via);
}

/**
 * What a pin names: an entry of a collection, a Single, or a whole collection
 * (`collection-list`, the Content panel's pin of the collection itself).
 */
export type PinTarget =
  | { targetType: "collection"; targetSlug: string; entryId: string }
  | { targetType: "single"; targetSlug: string }
  | { targetType: "collection-list"; targetSlug: string };

/** The kinds a pin is stored as. */
export type PinTargetType = PinTarget["targetType"];

/** One reader's pin, as stored. */
export interface DashboardPin {
  id: string;
  userId: string;
  targetType: PinTargetType;
  targetSlug: string;
  /** The pinned entry's id; "" for a Single or a whole collection. */
  entryId: string;
  pinnedAt: Date;
}

/** The database surface the repository reads and writes through. */
export interface DashboardPinsDb extends TableProbe {
  transaction<T>(callback: (tx: TransactionContext) => Promise<T>): Promise<T>;
  select<T = unknown>(
    table: string,
    options?: {
      where?: VersionsWhere;
      orderBy?: { column: string; direction?: "asc" | "desc" }[];
      limit?: number;
    }
  ): Promise<T[]>;
  delete(table: string, where: VersionsWhere): Promise<number>;
}

/**
 * A target's columns. A Single or a whole collection has no entry, so its
 * `entryId` is "" rather than NULL: the unique index over (reader, target)
 * then holds on every dialect without a partial index.
 */
interface PinColumns {
  targetType: string;
  targetSlug: string;
  entryId: string;
}

function targetColumns(target: PinTarget): PinColumns {
  return {
    targetType: target.targetType,
    targetSlug: target.targetSlug,
    entryId: target.targetType === "collection" ? target.entryId : "",
  };
}

/** The conditions that name one target. */
function targetWhere(target: PinTarget): VersionsWhereCondition[] {
  const columns = targetColumns(target);
  return [
    { column: "targetType", op: "=", value: columns.targetType },
    { column: "targetSlug", op: "=", value: columns.targetSlug },
    { column: "entryId", op: "=", value: columns.entryId },
  ];
}

export class DashboardPins {
  private readonly present: () => Promise<boolean>;

  constructor(
    private readonly db: DashboardPinsDb,
    logger?: DashboardLogger
  ) {
    this.present = () => dashboardPinsPresent(db, logger);
  }

  /**
   * Pin `target` for `userId`. Pinning what is already pinned keeps the one
   * pin, and its time. A new pin past {@link MAX_PINS_PER_READER} is refused,
   * naming the limit, before anything is written.
   *
   * 🔴 The count and the insert are one step: both run in one transaction
   * that first locks the reader's account row (`lockPerson`), so two pins of
   * one reader written at once take turns, and the second counts the first.
   * On PostgreSQL and MySQL that is a `FOR UPDATE` on the row; SQLite's write
   * transaction already serialises every writer. The pins are read with a
   * locking read too, so MySQL counts the latest committed rows rather than
   * its snapshot. Without the lock, two pins at 19 would both pass the count
   * and leave the reader with 21.
   *
   * Every pin counted is one the caller has not found orphaned: the service
   * removes the reader's pins of targets that no longer exist before it pins
   * (`DashboardPinsService.pin`), so a deleted target never costs a pin.
   */
  async pin(userId: string, target: PinTarget): Promise<void> {
    if (!(await this.present())) {
      throw NextlyError.serviceUnavailable({
        publicMessage:
          "Pins are not available yet. Run `nextly migrate` to create the table they are kept in.",
        logContext: { table: DASHBOARD_PINS_TABLE },
      });
    }
    const columns = targetColumns(target);
    await this.db.transaction(async tx => {
      if (!(await lockPerson(tx, userId))) {
        throw NextlyError.notFound({
          logContext: { userId, reason: "pinning reader has no account" },
        });
      }
      const pinned = await tx.select<PinColumns>(DASHBOARD_PINS_TABLE, {
        columns: ["targetType", "targetSlug", "entryId"],
        where: { and: [{ column: "userId", op: "=", value: userId }] },
        forUpdate: true,
      });
      const already = pinned.some(
        row =>
          row.targetType === columns.targetType &&
          row.targetSlug === columns.targetSlug &&
          row.entryId === columns.entryId
      );
      if (already) return;
      if (pinned.length >= MAX_PINS_PER_READER) {
        throw NextlyError.conflict({
          reason: "state",
          message: `You can keep up to ${MAX_PINS_PER_READER} pins. Unpin one first.`,
          logContext: { userId, limit: MAX_PINS_PER_READER },
        });
      }
      await tx.insert(DASHBOARD_PINS_TABLE, {
        id: uuidV7(),
        userId,
        ...columns,
        pinnedAt: new Date(),
      });
    });
  }

  /** Remove `userId`'s pin of `target`; true when there was one. */
  async unpin(userId: string, target: PinTarget): Promise<boolean> {
    if (!(await this.present())) return false;
    const removed = await this.db.delete(DASHBOARD_PINS_TABLE, {
      and: [
        { column: "userId", op: "=", value: userId },
        ...targetWhere(target),
      ],
    });
    return removed > 0;
  }

  /** `userId`'s pins, newest first; none until the table exists. */
  async list(userId: string): Promise<DashboardPin[]> {
    if (!(await this.present())) return [];
    return this.db.select<DashboardPin>(DASHBOARD_PINS_TABLE, {
      where: { and: [{ column: "userId", op: "=", value: userId }] },
      orderBy: [
        { column: "pinnedAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
    });
  }

  /**
   * Remove every reader's pin of `target`; how many there were. A deleted
   * entry's or Single's pins go on the delete's own transaction instead
   * ({@link deletePinsOfTarget}).
   */
  async unpinTarget(target: PinTarget): Promise<number> {
    if (!(await this.present())) return 0;
    return this.db.delete(DASHBOARD_PINS_TABLE, { and: targetWhere(target) });
  }
}

/**
 * Remove every reader's pins of a deleted target, on the delete's own
 * transaction: one entry (`entryId`), or a deleted collection's pins, every
 * entry of it and the collection itself, or a deleted Single (`entryId`
 * absent). Skipped when `present` says the table does not exist yet: the
 * caller asked before opening its transaction, where a statement against a
 * missing table would abort it on PostgreSQL.
 */
export async function deletePinsOfTarget(
  tx: Pick<DashboardPinsDb, "delete">,
  present: boolean,
  target: {
    targetType: "collection" | "single";
    targetSlug: string;
    entryId?: string;
  }
): Promise<number> {
  if (!present) return 0;
  // A whole collection deleted takes its own pin with its entries' pins.
  const kinds =
    target.targetType === "collection" && target.entryId === undefined
      ? ["collection", "collection-list"]
      : [target.targetType];
  return tx.delete(DASHBOARD_PINS_TABLE, {
    and: [
      { column: "targetType", op: "IN", value: kinds },
      { column: "targetSlug", op: "=", value: target.targetSlug },
      ...(target.entryId === undefined
        ? []
        : [{ column: "entryId", op: "=" as const, value: target.entryId }]),
    ],
  });
}
