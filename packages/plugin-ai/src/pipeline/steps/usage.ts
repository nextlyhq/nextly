import { alertBudgetsReached } from "../../budgets/notices";
import { runCostMicroUsd } from "../../budgets/price-store";
import { monthOf } from "../../ledger/month";
import { ledgerRowOf, writeLedgerRow } from "../../ledger/record";
import { runStartOf } from "../../ledger/started-by";
import { ledgerOf } from "../../ledger/started";
import type { RunRecord } from "../types";

import type { StepDeps } from "./deps";

/**
 * The usage step: the run's row in the ledger, however an admitted run
 * ended, with what it used and its estimated cost at the price in effect
 * that day (null when its model has no price), then an alert for each budget
 * of the run's that has reached 80% or 100% this month. A run refused before
 * it was admitted spent nothing and has no row. Core emits the run's usage
 * event as well, once the pipeline hands back; the cost is worked out here,
 * as the record the step is handed is the pipeline's, which the ledger can't
 * add to, so core's event carries no cost of its own. The pipeline's record
 * says `answered` for a run whose answer core then refuses: the event's
 * result is the run's own.
 *
 * A runtime whose plugin never started has no ledger to write to.
 */
export async function recordUsage(
  record: RunRecord,
  deps: StepDeps
): Promise<void> {
  const ledger = ledgerOf(deps.runtime);
  if (ledger === undefined || record.result === "refused") return;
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
  if (row === null) return;
  await writeLedgerRow(ledger.db, row);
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
}
