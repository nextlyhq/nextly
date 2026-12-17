import { checkRunBudget } from "../../budgets/check";
import { noteRunStart } from "../../ledger/started-by";
import { ledgerOf } from "../../ledger/started";
import type { PipelineRun } from "../types";

import type { StepDeps } from "./deps";

/**
 * The budget step: refuses a run whose estimated cost would take the site's,
 * the person's or the task's monthly budget past its limit, or one a budget
 * applies to whose model has no price, before anything is read or sent. No
 * budget is set by default, so every run may spend until the owner sets one.
 * A runtime whose plugin never started has no budgets to read.
 *
 * It first notes how the run started, from the request only this step and
 * the ones before it see, for the run's ledger row; `deps` is made for this
 * run alone, so the usage step reads back this run's note and no other's.
 */
export async function checkBudget(
  run: PipelineRun,
  deps: StepDeps
): Promise<void> {
  noteRunStart(deps, run.request);
  const ledger = ledgerOf(deps.runtime);
  if (ledger === undefined) return;
  await checkRunBudget(
    ledger.db,
    deps.runtime.options.providers,
    run,
    new Date()
  );
}
