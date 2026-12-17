import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import type { PluginInsert } from "@nextlyhq/plugin-sdk/schema";

import type { RunEnd, RunRecord } from "../pipeline/types";

import { monthOf } from "./month";
import type { RunStart } from "./started-by";
import { addToCounters, counterKeysOf, ensureCounters } from "./spend";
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
    result: RESULT_OF[record.result],
  };
}

/**
 * Writes `row` to the ledger and adds it to its month's spend counters, in
 * one transaction, so a counter never holds a run the ledger lacks, nor
 * misses one it holds. Answers the row's id, the run's id from then on.
 */
export async function writeLedgerRow(
  db: PluginContext["db"],
  row: LedgerRow
): Promise<string> {
  const keys = counterKeysOf(row);
  await ensureCounters(db, row.month, keys);
  return db.transaction(async tx => {
    const written = await tx.insertReturning(usageTable, row);
    await addToCounters(tx, row.month, keys, wholeNumber(row.costMicroUsd));
    return written.id;
  });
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
  db: PluginContext["db"],
  runId: string,
  result: Extract<LedgerResult, "kept" | "discarded">
): Promise<boolean> {
  const table = db.table(usageTable);
  const changed = await db
    .update(usageTable, { result })
    .where(allOf(eq(table.id, runId), eq(table.result, "waiting")));
  return changed > 0;
}
