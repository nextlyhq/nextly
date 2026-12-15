import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { dayOf, monthOf, startsAgainOn } from "../ledger/month";
import { monthSpends } from "../ledger/totals";
import type { AIProviderKind } from "../options";
import { budgetUsedUp, modelNotPriced } from "../pipeline/errors";
import type { PipelineRun } from "../pipeline/types";

import { formatUsd, type TokenPrice } from "./money";
import { priceOf, readPriceOverrides } from "./price-store";
import {
  budgetsFor,
  estimatedTokens,
  estimateMicroUsd,
  firstOverLimit,
  isTestMyKey,
} from "./rules";
import { readBudgets } from "./store";

/**
 * Whether `run` may spend at `now`, before anything is read or sent: refused
 * when its estimated cost would take a monthly budget that applies to it
 * (the site's, its person's, its task's) past the limit, or when a budget
 * applies and a model it may call has no price to estimate it with.
 *
 * The estimate is the task's tokens (its cost hint, else the stated default)
 * at the dearest price of the role's model and its fallback, since either
 * may answer. "Test my key" runs whatever the budgets say. With no budget
 * set, nothing more is read: every run may spend.
 */
export async function checkRunBudget(
  db: PluginContext["db"],
  providers: readonly { readonly id: string; readonly kind: AIProviderKind }[],
  run: PipelineRun,
  now: Date
): Promise<void> {
  const task = `${run.task.owner}/${run.task.name}`;
  if (isTestMyKey(run.task)) return;
  const applied = budgetsFor(await readBudgets(db), {
    personId: run.request.personId,
    owner: run.task.owner,
    name: run.task.name,
  });
  if (applied.length === 0) return;
  const overrides = await readPriceOverrides(db);
  const day = dayOf(now);
  const prices: TokenPrice[] = [];
  for (const target of [run.role, ...(run.role.fallback ? [run.role.fallback] : [])]) {
    const price = priceOf(providers, overrides, target.provider, target.model, day);
    if (price === null) throw modelNotPriced(task, target.provider, target.model);
    prices.push(price);
  }
  const estimate = estimateMicroUsd(
    estimatedTokens(run.request.declaration),
    prices
  );
  const month = monthOf(now);
  const spends = await monthSpends(
    db,
    month,
    applied.map(budget => budget.scope)
  );
  const over = firstOverLimit(applied, spends, estimate);
  if (over !== null) {
    throw budgetUsedUp(task, {
      budget: over.budget.scope.kind,
      used: formatUsd(over.spentMicroUsd),
      limit: formatUsd(over.budget.limitMicroUsd),
      startsAgain: startsAgainOn(month),
    });
  }
}
