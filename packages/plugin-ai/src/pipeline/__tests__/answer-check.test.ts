/**
 * Core's own check of the answer, called once, right after the model
 * answers: an answer it refuses reaches neither the result step nor the
 * cache, and goes back to core with what it cost, for core to fail the run
 * with that cost recorded. With no check to call (a task core holds no
 * declaration for), nothing is written or kept, and a caller's result goes
 * back for core to check at the end.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";
import { NOTHING_KEPT, type PipelineSteps, type RunRecord } from "../types";

import {
  altTextTask,
  completion,
  noTracer,
  POST,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";
import { NOTHING_RECORDED } from "../steps/usage";

const TASK = altTextTask();

/** A run answered with `answered`, its later steps watched. */
async function runWith(
  answered: string,
  checkAnswer: ((output: unknown) => Promise<{ value: unknown }>) | undefined,
  onKeep: (handed: unknown) => void = () => undefined,
  cachedAnswer?: unknown
) {
  const fetch = transport(() => Promise.resolve(completion(answered)));
  const reached: string[] = [];
  const records: RunRecord[] = [];
  const checked: unknown[] = [];
  const steps: Partial<PipelineSteps> = {
    ...(cachedAnswer === undefined
      ? {}
      : { cacheLook: () => Promise.resolve({ answer: cachedAnswer }) }),
    cacheKeep: (_run, _prepared, handed) => {
      reached.push("cacheKeep");
      onKeep(handed);
      return Promise.resolve();
    },
    result: () => {
      reached.push("result");
      return Promise.resolve(NOTHING_KEPT);
    },
    usage: record => {
      records.push(record);
      return Promise.resolve(NOTHING_RECORDED);
    },
  };
  const { checkAnswer: _core, ...request } = requestFor(TASK);
  const outcome = await pipelineRunner(runtimeOver(fetch), {
    site: siteWith({ "posts/p1": POST }),
    tracer: noTracer,
    steps,
  }).run(
    checkAnswer === undefined
      ? request
      : {
          ...request,
          checkAnswer: output => {
            checked.push(output);
            return checkAnswer(output);
          },
        }
  );
  return { outcome, reached, records, checked, fetch };
}

/** Core's refusal of an answer that doesn't fit, as `checkAnswer` gives it. */
function refusal(): NextlyError {
  return NextlyError.externalService({
    publicMessage:
      "The AI provider's answer could not be read, so the run was stopped.",
    logContext: { reason: "ai-provider-answer-unreadable", issues: [] },
  });
}

describe("core's check of the answer", () => {
  it("refusing it: nothing reaches the result or the cache, and the answer goes back with its cost for core to fail", async () => {
    const { outcome, reached, records, checked, fetch } = await runWith(
      '{"caption":"A red bicycle."}',
      () => Promise.reject(refusal())
    );
    expect(checked).toEqual([{ caption: "A red bicycle." }]);
    expect(reached).toEqual([]);
    // Handed back as it came, with its usage: core's own check of the
    // output fails the run there, with this cost on its usage event.
    expect(outcome).toEqual({
      output: { caption: "A red bicycle." },
      usage: {
        model: "m1",
        tokensIn: 11,
        tokensOut: 7,
        estimatedCostMicroUsd: null,
        fieldsLeftOut: 0,
      },
    });
    expect(records).toMatchObject([
      {
        result: "failed",
        code: "AI_ANSWER_UNUSABLE",
        usage: { tokensIn: 11, tokensOut: 7 },
      },
    ]);
    // Asked once: an answer of the wrong shape isn't asked for again.
    expect(fetch.bodies).toHaveLength(1);
  });

  it("passing it: the value core made of it is kept, and core gets back the answer it checked, which it knows", async () => {
    // What core's check made of the answer: its shape's own transforms run.
    const value = { alt: "A RED BICYCLE." };
    const kept: unknown[] = [];
    const { outcome, reached, records, checked } = await runWith(
      '{"alt":"A red bicycle."}',
      () => Promise.resolve({ value }),
      handed => kept.push(handed)
    );
    expect(checked).toEqual([{ alt: "A red bicycle." }]);
    expect(reached).toEqual(["cacheKeep", "result"]);
    expect(kept).toEqual([{ answer: value }]);
    // The very answer core checked, which it knows and answers with its own
    // value at the end, rather than the value, which it would check again.
    expect(outcome.output).toBe(checked[0]);
    expect(outcome.output).not.toBe(value);
    expect(records).toMatchObject([{ result: "answered" }]);
  });

  it("with no check to call, the answer reaches neither the cache nor the result, and goes back for core to check", async () => {
    const { outcome, reached } = await runWith(
      '{"caption":"A red bicycle."}',
      undefined
    );
    expect(reached).toEqual([]);
    expect(outcome.output).toEqual({ caption: "A red bicycle." });
  });

  it("checks a cached answer as it checks a fresh one: refused, it reaches no result, and no model is asked", async () => {
    const { outcome, reached, checked, fetch } = await runWith(
      '{"alt":"unused"}',
      () => Promise.reject(refusal()),
      () => undefined,
      { caption: "A cached answer of another shape." }
    );
    expect(checked).toEqual([{ caption: "A cached answer of another shape." }]);
    expect(reached).toEqual([]);
    expect(outcome.output).toEqual({
      caption: "A cached answer of another shape.",
    });
    expect(fetch.bodies).toHaveLength(0);
  });

  it("failing some other way (the run already ended): the run fails as that error says", async () => {
    const ended = new Error("the run has ended");
    const failed = await runWith('{"alt":"x"}', () =>
      Promise.reject(ended)
    ).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(failed).toBe(ended);
  });
});
