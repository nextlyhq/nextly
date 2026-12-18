/**
 * The budget rules: which monthly budgets apply to a run, when an estimate
 * takes one past its limit, the marks the owner is told of, the default
 * estimate, and that a new site has no budget at all.
 */
import { describe, expect, it } from "vitest";

import { AI_PLUGIN_NAME } from "../name";
import { startContext } from "../test-support/start-context";

import {
  budgetsFor,
  DEFAULT_ESTIMATE,
  estimatedTokens,
  firstOverLimit,
  isTestMyKey,
  marksReached,
  NO_BUDGETS,
  percentUsed,
  STORED_BUDGETS,
  TEST_MY_KEY_TASK,
  type Budgets,
} from "./rules";
import { readBudgets } from "./store";

const SUBJECT = { personId: "person-1", owner: "@acme/seo", name: "meta" };

const ALL: Budgets = {
  site: 50_000_000,
  perPerson: 5_000_000,
  tasks: [
    {
      owner: "@acme/seo",
      name: "meta",
      limitMicroUsd: 2_000_000,
      limitSetAt: "2026-12-17T10:02:00.000Z",
    },
    {
      owner: "@acme/seo",
      name: "other",
      limitMicroUsd: 9_000_000,
      limitSetAt: null,
    },
  ],
  siteSetAt: "2026-12-17T10:00:00.000Z",
  perPersonSetAt: "2026-12-17T10:01:00.000Z",
};

describe("a new site's budgets", () => {
  it("are none: no site, per-person or task budget", async () => {
    expect(NO_BUDGETS).toEqual({
      site: null,
      perPerson: null,
      tasks: [],
      siteSetAt: null,
      perPersonSetAt: null,
    });
    // Read from a site whose settings hold nothing, as a new one's do.
    expect(await readBudgets(startContext(undefined).db)).toEqual(NO_BUDGETS);
    expect(budgetsFor(NO_BUDGETS, SUBJECT)).toEqual([]);
  });
});

describe("the budgets that apply to a run", () => {
  it("are the site's, the person's own and the run's task's, in that order", () => {
    expect(budgetsFor(ALL, SUBJECT)).toEqual([
      {
        scope: { kind: "site" },
        limitMicroUsd: 50_000_000,
        limitSetAt: "2026-12-17T10:00:00.000Z",
      },
      {
        scope: { kind: "person", personId: "person-1" },
        limitMicroUsd: 5_000_000,
        limitSetAt: "2026-12-17T10:01:00.000Z",
      },
      {
        scope: { kind: "task", owner: "@acme/seo", name: "meta" },
        limitMicroUsd: 2_000_000,
        limitSetAt: "2026-12-17T10:02:00.000Z",
      },
    ]);
  });

  it("name a task as Nextly does: 100 characters counted as code points, and no more", () => {
    const stored = (name: string) =>
      STORED_BUDGETS.safeParse({
        site: null,
        perPerson: null,
        tasks: [{ owner: "@acme/seo", name, limitMicroUsd: 5 }],
      }).success;
    expect(stored("😀".repeat(100))).toBe(true);
    expect(stored("a".repeat(100))).toBe(true);
    expect(stored("😀".repeat(101))).toBe(false);
    expect(stored("a".repeat(101))).toBe(false);
  });

  it("read budgets stored before each limit's time was kept as set at no known time", () => {
    expect(
      STORED_BUDGETS.parse({
        site: 1_000,
        perPerson: null,
        tasks: [{ owner: "@acme/seo", name: "meta", limitMicroUsd: 5 }],
      })
    ).toEqual({
      site: 1_000,
      perPerson: null,
      tasks: [
        {
          owner: "@acme/seo",
          name: "meta",
          limitMicroUsd: 5,
          limitSetAt: null,
        },
      ],
      siteSetAt: null,
      perPersonSetAt: null,
    });
    // An earlier build's time of the whole save is read and left out.
    expect(
      STORED_BUDGETS.parse({
        site: 1_000,
        perPerson: null,
        tasks: [],
        savedAt: "2026-12-17T10:00:00.000Z",
      })
    ).toEqual({
      site: 1_000,
      perPerson: null,
      tasks: [],
      siteSetAt: null,
      perPersonSetAt: null,
    });
  });

  it("leave out the per-person budget for trusted server code, which acts for no one", () => {
    expect(
      budgetsFor(ALL, { ...SUBJECT, personId: null }).map(each => each.scope)
    ).toEqual([
      { kind: "site" },
      { kind: "task", owner: "@acme/seo", name: "meta" },
    ]);
  });

  it("hold a task's budget to its owner and name: another plugin's task of the same name has none", () => {
    expect(
      budgetsFor(ALL, { ...SUBJECT, owner: "@other/plugin" }).map(
        each => each.scope.kind
      )
    ).toEqual(["site", "person"]);
  });
});

