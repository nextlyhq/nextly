import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { budgetsFor } from "../budgets/rules";
import { budgetStatuses } from "../budgets/status";
import { readBudgets } from "../budgets/store";
import { monthOf } from "../ledger/month";
import type { BudgetNamed } from "../pipeline/errors";

import type { JobTask } from "./job";

/** A monthly budget as it stands for a job. */
export interface BudgetLeft {
  readonly budget: BudgetNamed;
  /** Whether one is set. */
  readonly applies: boolean;
  /** Its limit and what this month left of it; null where none is set, or where they aren't told. */
  readonly limitMicroUsd: number | null;
  readonly leftMicroUsd: number | null;
  /** Whether less is left than the job may cost. */
  readonly over: boolean;
}

/**
 * What somebody who may run bulk jobs, but doesn't manage the AI settings, is
 * told of the site's and the task's budget: its amounts, or only whether the
 * job may cost more than is left. The one place this is decided: the estimate
 * and its screen follow it. Their own budget is always told whole.
 */
export type ToldToOthers = "amounts" | "only-whether-over";
const TOLD_TO_OTHERS: ToldToOthers = "amounts";

/** `budgets` as they are told to somebody who does or doesn't manage the AI settings. */
export function budgetsTold(
  budgets: readonly BudgetLeft[],
  managesSettings: boolean,
  toOthers: ToldToOthers = TOLD_TO_OTHERS
): BudgetLeft[] {
  return budgets.map(each =>
    managesSettings || toOthers === "amounts" || each.budget === "person"
      ? each
      : { ...each, limitMicroUsd: null, leftMicroUsd: null }
  );
}

const BUDGETS: readonly BudgetNamed[] = ["site", "person", "task"];

/** The three budgets a job of `task` for `personId` uses, and what this month left of each. */
export async function budgetsLeft(
  db: PluginContext["db"],
  task: JobTask,
  personId: string,
  costMicroUsd: number | null,
  now: Date
): Promise<BudgetLeft[]> {
  const applied = budgetsFor(await readBudgets(db), { personId, ...task });
  const statuses = await budgetStatuses(db, monthOf(now), applied);
  return BUDGETS.map(budget => {
    const status = statuses.find(each => each.budget.scope.kind === budget);
    if (status === undefined) {
      return {
        budget,
        applies: false,
        limitMicroUsd: null,
        leftMicroUsd: null,
        over: false,
      };
    }
    const { limitMicroUsd } = status.budget;
    const leftMicroUsd = Math.max(0, limitMicroUsd - status.usedMicroUsd);
    return {
      budget,
      applies: true,
      limitMicroUsd,
      leftMicroUsd,
      over: costMicroUsd !== null && costMicroUsd > leftMicroUsd,
    };
  });
}
