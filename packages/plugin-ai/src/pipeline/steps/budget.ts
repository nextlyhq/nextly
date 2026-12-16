import type { PipelineRun } from "../types";

import type { StepDeps } from "./deps";

/**
 * The budget step: refuses a run whose estimated cost would take the site's,
 * the person's or the task's monthly budget past its limit, before anything
 * is read or sent. No budget is set by default, and budgets aren't kept yet,
 * so every run may spend.
 */
export function checkBudget(_run: PipelineRun, _deps: StepDeps): Promise<void> {
  return Promise.resolve();
}
