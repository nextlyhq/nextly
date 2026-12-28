import { checkRunBudget } from "../../budgets/check";
import { estimatedTokens, tokensOfTexts } from "../../budgets/rules";
import { ledgerOf } from "../../ledger/started";
import { noteRunStart } from "../../ledger/started-by";
import type { ModelRequest, PipelineRun } from "../types";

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

/**
 * The tokens `request` is estimated at: what it sends (its instruction and
 * data parts, and the answer's shape where it asks for one), by the
 * package's one rule for text, and the task's output allowance.
 */
function requestTokens(
  run: PipelineRun,
  request: ModelRequest
): { tokensIn: number; tokensOut: number } {
  return {
    tokensIn: tokensOfTexts([
      request.instructions,
      request.data,
      request.shape === undefined ? "" : JSON.stringify(request.shape),
    ]),
    tokensOut: estimatedTokens(run.task).tokensOut,
  };
}

/**
 * The budget step again, once the run's content is gathered and its request
 * built, before anything is sent: the request priced at its real input size
 * and the task's output allowance ({@link requestTokens}), so a long input
 * the first check's estimate couldn't see is refused before it costs
 * anything. Where a budget applies, the request goes out with its output
 * capped at that allowance, so the run can't cost more than it was priced
 * at; with none, it goes as it was, and a long answer isn't cut short on a
 * site that set no budget.
 */
export async function checkRequestBudget(
  run: PipelineRun,
  request: ModelRequest,
  deps: StepDeps
): Promise<ModelRequest> {
  const ledger = ledgerOf(deps.runtime);
  if (ledger === undefined) return request;
  const tokens = requestTokens(run, request);
  const budgeted = await checkRunBudget(
    ledger.db,
    deps.runtime.options.providers,
    run,
    new Date(),
    tokens
  );
  return budgeted ? { ...request, maxOutputTokens: tokens.tokensOut } : request;
}
