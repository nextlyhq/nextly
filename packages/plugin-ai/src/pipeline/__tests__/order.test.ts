/**
 * A run takes its steps in one order: permissions before anything is read or
 * sent, the content and then the site's instructions for it, the cache, the
 * budget where no saved answer was found, the request, the call, the
 * check of the answer by core's own check, the cache's keep, the result, and
 * the record last.
 * Every step is a stub here that notes its name, so the order is what the
 * pipeline itself does, and a step filled in later takes the same place.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { probePipeline, runPipeline } from "../run";
import type {
  HandedAnswer,
  PipelineRun,
  PipelineSteps,
  RunRecord,
} from "../types";

import { altTextTask, noTracer, requestFor } from "./fixtures";
import { NOTHING_RECORDED } from "../steps/usage";

const TASK = altTextTask({ version: 3 });

const RUN: PipelineRun = {
  request: { ...requestFor(TASK), target: null },
  task: TASK,
  role: {
    role: "fast",
    provider: "box",
    model: "m1",
    tested: "untested",
    setIn: "config",
  },
  startedAt: 0,
};

const HANDED: HandedAnswer = {
  answer: { alt: "A red bicycle." },
};

/** Every step as a stub noting its name; `overrides` changes what one does. */
function recording(overrides: Partial<PipelineSteps> = {}): {
  steps: PipelineSteps;
  taken: string[];
  records: RunRecord[];
} {
  const taken: string[] = [];
  const records: RunRecord[] = [];
  const note =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      taken.push(name);
      return fn(...args);
    };
  const base: PipelineSteps = {
    permissions: () => Promise.resolve(),
    budget: () => Promise.resolve(),
    instructions: () => Promise.resolve([]),
    data: () =>
      Promise.resolve({ content: { input: RUN.request.input }, leftOut: [] }),
    cacheLook: () => Promise.resolve(undefined),
    request: () => ({ instructions: "i", data: "d" }),
    spend: (_run, request) => Promise.resolve(request),
    call: () =>
      Promise.resolve({
        answer: { alt: "A red bicycle." },
        usage: {
          model: "m1",
          tokensIn: 11,
          tokensOut: 7,
          estimatedCostMicroUsd: null,
        },
        answeredBy: { provider: "box", model: "m1", tested: "untested" },
      }),
    check: () =>
      Promise.resolve({ verdict: "passed", output: { alt: "A red bicycle." } }),
    cacheKeep: () => Promise.resolve(),
    result: () => Promise.resolve(undefined),
    usage: record => {
      records.push(record);
      return Promise.resolve(NOTHING_RECORDED);
    },
  };
  const merged = { ...base, ...overrides };
  const steps = Object.fromEntries(
    Object.entries(merged).map(([name, fn]) => [
      name,
      note(name, fn as (...args: unknown[]) => unknown),
    ])
  ) as unknown as PipelineSteps;
  return { steps, taken, records };
}

