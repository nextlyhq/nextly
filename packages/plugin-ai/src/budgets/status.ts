import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { monthSpends } from "../ledger/spend";

import {
  marksReached,
  percentUsed,
  type AppliedBudget,
  type BudgetMark,
  type Budgets,
} from "./rules";

/** One budget's use in a month, as the usage route answers it. Every amount is an estimate. */
export interface BudgetStatus {
  readonly budget: AppliedBudget;
  readonly usedMicroUsd: number;
  /** Of the limit, as a whole percentage rounded down. */
  readonly percent: number;
  /** The marks (80% and 100%) its use has reached this month. */
  readonly marksReached: readonly BudgetMark[];
}

/**
 * The budgets that can be told about in a month: the site's, the per-person
 * budget for each of `personIds` (the people who used AI that month), and
 * each task's.
 */
export function budgetsInMonth(
  budgets: Budgets,
  personIds: readonly string[]
): AppliedBudget[] {
  const applied: AppliedBudget[] = [];
  if (budgets.site !== null) {
    applied.push({
      scope: { kind: "site" },
      limitMicroUsd: budgets.site,
      limitSetAt: budgets.siteSetAt,
    });
  }
  if (budgets.perPerson !== null) {
    for (const personId of personIds) {
      applied.push({
        scope: { kind: "person", personId },
        limitMicroUsd: budgets.perPerson,
        limitSetAt: budgets.perPersonSetAt,
      });
    }
  }
  for (const task of budgets.tasks) {
    applied.push({
      scope: { kind: "task", owner: task.owner, name: task.name },
      limitMicroUsd: task.limitMicroUsd,
      limitSetAt: task.limitSetAt,
    });
  }
  return applied;
}

/** How much of each of `applied` is used in `month`, from the spend counters. */
export async function budgetStatuses(
  db: PluginContext["db"],
  month: string,
  applied: readonly AppliedBudget[]
): Promise<BudgetStatus[]> {
  const spends = await monthSpends(
    db,
    month,
    applied.map(budget => budget.scope)
  );
  return applied.map((budget, index) => {
    const usedMicroUsd = spends[index] ?? 0;
    return {
      budget,
      usedMicroUsd,
      percent: percentUsed(usedMicroUsd, budget.limitMicroUsd),
      marksReached: marksReached(usedMicroUsd, budget.limitMicroUsd),
    };
  });
}
