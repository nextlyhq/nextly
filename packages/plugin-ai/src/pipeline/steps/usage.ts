import { alertMarksCrossed } from "../../budgets/notices";
import { runCostMicroUsd } from "../../budgets/price-store";
import { monthOf } from "../../ledger/month";
import {
  ledgerRowOf,
  writeLedgerRow,
  type LedgerRow,
} from "../../ledger/record";
import { newRunId } from "../../ledger/run-id";
import { ledgerOf, type LedgerSite } from "../../ledger/started";
import { runStartOf } from "../../ledger/started-by";
import type { AIRuntime } from "../../runtime";
import { settleRunOf } from "../../suggestions/store";
import type { RecordedRun, RunRecord } from "../types";

import type { StepDeps } from "./deps";

/** What a run nothing was written for answers: no row, and no cost. */
export const NOTHING_RECORDED: RecordedRun = {
  runId: null,
  estimatedCostMicroUsd: null,
};

/** What a run or an embedding spent, as its cost and its budgets read it. */
export interface Spent {
  readonly provider: string;
  readonly model: string;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly personId: string | null;
  readonly owner: string;
  readonly name: string;
}

/** The name an error is logged by: its class and its database code, never its message, which may quote what was written. */
function errorName(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const fields: Record<string, unknown> = { ...error };
  const code = fields["code"];
  return typeof code === "string" || typeof code === "number"
    ? `${error.name} ${code}`
    : error.name;
}

/**
 * Records what a run or an embedding spent, under `givenId` where the run
 * made its id when it began (a new one otherwise): its estimated cost at the price
 * in effect that day (null when its model has no price, or the prices can't
 * be read), its ledger row made by `rowOf` and written with its spend
 * counters, then an alert for each budget mark the write took a budget
 * across. Answers the row's id and its cost.
 *
 * The row's id is made first, so a write that fails, after the database's
 * own retry of a lost lock race, is logged by it, at error level, with the
 * task and the error's name and code alone, never content; the failure is
 * then thrown, for the caller to note on the run without failing it.
 */
export async function recordSpend(
  ledger: LedgerSite,
  runtime: AIRuntime,
  spent: Spent,
  rowOf: (at: Date, costMicroUsd: number | null) => LedgerRow | null,
  givenId?: string
): Promise<RecordedRun> {
  const at = new Date();
  const runId = givenId ?? newRunId(at.getTime());
  try {
    const cost = await runCostMicroUsd(
      ledger.db,
      runtime.options.providers,
      spent,
      at
    );
    const row = rowOf(at, cost);
    if (row === null) return NOTHING_RECORDED;
    const written = await writeLedgerRow(ledger.db, { ...row, id: runId });
    await alertMarksCrossed(
      ledger,
      runtime,
      { personId: spent.personId, owner: spent.owner, name: spent.name },
      monthOf(at),
      { costMicroUsd: cost ?? 0, costsAfter: written.costsAfter }
    );
    return { runId, estimatedCostMicroUsd: cost };
  } catch (error) {
    ledger.logger.error("An AI run's usage row could not be written", {
      kind: "ai-usage-row-not-written",
      runId,
      task: `${spent.owner}/${spent.name}`,
      error: errorName(error),
    });
    throw error;
  }
}

/**
 * The usage step: the run's row in the ledger, however an admitted run
 * ended, with what it used and its estimated cost, then an alert for each
 * budget mark it crossed ({@link recordSpend}). A run refused before it was
 * admitted spent nothing and has no row. Core emits the run's usage event as
 * well, once the pipeline hands back, with the cost answered here, so the
 * event and the row agree. The pipeline's record says `answered` for a run
 * whose answer core then refuses: the event's result is the run's own.
 *
 * Answers the row's id and its cost; a runtime whose plugin never started
 * has no ledger to write to, and answers {@link NOTHING_RECORDED}.
 */
export async function recordUsage(
  record: RunRecord,
  deps: StepDeps
): Promise<RecordedRun> {
  const ledger = ledgerOf(deps.runtime);
  if (ledger === undefined || record.result === "refused") {
    return NOTHING_RECORDED;
  }
  const recorded = await recordSpend(
    ledger,
    deps.runtime,
    {
      provider: record.provider,
      model: record.model,
      tokensIn: record.usage.tokensIn,
      tokensOut: record.usage.tokensOut,
      personId: record.personId,
      owner: record.task.owner,
      name: record.task.name,
    },
    (at, cost) => ledgerRowOf(record, at, cost, runStartOf(deps)),
    // The id the run was given when it began, which a suggestion it kept
    // already names.
    record.runId
  );
  // A suggestion decided before its run's row existed (replaced by a newer
  // run's, or accepted) had its decision fall on no row: the row, written
  // waiting, is brought in line with the suggestion as it is now.
  if (
    recorded.runId !== null &&
    record.awaitsReview &&
    record.suggestionId !== null
  ) {
    try {
      await settleRunOf(ledger.db, record.suggestionId, recorded.runId);
    } catch (error) {
      // The row is written, and the run is answered with it. The row stays
      // waiting until its suggestion's next decision settles it; where that
      // decision already came, the log names the row left waiting.
      ledger.logger.error("An AI run's row could not be settled", {
        kind: "ai-run-row-not-settled",
        runId: recorded.runId,
        suggestionId: record.suggestionId,
        error: errorName(error),
      });
    }
  }
  return recorded;
}
