import type { PluginContext } from "@nextlyhq/plugin-sdk";

import {
  dayOf,
  monthOf,
  secondsUntilNextMonth,
  startsAgainOn,
} from "../ledger/month";
import { monthSpends } from "../ledger/spend";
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
  // Only what the estimate reads: the task's name and declaration, the
  // role's model and fallback, and the tokens where they are known ahead
  // (an embedding's texts), in place of the task's estimate.
  run: {
    readonly task: { readonly owner: string; readonly name: string };
    readonly role: Pick<ResolvedRole, "provider" | "model" | "fallback">;
    readonly tokens?: { readonly tokensIn: number; readonly tokensOut: number };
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
  return estimateMicroUsd(run.tokens ?? estimatedTokens(run.task), prices);
}

/** What a budget check is asked about: a run of a task, or an embedding. */
export interface SpendAsked {
  readonly task: { readonly owner: string; readonly name: string };
  readonly role: Pick<ResolvedRole, "provider" | "model" | "fallback">;
  readonly personId: string | null;
  readonly tokens?: { readonly tokensIn: number; readonly tokensOut: number };
}

/**
 * Whether what `asked` would spend at `now` fits, before anything is
 * sent: refused when its estimated cost would take a monthly budget that
 * applies to it (the site's, its person's, its task's) past the limit, or
 * when a budget applies and a model it may call has no price to estimate it
 * with. The one check, for a task's run and an embedding alike.
 *
 * With no budget set, nothing more is read: everything may spend. Two
 * checked at once can each find room for themselves alone and both go
 * ahead, so a budget can be passed by up to one run's cost per run in
 * flight; the ledger records what each really cost.
 *
 * Answers whether a budget applies, so a run held to one can be held to
 * the size it was priced at.
 */
export async function checkSpend(
  db: PluginContext["db"],
  providers: Providers,
  asked: SpendAsked,
  now: Date
): Promise<boolean> {
  const applied = budgetsFor(await readBudgets(db), {
    personId: asked.personId,
    owner: asked.task.owner,
    name: asked.task.name,
  });
  if (applied.length === 0) return false;
  const estimate = runEstimateMicroUsd(
    asked,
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
    throw budgetUsedUp(`${asked.task.owner}/${asked.task.name}`, {
      budget: over.budget.scope.kind,
      used: formatUsd(over.spentMicroUsd),
      limit: formatUsd(over.budget.limitMicroUsd),
      startsAgain: startsAgainOn(month),
      retryAfterSeconds: secondsUntilNextMonth(now),
      measured: asked.tokens !== undefined,
    });
  }
  return true;
}

/**
 * Whether `run` may spend at `now` ({@link checkSpend}): before anything is
 * read, at the task's estimate, and again before anything is sent, at
 * `tokens`, the size of what it would send. Every task's run is held to
 * the budgets, "Test my key"'s too. Answers whether a budget applies.
 */
export async function checkRunBudget(
  db: PluginContext["db"],
  providers: Providers,
  run: PipelineRun,
  now: Date,
  tokens?: { readonly tokensIn: number; readonly tokensOut: number }
): Promise<boolean> {
  return checkSpend(
    db,
    providers,
    {
      task: run.task,
      role: run.role,
      personId: run.request.personId,
      ...(tokens === undefined ? {} : { tokens }),
    },
    now
  );
}
