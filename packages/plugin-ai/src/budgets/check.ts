import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { dayOf, monthOf, startsAgainOn } from "../ledger/month";
import { monthSpends } from "../ledger/totals";
import type { AIProviderKind } from "../options";
import { budgetUsedUp, modelNotPriced } from "../pipeline/errors";
import type { PipelineRun } from "../pipeline/types";
import type { ResolvedRole } from "../roles/resolve";

import { formatUsd, type TokenPrice } from "./money";
import { priceOf, readPriceOverrides, type PriceOverride } from "./price-store";
import {
  budgetsFor,
  estimatedTokens,
  estimateMicroUsd,
  firstOverLimit,
  isTestMyKey,
} from "./rules";
import { readBudgets } from "./store";

/** The providers a site configures, as a price is looked up by. */
type Providers = readonly {
  readonly id: string;
  readonly kind: AIProviderKind;
}[];

/**
 * What `run` is estimated to cost before it runs, on `day` (`YYYY-MM-DD`,
 * UTC): its task's tokens (its cost hint, else the stated default) at the
 * dearest price of the role's model and its fallback, since either may
 * answer. Refused with `AI_MODEL_NOT_PRICED` when either has no price, as its
 * cost can't then be held to a budget; a price of zero is a price.
 */
export function runEstimateMicroUsd(
  // Only what the estimate reads: the task's name and declaration, and the
  // role's model and fallback.
  run: {
    readonly task: { readonly owner: string; readonly name: string };
    readonly role: Pick<ResolvedRole, "provider" | "model" | "fallback">;
  },
  providers: Providers,
  overrides: readonly PriceOverride[],
  day: string
): number {
  const task = `${run.task.owner}/${run.task.name}`;
  const targets =
    run.role.fallback === undefined
      ? [run.role]
      : [run.role, run.role.fallback];
  const prices: TokenPrice[] = [];
  for (const target of targets) {
    const price = priceOf(
      providers,
      overrides,
      target.provider,
      target.model,
      day
    );
    if (price === null) {
      throw modelNotPriced(task, target.provider, target.model);
    }
    prices.push(price);
  }
  return estimateMicroUsd(estimatedTokens(run.task), prices);
}

/**
 * Whether `run` may spend at `now`, before anything is read or sent: refused
 * when its estimated cost would take a monthly budget that applies to it
 * (the site's, its person's, its task's) past the limit, or when a budget
 * applies and a model it may call has no price to estimate it with.
 *
 * "Test my key" runs whatever the budgets say. With no budget set, nothing
 * more is read: every run may spend. Two runs checked at once can each find
 * room for themselves alone and both go ahead, so a budget can be passed by
 * up to one run's cost per run in flight; the ledger records what each
 * really cost.
 */
export async function checkRunBudget(
  db: PluginContext["db"],
  providers: Providers,
  run: PipelineRun,
  now: Date
): Promise<void> {
  if (isTestMyKey(run.task)) return;
  const applied = budgetsFor(await readBudgets(db), {
    personId: run.request.personId,
    owner: run.task.owner,
    name: run.task.name,
  });
  if (applied.length === 0) return;
  const estimate = runEstimateMicroUsd(
    run,
    providers,
    await readPriceOverrides(db),
    dayOf(now)
  );
  const month = monthOf(now);
  const spends = await monthSpends(
    db,
    month,
    applied.map(budget => budget.scope)
  );
  const over = firstOverLimit(applied, spends, estimate);
  if (over !== null) {
    throw budgetUsedUp(`${run.task.owner}/${run.task.name}`, {
      budget: over.budget.scope.kind,
      used: formatUsd(over.spentMicroUsd),
      limit: formatUsd(over.budget.limitMicroUsd),
      startsAgain: startsAgainOn(month),
    });
  }
}
