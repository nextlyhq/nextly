/**
 * An answer that isn't in the task's output shape is never used: nothing is
 * written, the run is recorded as failed with what it cost, and the message
 * says in plain words that the model's answer couldn't be used. The answer
 * is not asked for again: the same request would get the same kind of answer.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { pipelineRunner, pipelineSteps } from "../runner";
import type { PipelineSteps, RunRecord } from "../types";

import {
  altTextTask,
  noTracer,
  completion,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

const TASK = altTextTask();

describe.each([
  ["a different shape", '{"caption":"A red bicycle."}'],
  ["no JSON at all", "Sure! Here is a poem about bicycles."],
])("an answer in %s", (_what, answered) => {
  it("writes nothing, records a failed run with its cost, and says the answer couldn't be used", async () => {
    const fetch = transport(() => Promise.resolve(completion(answered)));
    const runtime = runtimeOver(fetch);
    const site = siteWith({ "posts/p1": POST });
    const records: RunRecord[] = [];
    const handed: unknown[] = [];
    const real = pipelineSteps(runtime, {
      declaration: () => TASK,
      site,
      tracer: noTracer,
    });
    const steps: Partial<PipelineSteps> = {
      result: (run, checked) => {
        handed.push(checked);
        return real.result(run, checked);
      },
      cacheKeep: (...args) => {
        handed.push("kept");
        return real.cacheKeep(...args);
      },
      usage: record => {
        records.push(record);
        return Promise.resolve();
      },
    };

    const failed = await rejection(
      pipelineRunner(runtime, {
        declaration: () => TASK,
        site,
        tracer: noTracer,
        steps,
      }).run(requestFor(TASK))
    );

    expect(NextlyError.is(failed)).toBe(true);
    expect(failed).toMatchObject({
      code: "AI_ANSWER_UNUSABLE",
    });
    expect((failed as NextlyError).publicMessage).toBe(
      `The model's answer for the AI task "@test/media/alt-text" couldn't be used: it isn't in the shape the task asks for. Nothing was written.`
    );
    // Nothing handed on, nothing kept for a later run.
    expect(handed).toEqual([]);
    // Failed, with what the provider said it used.
    expect(records).toEqual([
      expect.objectContaining({
        result: "failed",
        code: "AI_ANSWER_UNUSABLE",
        usage: {
          model: "m1",
          tokensIn: 11,
          tokensOut: 7,
          estimatedCostMicroUsd: null,
        },
      }),
    ]);
    // Asked once: an unusable answer isn't retried.
    expect(fetch.bodies).toHaveLength(1);
  });
});