describe("the order a run takes its steps in", () => {
  it("checks, gathers the content and then its instructions, looks in the cache, asks the budget, builds, calls, checks the answer with core, keeps it, hands the result and records, in that order", async () => {
    const { steps, taken, records } = recording();
    const outcome = await runPipeline(RUN, steps, noTracer);

    expect(taken).toEqual([
      "permissions",
      "data",
      "instructions",
      "cacheLook",
      "budget",
      "request",
      "spend",
      "call",
      "check",
      "cacheKeep",
      "result",
      "usage",
    ]);
    expect(outcome).toEqual({
      output: { alt: "A red bicycle." },
      usage: {
        model: "m1",
        tokensIn: 11,
        tokensOut: 7,
        estimatedCostMicroUsd: null,
        fieldsLeftOut: 0,
      },
    });
    expect(records).toMatchObject([
      { result: "answered", provider: "box", model: "m1", code: null },
    ]);
  });

  it("answers from the cache, checked as a fresh answer is, without asking a budget, building a request or calling the model", async () => {
    const { steps, taken, records } = recording({
      cacheLook: () => Promise.resolve(HANDED),
    });
    const outcome = await runPipeline(RUN, steps, noTracer);

    expect(taken).toEqual([
      "permissions",
      "data",
      "instructions",
      "cacheLook",
      "check",
      "result",
      "usage",
    ]);
    expect(outcome.usage).toMatchObject({ tokensIn: 0, tokensOut: 0 });
    expect(records).toMatchObject([{ result: "cached" }]);
  });

  it.each([
    ["permissions", ["permissions", "usage"]],
    [
      "budget",
      ["permissions", "data", "instructions", "cacheLook", "budget", "usage"],
    ],
  ] as const)(
    "refused at %s, sends nothing, and records the refusal",
    async (step, expected) => {
      const refusal = new NextlyError({
        code: "AI_RESULT_TARGET_UNAVAILABLE",
        publicMessage: "refused",
      });
      const { steps, taken, records } = recording({
        [step]: () => Promise.reject(refusal),
      });
      await expect(runPipeline(RUN, steps, noTracer)).rejects.toBe(refusal);

      expect(taken).toEqual(expected);
      expect(records).toMatchObject([
        { result: "refused", code: "AI_RESULT_TARGET_UNAVAILABLE" },
      ]);
    }
  );

  it("answers from the cache though a budget would refuse, and calls no model without both of the budget's checks", async () => {
    const refusal = new NextlyError({
      code: "AI_BUDGET_USED_UP",
      publicMessage: "refused",
    });
    const no = () => Promise.reject(refusal);
    const free = recording({
      cacheLook: () => Promise.resolve(HANDED),
      budget: no,
      spend: no,
    });
    await runPipeline(RUN, free.steps, noTracer);
    expect(free.records).toMatchObject([{ result: "cached" }]);

    for (const step of ["budget", "spend"] as const) {
      const paid = recording({ [step]: no });
      await expect(runPipeline(RUN, paid.steps, noTracer)).rejects.toBe(
        refusal
      );
      expect(paid.taken).not.toContain("call");
    }
  });

  it("refused by the budget's second check, once its request is built, sends nothing and records the refusal", async () => {
    const refusal = new NextlyError({
      code: "AI_BUDGET_USED_UP",
      publicMessage: "refused",
    });
    const { steps, taken, records } = recording({
      spend: () => Promise.reject(refusal),
    });
    await expect(runPipeline(RUN, steps, noTracer)).rejects.toBe(refusal);

    expect(taken).toEqual([
      "permissions",
      "data",
      "instructions",
      "cacheLook",
      "budget",
      "request",
      "spend",
      "usage",
    ]);
    expect(records).toMatchObject([
      { result: "refused", code: "AI_BUDGET_USED_UP" },
    ]);
  });

  it("hands the instructions step the content the data step gathered, and builds the request from both", async () => {
    const data = {
      content: { input: { image: "harbor.jpg" } },
      leftOut: ["entry.internalNotes"],
    };
    const handed: unknown[] = [];
    const built: unknown[] = [];
    const { steps, taken } = recording({
      data: () => Promise.resolve(data),
      instructions: (_run, gathered) => {
        handed.push(gathered);
        return Promise.resolve(["Brand voice:\nWarm."]);
      },
      request: (_run, prepared) => {
        built.push(prepared);
        return { instructions: "i", data: "d" };
      },
    });
    await runPipeline(RUN, steps, noTracer);

    // The very object the data step answered, not a second read of it.
    expect(handed).toHaveLength(1);
    expect(handed[0]).toBe(data);
    expect(built).toEqual([
      { siteInstructions: ["Brand voice:\nWarm."], data },
    ]);
    // Both are gathered before the cache is asked or the model called.
    expect(taken.indexOf("instructions")).toBeLessThan(
      taken.indexOf("cacheLook")
    );
    expect(taken.indexOf("instructions")).toBeLessThan(taken.indexOf("call"));
  });

  it("refused by the instructions step, sends nothing and records the run as failed", async () => {
    const refusal = new NextlyError({
      code: "SERVICE_UNAVAILABLE",
      publicMessage: "unreadable",
    });
    const { steps, taken, records } = recording({
      instructions: () => Promise.reject(refusal),
    });
    await expect(runPipeline(RUN, steps, noTracer)).rejects.toBe(refusal);

    expect(taken).toEqual([
      "permissions",
      "data",
      "instructions",
      "usage",
    ]);
    expect(records).toMatchObject([
      { result: "failed", code: "SERVICE_UNAVAILABLE" },
    ]);
  });

  it("sends the request the budget's second check answers, its output capped", async () => {
    const sent: unknown[] = [];
    const { steps } = recording({
      spend: (_run, request) =>
        Promise.resolve({ ...request, maxOutputTokens: 1_000 }),
      call: (_run, request) => {
        sent.push(request);
        return Promise.resolve({
          answer: { alt: "A red bicycle." },
          usage: {
            model: "m1",
            tokensIn: 11,
            tokensOut: 7,
            estimatedCostMicroUsd: null,
          },
          answeredBy: { provider: "box", model: "m1", tested: "untested" },
        });
      },
    });
    await runPipeline(RUN, steps, noTracer);

    expect(sent).toEqual([
      { instructions: "i", data: "d", maxOutputTokens: 1_000 },
    ]);
  });
});

describe("the steps a probe takes", () => {
  it("checks, gathers as the run would and looks in the cache, then stops: no budget, request, call, result or record", async () => {
    for (const [found, cached] of [
      [HANDED, true],
      [undefined, false],
    ] as const) {
      const { steps, taken, records } = recording({
        cacheLook: () => Promise.resolve(found),
      });
      const outcome = await probePipeline(
        { ...RUN, request: { ...RUN.request, probe: true } },
        steps
      );
      expect(taken).toEqual([
        "permissions",
        "data",
        "instructions",
        "cacheLook",
      ]);
      expect(records).toEqual([]);
      expect(outcome).toEqual({
        output: { cached },
        usage: {
          model: null,
          tokensIn: 0,
          tokensOut: 0,
          estimatedCostMicroUsd: null,
        },
      });
    }
  });

  it("looks in the cache for what the run would send, its instructions made for the same content", async () => {
    const looked: unknown[] = [];
    const overrides: Partial<PipelineSteps> = {
      instructions: (_run, data) =>
        Promise.resolve([`for ${JSON.stringify(data.content)}`]),
      cacheLook: (_run, prepared) => {
        looked.push(prepared);
        return Promise.resolve(HANDED);
      },
    };
    await runPipeline(RUN, recording(overrides).steps, noTracer);
    await probePipeline(
      { ...RUN, request: { ...RUN.request, probe: true } },
      recording(overrides).steps
    );
    expect(looked).toHaveLength(2);
    expect(looked[1]).toEqual(looked[0]);
  });

  it("is refused where a run is, before anything is gathered", async () => {
    const { steps, taken } = recording({
      permissions: () => Promise.reject(NextlyError.forbidden()),
    });
    await expect(
      probePipeline({ ...RUN, request: { ...RUN.request, probe: true } }, steps)
    ).rejects.toThrow();
    expect(taken).toEqual(["permissions"]);
  });
});
