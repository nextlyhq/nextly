import {
  defineJob,
  NextlyError,
  type JobDefinition,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";
import {
  asc,
  eq,
  increment,
  inArray,
  isNull,
  lt,
} from "@nextlyhq/plugin-sdk/db";
import type { PluginTransaction } from "@nextlyhq/plugin-sdk/schema";

import type { AIRuntime } from "../runtime";

import { monthOf, shiftMonth } from "./month";
import { ledgerOf } from "./started";
import { usageMonthlyTable, usageTable } from "./tables";
import {
  allOf,
  wholeNumber,
  type Condition,
  type LedgerRowRead,
} from "./totals";

/**
 * How many full months of ledger rows are kept before the current one. Older
 * rows are rolled into monthly totals and deleted, so the usage of every
 * month stays readable while the ledger stays the size of 14 months.
 */
export const KEEP_MONTHS = 13;

/** The clean-up's job, and the schedule that runs it each night. */
const USAGE_ROLLUP_JOB = "ai:usage-rollup";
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

/** One group of rows rolled into one monthly total. */
interface Group {
  readonly month: string;
  readonly personId: string | null;
  readonly taskOwner: string;
  readonly taskName: string;
  readonly provider: string | null;
  readonly model: string | null;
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
    const key = JSON.stringify([
      row.month,
      row.personId,
      row.taskOwner,
      row.taskName,
      row.provider,
      row.model,
    ]);
    const group = groups.get(key) ?? {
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

/** A value's condition on `column`: equal to it, or empty when it is null. */
function sameAs(
  column: Parameters<typeof eq>[0],
  value: string | null
): Condition {
  return value === null ? isNull(column) : eq(column, value);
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
    .where(
      allOf(
        eq(totals.month, group.month),
        sameAs(totals.personId, group.personId),
        eq(totals.taskOwner, group.taskOwner),
        eq(totals.taskName, group.taskName),
        sameAs(totals.provider, group.provider),
        sameAs(totals.model, group.model)
      )
    )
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
    });
    return;
  }
  // Added in the statement, so a total two passes add to at once counts both.
  // Two passes that each found no total both insert one: a month's totals are
  // read by summing every row of a group, so the group still counts once.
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
 * nothing for rows already rolled, which are gone.
 */
export async function rollUpOldUsage(
  db: PluginContext["db"],
  now: Date,
  deadline: Date,
  batch: number = BATCH
): Promise<"done" | "more"> {
  const rows = db.table(usageTable);
  const before = oldestKeptMonth(now);
  for (;;) {
    if (Date.now() >= deadline.getTime()) return "more";
    const page = await db
      .select(usageTable)
      .where(lt(rows.month, before))
      .orderBy(asc(rows.month), asc(rows.id))
      .limit(batch)
      .all();
    if (page.length === 0) return "done";
    for (const group of groupsOf(page)) {
      try {
        await db.transaction(tx => rollGroup(tx, group));
      } catch (error) {
        // Another pass rolled these rows: the next batch reads what is left.
        if (!rolledElsewhere(error)) throw error;
      }
    }
  }
}

/**
 * The clean-up as a job: each night's pass rolls up what it can before the
 * deadline its run gives it, and queues the next pass for the rest, which
 * carries on from what is left. Refused before the plugin has started, so a
 * pass that couldn't run fails and is retried rather than read as done.
 */
export function usageRollupJob(runtime: AIRuntime): JobDefinition {
  return defineJob({
    slug: USAGE_ROLLUP_JOB,
    handler: async (_input, context) => {
      const ledger = ledgerOf(runtime);
      if (ledger === undefined) {
        throw NextlyError.serviceUnavailable({
          publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
          logContext: { reason: "ai-ledger-not-started" },
        });
      }
      const left = await rollUpOldUsage(
        ledger.db,
        context.now,
        context.deadline
      );
      if (left === "more") {
        await ledger.jobs.queue({ task: USAGE_ROLLUP_JOB, input: null });
      }
    },
  });
}
