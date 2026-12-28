import { createHash } from "node:crypto";

import {
  NextlyError,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, increment, inArray, lt } from "@nextlyhq/plugin-sdk/db";
import type { PluginTransaction } from "@nextlyhq/plugin-sdk/schema";

import { monthOf, shiftMonth } from "./month";
import { usageMonthlyTable, usageTable } from "./tables";
import { wholeNumber, type LedgerRowRead } from "./totals";

/**
 * How many full months of ledger rows are kept before the current one. Older
 * rows are rolled into monthly totals and deleted, so the usage of every
 * month stays readable while the ledger stays the size of 14 months.
 */
export const KEEP_MONTHS = 13;

/** The clean-up's job, and the schedule that runs it each night. */
export const USAGE_ROLLUP_JOB = "ai:usage-rollup";
export const USAGE_ROLLUP_SCHEDULE: PluginSchedule = {
  slug: "ai-usage-rollup-nightly",
  cron: "@daily",
  job: USAGE_ROLLUP_JOB,
};

/** Rows read for one batch of the clean-up. */
const BATCH = 500;

/**
 * The first month whose rows are kept at `now`: the current UTC month and
 * the {@link KEEP_MONTHS} full months before it. On 15 December 2026 that is
 * November 2025, so rows of October 2025 and before are rolled up.
 */
export function oldestKeptMonth(now: Date): string {
  return shiftMonth(monthOf(now), -KEEP_MONTHS);
}

/** What a monthly total is the total of: a month, person, task, provider and model. */
export interface GroupIdentity {
  readonly month: string;
  readonly personId: string | null;
  readonly taskOwner: string;
  readonly taskName: string;
  readonly provider: string | null;
  readonly model: string | null;
}

/**
 * A group's key: a SHA-256 of its month, person, task, provider and model,
 * exactly as written. A total is found by it rather than by those columns,
 * which a database may compare without regard to case or accents (MySQL's
 * default collation), so `Summarize` and `summarize` are two groups on every
 * database, as they are two tasks.
 */
export function groupKeyOf(group: GroupIdentity): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        group.month,
        group.personId,
        group.taskOwner,
        group.taskName,
        group.provider,
        group.model,
      ])
    )
    .digest("hex");
}

/** One group of rows rolled into one monthly total. */
interface Group extends GroupIdentity {
  readonly key: string;
  readonly ids: string[];
  runs: number;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: number;
}

