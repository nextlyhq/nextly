/**
 * What the plan of each AI operation tells the rules that weigh it: how many
 * items it changes, which an agent's limit on a live site is counted by, and
 * that a job nobody agreed to doesn't start. Over stand-ins for the estimate
 * and the suggestion store.
 *
 * What separates a right plan from a plausible wrong one: one that names no
 * items, which is counted as the most an agent may change; a job's that names
 * one, though it asks for many; and a job refused only once it was let go
 * ahead, which spends the agent's count on a job that never started.
 */
import type {
  AITaskOfPlugin,
  OperationAICaller,
  OperationDefinition,
} from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { AIRuntime } from "../../runtime";
import { suggestionOperations } from "../suggestions/operations";

import { runJobOperation } from "./many";
import { runTaskOperation, taskText } from "./one";

const CONFIRM = `${"a".repeat(64)}.${"b".repeat(32)}`;
const told = vi.hoisted(() => ({
  cost: 1_200 as number | null,
  overBudget: null as string | null,
  started: 0,
  goesLive: false,
}));

vi.mock("@nextlyhq/plugin-sdk", async original => ({
  ...(await original<Record<string, unknown>>()),
  runAITaskAs: () => Promise.resolve({ output: { cached: false } }),
  checkBulkAIJobAs: () => Promise.resolve(),
}));
vi.mock("../../bulk/started", () => ({ bulkSiteOf: () => ({ db: {} }) }));
vi.mock("../../bulk/budgets", () => ({ assertRoom: () => Promise.resolve() }));
vi.mock("../../bulk/price", () => ({
  entryCostOf: () => Promise.resolve(told.cost),
  costKept: (cost: unknown) => cost,
}));
vi.mock("../../bulk/estimate", async original => ({
  ...(await original<Record<string, unknown>>()),
  knownTask: () => ({ role: "writer", declaration: {} }),
  estimateJob: (_db: unknown, _runtime: unknown, _who: unknown, asked: Asked) =>
    Promise.resolve({
      entries: asked.entries.length,
      toSend: asked.entries.length,
      saved: 0,
      cannotRun: 0,
      provider: "stub",
      model: "small",
      costMicroUsd: told.cost,
      overBudget: told.overBudget,
      confirm: CONFIRM,
    }),
}));
vi.mock("../../bulk/start", () => ({
  planConfirmed: () =>
    Promise.resolve({
      entryCost: told.cost,
      role: { provider: "stub", model: "small" },
    }),
  startConfirmed: () => {
    told.started += 1;
    return Promise.reject(new Error("a job was started"));
  },
}));
vi.mock("../../bulk/view", () => ({ jobOf: () => null, jobView: () => null }));
vi.mock("../../suggestions/started", () => ({ suggestionsOf: () => ({}) }));
vi.mock("../../suggestions/shown", () => ({ shownSuggestions: () => [] }));
vi.mock("../../suggestions/store", () => ({ waitingFor: () => [] }));
vi.mock("../../suggestions/decide", () => {
  const row = {
    id: "s1",
    field: "summary",
    collection: "posts",
    entryId: "p1",
  };
  return {
    SEEN: { seenHash: z.string(), goesLive: z.boolean().default(false) },
    suggestionToDismiss: () => Promise.resolve(row),
    suggestionToAccept: () =>
      Promise.resolve({ row, found: { goesLive: told.goesLive } }),
  };
});

interface Asked {
  readonly entries: readonly string[];
}

const runtime = {
  role: () => Promise.resolve({ provider: "stub", model: "small" }),
} as unknown as AIRuntime;
const caller: OperationAICaller = {
  identity: () => Promise.resolve({ user: { id: "ada" } }) as never,
  agent: { id: "pass-1", name: "Docs agent" },
  holds: () => Promise.resolve(true),
};
const task = (over: Partial<AITaskOfPlugin> = {}): AITaskOfPlugin => ({
  owner: "@acme/summaries",
  name: "summary",
  version: 1,
  title: "Summary",
  description: "Sums an entry up.",
  input: z.object({}),
  output: z.object({ summary: z.string() }),
  role: "writer",
  instructions: "Sum it up.",
  resultGoesTo: "suggestion",
  bulk: true,
  ...over,
});

