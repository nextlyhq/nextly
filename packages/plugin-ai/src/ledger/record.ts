import type { PluginContext, PluginTransaction } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import type { PluginInsert } from "@nextlyhq/plugin-sdk/schema";

import type { RunEnd, RunRecord } from "../pipeline/types";

import { monthOf } from "./month";
import { newRunId } from "./run-id";
import { addToCounters, counterKeysOf, ensureCounters } from "./spend";
import type { RunStart } from "./started-by";
import { usageTable } from "./tables";
import { allOf, wholeNumber } from "./totals";

/**
 * How a run ended, as the ledger keeps it: its answer kept, the cache's
 * answer used, or failed after it was admitted; or, for a run whose answer
 * waits for a person's review, waiting, then kept or discarded once they
 * decide. A run refused before it was admitted spent nothing and has no row.
 */
type LedgerResult = "kept" | "cached" | "failed" | "waiting" | "discarded";

/** The row's result for each way an admitted run ends. */
const RESULT_OF: Readonly<Record<Exclude<RunEnd, "refused">, LedgerResult>> = {
  answered: "kept",
  cached: "cached",
  failed: "failed",
};

/** A ledger row as it is written; `ctx.db` gives it its id. */
export type LedgerRow = PluginInsert<typeof usageTable>;

/**
 * The ledger row for a run that ended as `record` says, at `at`, costing
 * `costMicroUsd` (null when its model has no price), or null for a run
 * refused before it was admitted, which spent nothing. Only what ran, what it
 * used, what it cost, who it was for and how it ended: never a prompt, the
 * content sent, or the answer, none of which the record carries either.
 */
export function ledgerRowOf(
  record: RunRecord,
  at: Date,
  costMicroUsd: number | null,
  start: RunStart
): LedgerRow | null {
  if (record.result === "refused") return null;
  // An answered run whose result waits for a person's review (a suggestion)
  // waits too, until they accept or dismiss it. A cached one stays cached:
  // the suggestion holds the decision.
  const result: LedgerResult =
    record.result === "answered" && record.awaitsReview
      ? "waiting"
      : RESULT_OF[record.result];
  return {
    at,
    month: monthOf(at),
    taskOwner: record.task.owner,
    taskName: record.task.name,
    taskVersion: record.task.version,
    provider: record.provider,
    model: record.model,
    role: record.role,
    tokensIn: record.usage.tokensIn,
    tokensOut: record.usage.tokensOut,
    costMicroUsd,
    personId: record.personId,
    agentId: record.agentId,
    startedBy: start.startedBy,
    jobId: start.jobId,
    result,
  };
}

/** A written ledger row: its id, and each of its counters' cost after it. */
export interface WrittenRow {
  readonly id: string;
  /** By counter scope, read under the lock the row's add took. */
  readonly costsAfter: ReadonlyMap<string, number>;
}

/** The database error codes of a lost lock race: a deadlock, or a serialization failure. */
const LOCK_CONFLICT_CODES = new Set([
  "40P01",
  "40001",
  "1213",
  "ER_LOCK_DEADLOCK",
]);

/**
 * Whether `error`, or an error it was caused by, is a transaction the
 * database ended to settle a lock race (a deadlock, a serialization
 * failure), which goes through when tried again: as Nextly classifies it
 * (`kind`), or by the database's own code.
 */
export function isLockConflict(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    const fields: Record<string, unknown> = { ...current };
    if (
      fields["kind"] === "deadlock" ||
      fields["kind"] === "serialization-failure" ||
      (typeof fields["code"] === "string" &&
        LOCK_CONFLICT_CODES.has(fields["code"])) ||
      fields["errno"] === 1213
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * Writes `row` to the ledger and adds it to its month's spend counters, in
 * one transaction, so a counter never holds a run the ledger lacks, nor
 * misses one it holds. The row's id is the one given, or a new one made
 * before the write, so the run is named even if the write fails. A
 * transaction the database ended to settle a lock race is tried once more,
 * whole: nothing of the first try was kept.
 */
export async function writeLedgerRow(
  db: PluginContext["db"],
  row: LedgerRow
): Promise<WrittenRow> {
  const id = row.id ?? newRunId();
  const keys = counterKeysOf(row);
  await ensureCounters(db, row.month, keys);
  const write = () =>
    db.transaction(async tx => {
      await tx.insert(usageTable, { ...row, id });
      const costsAfter = await addToCounters(
        tx,
        row.month,
        keys,
        wholeNumber(row.costMicroUsd)
      );
      return { id, costsAfter };
    });
  try {
    return await write();
  } catch (error) {
    if (!isLockConflict(error)) throw error;
    return write();
  }
}

/**
 * A waiting run's result once a person decided: its answer kept or
 * discarded. Only a row still waiting changes, in one guarded statement, so
 * a decision made twice, or one for a run that never waited, changes
 * nothing. Answers whether the row changed.
 *
 * The spend counters take no part: a run's cost was spent when the model
 * answered, and counted then, whether its answer is later kept or
 * discarded, so a decision changes neither the month's spend nor its runs.
 */
export async function updateRunResult(
  // A transaction where the decision is written beside what it settles.
  db: PluginContext["db"] | PluginTransaction,
  runId: string,
  result: Extract<LedgerResult, "kept" | "discarded">
): Promise<boolean> {
  const table = db.table(usageTable);
  const changed = await db
    .update(usageTable, { result })
    .where(allOf(eq(table.id, runId), eq(table.result, "waiting")));
  return changed > 0;
}
