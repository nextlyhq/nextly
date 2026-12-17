import { alertBudgetsReached } from "../../budgets/notices";
import { runCostMicroUsd } from "../../budgets/price-store";
import { monthOf } from "../../ledger/month";
import { ledgerRowOf, writeLedgerRow } from "../../ledger/record";
import { ledgerOf } from "../../ledger/started";
import { runStartOf } from "../../ledger/started-by";
import type { RecordedRun, RunRecord } from "../types";

import type { StepDeps } from "./deps";

/** What a run nothing was written for answers: no row, and no cost. */
export const NOTHING_RECORDED: RecordedRun = {
  runId: null,
  estimatedCostMicroUsd: null,
};

/**
 * The usage step: the run's row in the ledger, however an admitted run
 * ended, with what it used and its estimated cost at the price in effect
 * that day (null when its model has no price), then an alert for each budget
 * of the run's that has reached 80% or 100% this month. A run refused before
 * it was admitted spent nothing and has no row. Core emits the run's usage
 * event as well, once the pipeline hands back, with the cost answered here,
 * so the event and the row agree. The pipeline's record says `answered` for
 * a run whose answer core then refuses: the event's result is the run's own.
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
  const at = new Date();
  const cost = await runCostMicroUsd(
    ledger.db,
    deps.runtime.options.providers,
    {
      provider: record.provider,
      model: record.model,
      tokensIn: record.usage.tokensIn,
      tokensOut: record.usage.tokensOut,
    },
    at
  );
  const row = ledgerRowOf(record, at, cost, runStartOf(deps));
  if (row === null) return NOTHING_RECORDED;
  const runId = await writeLedgerRow(ledger.db, row);
  await alertBudgetsReached(
    ledger,
    deps.runtime,
    {
      personId: record.personId,
      owner: record.task.owner,
      name: record.task.name,
    },
    monthOf(at)
  );
  return { runId, estimatedCostMicroUsd: cost };
}