/** The plan `op` makes for `input`: of a dry run, or of a run about to go ahead. */
async function planOf(
  op: OperationDefinition | undefined,
  input: unknown,
  { dryRun }: { dryRun: boolean }
) {
  if (op?.plan === undefined) throw new Error("it makes no plan");
  const context = {
    door: "site",
    access: { kind: "person", person: { id: "ada", name: "Ada" } },
    site: null,
    aiCaller: caller,
    ...(dryRun ? { dryRun } : {}),
  };
  return op.plan(context as never, input);
}

const PLACE = { collection: "posts", id: "p1", field: "summary", input: {} };
const JOB = { collection: "posts", field: "summary", entries: ["p1", "p2"] };
const decided = (name: string) =>
  suggestionOperations(runtime).find(op => op.id === `ai.suggestions.${name}`);

beforeEach(() => {
  told.cost = 1_200;
  told.overBudget = null;
  told.started = 0;
  told.goesLive = false;
});

describe("the plan of an AI operation", () => {
  it.each(["suggestion", "draft", "caller"] as const)(
    "names one item for one run of a task whose result goes to: %s",
    async resultGoesTo => {
      const op = runTaskOperation(runtime, task({ resultGoesTo }));
      for (const dryRun of [true, false]) {
        const plan = await planOf(op, PLACE, { dryRun });
        expect(plan.summary?.count).toBe(1);
        expect(plan.removesForGood).toBe(false);
      }
    }
  );

  it("names one item for a suggestion accepted or dismissed", async () => {
    for (const name of ["accept", "dismiss"]) {
      const plan = await planOf(
        decided(name),
        { id: "s1", seenHash: "", goesLive: false },
        { dryRun: false }
      );
      expect(plan.summary?.count, name).toBe(1);
    }
  });

  it("names no items for a job, which is then counted as the most an agent may change", async () => {
    const plan = await planOf(
      runJobOperation(runtime, task()),
      { ...JOB, confirm: CONFIRM },
      { dryRun: false }
    );
    expect(plan.summary).toBeUndefined();
  });
});

describe("a job nobody agreed to", () => {
  it("is refused as it is planned, with its estimate, and only a dry run is shown that plan", async () => {
    const op = runJobOperation(runtime, task());
    const shown = await planOf(op, JOB, { dryRun: true });
    expect(shown.steps.join("\n")).toContain(`--confirm ${CONFIRM}`);
    await expect(planOf(op, JOB, { dryRun: false })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      publicMessage: expect.stringMatching(
        /2 entries .*\$0\.0012.*Nothing was started.*--confirm /
      ) as string,
    });
    expect(told.started).toBe(0);
  });

  it("says in words what it costs without a price, and which budget has too little left", async () => {
    told.cost = null;
    told.overBudget = "site";
    const { steps } = await planOf(runJobOperation(runtime, task()), JOB, {
      dryRun: true,
    });
    const text = steps.join("\n");
    expect(text).toContain("the site's monthly AI budget");
    expect(text).not.toMatch(/\bat the most, at\b|\(site\)/);
    const agreed = await planOf(
      runJobOperation(runtime, task()),
      { ...JOB, confirm: CONFIRM },
      { dryRun: false }
    );
    expect(agreed.steps.join("\n")).not.toMatch(/at the most, at/);
    expect(agreed.steps.join("\n")).toContain("the model has no price");
  });
});

describe("what a model answered, as text", () => {
  it("holds no character that steers a terminal", () => {
    const text = taskText({
      result: { alt: "a\u009b31mred\u202e\u001b[2J" },
      suggestion: null,
      draft: null,
      estimate: { provider: "p", model: "m", costMicroUsd: 1, saved: false },
      cost: { model: "m", tokensIn: 1, tokensOut: 1, costMicroUsd: 1 },
    }).join("\n");
    expect(text).toContain("\\u009b31mred\\u202e\\u001b[2J");
    for (const steers of ["\u009b", "\u202e", "\u001b"]) {
      expect(text).not.toContain(steers);
    }
  });
});
