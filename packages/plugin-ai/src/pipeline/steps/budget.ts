import { checkRunBudget } from "../../budgets/check";
import { ledgerOf } from "../../ledger/started";
import type { PipelineRun } from "../types";

import type { StepDeps } from "./deps";

/**
 * The budget step: refuses a run whose estimated cost would take the site's,
 * the person's or the task's monthly budget past its limit, or one a budget
 * applies to whose model has no price, before anything is read or sent. No
 * budget is set by default, so every run may spend until the owner sets one.
 * A runtime whose plugin never started has no budgets to read.
 */
export async function checkBudget(
  run: PipelineRun,
  deps: StepDeps
): Promise<void> {
  const ledger = ledgerOf(deps.runtime);
  if (ledger === undefined) return;
  await checkRunBudget(
    ledger.db,
    deps.runtime.options.providers,
    run,
    new Date()
  );
}
