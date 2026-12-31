/**
 * What of a budget is told to whom: the one switch the estimate and its screen
 * follow. A wrong switch would tell the site's spending to somebody who may
 * not manage it, or keep a person's own from them.
 */
import { describe, expect, it } from "vitest";

import { budgetsTold, type BudgetLeft } from "./budgets";

const set = (budget: BudgetLeft["budget"], over: boolean): BudgetLeft => ({
  budget,
  applies: true,
  limitMicroUsd: 20_000_000,
  leftMicroUsd: 7_600_000,
  over,
});
const ALL = [set("site", true), set("person", false), set("task", false)];

describe("the budgets a job's estimate tells", () => {
  it("are whole for whoever manages the AI settings, whatever others are told", () => {
    expect(budgetsTold(ALL, true, "only-whether-over")).toEqual(ALL);
  });

  it("keep the site's and the task's amounts from others where they are told only whether it is over", () => {
    expect(budgetsTold(ALL, false, "only-whether-over")).toEqual([
      { ...set("site", true), limitMicroUsd: null, leftMicroUsd: null },
      // Their own spending is theirs to know.
      set("person", false),
      { ...set("task", false), limitMicroUsd: null, leftMicroUsd: null },
    ]);
  });

  it("are whole for others too where they are told the amounts", () => {
    expect(budgetsTold(ALL, false, "amounts")).toEqual(ALL);
  });
});
