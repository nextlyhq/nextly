/**
 * What recording a run made of it comes back to the run: the cost its
 * ledger row was given goes on the usage core is handed, so core's usage
 * event and the ledger give the run one cost, and the row's id goes on the
 * run's span. Over stand-in steps, so it is the pipeline itself that carries
 * them.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { runPipeline } from "../run";
import { NOTHING_RECORDED } from "../steps/usage";
import type { PipelineRun, PipelineSteps, RecordedRun } from "../types";

import { altTextTask, noTracer, requestFor } from "./fixtures";
import { recordingProvider } from "./recording-tracer";

const TASK = altTextTask({ version: 1 });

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

/** Steps that answer, check and hand on, recording the run as `recorded` answers. */
function steps(
  recorded: RecordedRun | (() => Promise<RecordedRun>)
): PipelineSteps {
  return {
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
    result: (_run, handed) => Promise.resolve(handed.answer),
    usage: () =>
      typeof recorded === "function" ? recorded() : Promise.resolve(recorded),
  };
}

describe("a recorded run", () => {
  it("hands core the cost its ledger row was given, and names the row on its span", async () => {
    const provider = recordingProvider();
    const outcome = await runPipeline(
      RUN,
      steps({ runId: "run-42", estimatedCostMicroUsd: 3_200 }),
      provider.getTracer("test")
    );
    expect(outcome.usage).toEqual({
      model: "m1",
      tokensIn: 11,
      tokensOut: 7,
      estimatedCostMicroUsd: 3_200,
      fieldsLeftOut: 0,
    });
    const [span] = provider.spans;
    expect(span?.name).toBe("ai.run");
    expect(span?.attributes["nextly.ai.run.id"]).toBe("run-42");
  });

  it("hands core no cost, and names no row, where nothing was written", async () => {
    const provider = recordingProvider();
    const outcome = await runPipeline(
      RUN,
      steps(NOTHING_RECORDED),
      provider.getTracer("test")
    );
    expect(outcome.usage.estimatedCostMicroUsd).toBeNull();
    expect(provider.spans[0]?.attributes).not.toHaveProperty(
      "nextly.ai.run.id"
    );
  });

  it("hands back a run that succeeded when its record can't be written, and marks its span", async () => {
    const provider = recordingProvider();
    const outcome = await runPipeline(
      RUN,
      steps(() => Promise.reject(new Error("the ledger is unreachable"))),
      provider.getTracer("test")
    );
    expect(outcome.output).toEqual({ alt: "A red bicycle." });
    expect(outcome.usage.estimatedCostMicroUsd).toBeNull();
    const [span] = provider.spans;
    expect(span?.attributes["nextly.ai.record_failed"]).toBe(true);
    expect(span?.events).toContain("nextly.ai.record_failed");
    expect(span?.ended).toBe(true);
  });
});

describe("a run that fails", () => {
  const paid = { runId: "run-42", estimatedCostMicroUsd: 3_200 };
  const used = {
    model: "m1",
    tokensIn: 11,
    tokensOut: 7,
    estimatedCostMicroUsd: 3_200,
    fieldsLeftOut: 0,
  };
  const refused = NextlyError.forbidden();
  const fails = () => Promise.reject(refused);

  /** What core is told was used by a run failing in the step `broken` stands in for. */
  async function toldOf(broken: Partial<PipelineSteps>): Promise<unknown[]> {
    const told: unknown[] = [];
    const run: PipelineRun = {
      ...RUN,
      request: { ...RUN.request, used: usage => told.push(usage) },
    };
    await expect(
      runPipeline(run, { ...steps(paid), ...broken }, noTracer)
    ).rejects.toBe(refused);
    return told;
  }

  it.each<[string, Partial<PipelineSteps>]>([
    ["the result can't be kept", { result: fails }],
    ["the answer can't be checked", { check: fails }],
  ])(
    "tells core what the model used, at its ledger row's cost, where %s",
    async (_, broken) => {
      expect(await toldOf(broken)).toEqual([used]);
    }
  );

  it("tells core of nothing used where no model answered", async () => {
    expect(await toldOf({ call: fails })).toEqual([]);
    expect(
      await toldOf({
        cacheLook: () => Promise.resolve({ answer: { alt: "Kept." } }),
        result: fails,
      })
    ).toEqual([]);
  });
});