describe("a run's estimate against a budget", () => {
  const site = {
    scope: { kind: "site" as const },
    limitMicroUsd: 1_000,
    limitSetAt: null,
  };
  const task = {
    scope: { kind: "task" as const, owner: "@acme/seo", name: "meta" },
    limitMicroUsd: 500,
    limitSetAt: null,
  };

  it("passes when this month's spend and the estimate reach the limit exactly", () => {
    expect(firstOverLimit([site], [600], 400)).toBeNull();
  });

  it("is refused a micro-dollar past the limit, naming the budget and its spend", () => {
    expect(firstOverLimit([site], [601], 400)).toEqual({
      budget: site,
      spentMicroUsd: 601,
    });
  });

  it("names the first budget it would pass, in the order they apply", () => {
    expect(firstOverLimit([site, task], [100, 450], 100)).toEqual({
      budget: task,
      spentMicroUsd: 450,
    });
  });
});

describe("the marks a budget's use is told at", () => {
  it("are 80% and 100% of its limit, each once reached", () => {
    expect(marksReached(799, 1_000)).toEqual([]);
    expect(marksReached(800, 1_000)).toEqual([80]);
    expect(marksReached(999, 1_000)).toEqual([80]);
    expect(marksReached(1_000, 1_000)).toEqual([80, 100]);
    expect(marksReached(1_500, 1_000)).toEqual([80, 100]);
  });

  it("are none while nothing is spent, even of a limit of zero", () => {
    expect(marksReached(0, 0)).toEqual([]);
    expect(marksReached(1, 0)).toEqual([80, 100]);
  });

  it("show the percentage used rounded down", () => {
    expect(percentUsed(799, 1_000)).toBe(79);
    expect(percentUsed(1_500, 1_000)).toBe(150);
    expect(percentUsed(0, 0)).toBe(0);
  });
});

describe("the tokens a run is estimated at", () => {
  it("are the stated default, 2,000 in and 1,000 out, for a task without a cost hint", () => {
    expect(DEFAULT_ESTIMATE).toEqual({ tokensIn: 2_000, tokensOut: 1_000 });
    expect(estimatedTokens({ version: 1 })).toEqual(DEFAULT_ESTIMATE);
    expect(estimatedTokens(undefined)).toEqual(DEFAULT_ESTIMATE);
  });

  it("are the task's own cost hint where its declaration carries one", () => {
    expect(
      estimatedTokens({ costHint: { inputTokens: 800, outputTokens: 40 } })
    ).toEqual({ tokensIn: 800, tokensOut: 40 });
    // A hint that isn't one is read as no hint.
    expect(estimatedTokens({ costHint: { inputTokens: -1 } })).toEqual(
      DEFAULT_ESTIMATE
    );
  });
});

describe('the task "Test my key" runs', () => {
  it("is the package's own task named test, which no budget holds back", () => {
    expect(TEST_MY_KEY_TASK).toEqual({ owner: AI_PLUGIN_NAME, name: "test" });
    expect(isTestMyKey({ owner: AI_PLUGIN_NAME, name: "test" })).toBe(true);
    // The same name under another owner is any other task.
    expect(isTestMyKey({ owner: "@acme/seo", name: "test" })).toBe(false);
  });
});