/** `rows` by month, person, task, provider and model, each group with its sums. */
function groupsOf(rows: readonly LedgerRowRead[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = groupKeyOf(row);
    const group = groups.get(key) ?? {
      key,
      month: row.month,
      personId: row.personId,
      taskOwner: row.taskOwner,
      taskName: row.taskName,
      provider: row.provider,
      model: row.model,
      ids: [],
      runs: 0,
      tokensIn: 0,
      tokensOut: 0,
      costMicroUsd: 0,
    };
    group.ids.push(row.id);
    group.runs += 1;
    group.tokensIn += wholeNumber(row.tokensIn);
    group.tokensOut += wholeNumber(row.tokensOut);
    // An unpriced run's cost is null, and counts as nothing in the total.
    group.costMicroUsd += wholeNumber(row.costMicroUsd);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Why a group's transaction is rolled back: another pass rolled its rows first. */
const ROLLED_ELSEWHERE = "ai-usage-rolled-elsewhere";

/** Whether `error` is a group's roll-back because another pass rolled it. */
function rolledElsewhere(error: unknown): boolean {
  return (
    NextlyError.is(error) && error.logContext?.["reason"] === ROLLED_ELSEWHERE
  );
}

/**
 * Rolls one group into its monthly total and deletes its rows, in one
 * transaction: the rows are deleted first, and only when every one of them
 * was still there is the group added, so a group two passes read at once is
 * added by the one whose delete took the rows and rolled back in the other.
 * A pass that dies part-way leaves each group either rolled or untouched.
 * The group's total is found by its key ({@link groupKeyOf}), which is
 * unique, so a group has one total.
 */
async function rollGroup(tx: PluginTransaction, group: Group): Promise<void> {
  const rows = tx.table(usageTable);
  const deleted = await tx
    .delete(usageTable)
    .where(inArray(rows.id, group.ids));
  if (deleted !== group.ids.length) {
    throw NextlyError.conflict({
      reason: "state",
      logContext: { reason: ROLLED_ELSEWHERE },
    });
  }
  const totals = tx.table(usageMonthlyTable);
  const existing = await tx
    .select(usageMonthlyTable)
    .where(eq(totals.groupKey, group.key))
    .first();
  if (existing === null) {
    await tx.insert(usageMonthlyTable, {
      month: group.month,
      personId: group.personId,
      taskOwner: group.taskOwner,
      taskName: group.taskName,
      provider: group.provider,
      model: group.model,
      runs: group.runs,
      tokensIn: group.tokensIn,
      tokensOut: group.tokensOut,
      costMicroUsd: group.costMicroUsd,
      groupKey: group.key,
    });
    return;
  }
  // Added in the statement, so a total two passes add to at once counts both.
  await tx
    .update(usageMonthlyTable, {
      runs: increment(group.runs),
      tokensIn: increment(group.tokensIn),
      tokensOut: increment(group.tokensOut),
      costMicroUsd: increment(group.costMicroUsd),
    })
    .where(eq(totals.id, existing.id));
}

/**
 * Rolls the ledger's rows older than the months kept into monthly totals, by
 * month, person, task, provider and model, and deletes them: a batch at a
 * time, until none is left ("done") or `deadline` passes ("more"). Each group
 * is rolled in a transaction of its own ({@link rollGroup}), so the pass can
 * stop anywhere and the next carries on from what is left, and a re-run adds
 * nothing for rows already rolled, which are gone. The deadline is read
 * before each group as well as each batch, so a batch of many groups never
 * runs past it; `clock` answers the time, the wall clock's unless given.
 */
export async function rollUpOldUsage(
  db: PluginContext["db"],
  now: Date,
  deadline: Date,
  batch: number = BATCH,
  clock: () => number = Date.now
): Promise<"done" | "more"> {
  const rows = db.table(usageTable);
  const before = oldestKeptMonth(now);
  const late = () => clock() >= deadline.getTime();
  for (;;) {
    if (late()) return "more";
    const page = await db
      .select(usageTable)
      .where(lt(rows.month, before))
      .orderBy(asc(rows.month), asc(rows.id))
      .limit(batch)
      .all();
    if (page.length === 0) return "done";
    if ((await rollBatch(db, page, late)) === "more") return "more";
  }
}

/**
 * Rolls one batch's groups, each in a transaction of its own, the deadline
 * read before each: "more" when it passed with groups left, else "done".
 */
async function rollBatch(
  db: PluginContext["db"],
  page: readonly LedgerRowRead[],
  late: () => boolean
): Promise<"done" | "more"> {
  for (const group of groupsOf(page)) {
    if (late()) return "more";
    try {
      await rollOnce(db, group);
    } catch {
      // Two passes rolling the same group's rows from two batches each found
      // no total, and the other's insert took the group's unique key first:
      // its total is committed, and the second try, whose transaction rolled
      // back with its rows still there, adds to it. Any other failure fails
      // the second try too.
      await rollOnce(db, group);
    }
  }
  return "done";
}

/** Rolls one group in a transaction; nothing when another pass rolled its rows first. */
async function rollOnce(db: PluginContext["db"], group: Group): Promise<void> {
  try {
    await db.transaction(tx => rollGroup(tx, group));
  } catch (error) {
    // Another pass rolled these rows: the next batch reads what is left.
    if (!rolledElsewhere(error)) throw error;
  }
}
