/**
 * A run takes its steps in one order: permissions and budgets before anything
 * is read or sent, the cache before the request is built, the call, the check
 * of the answer, the result, and the record last. Every step is a stub here
 * that notes its name, so the order is what the pipeline itself does, and a
 * step filled in later takes the same place.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { runPipeline } from "../run";
import type {
  CheckedAnswer,
  PipelineRun,
  PipelineSteps,
  RunRecord,
} from "../types";

import { noTracer } from "./fixtures";

const RUN: PipelineRun = {
  request: {
    task: {
      owner: "@test/media",
      name: "alt-text",
      role: "fast",
      writesToTarget: false,
    },
    input: { image: "red-bicycle.jpg" },
    target: null,
    personId: "person-1",
    agent: null,
  },
  task: {
    owner: "@test/media",
    name: "alt-text",
    version: 3,
    title: "Alt text",
    description: "Describes an image.",
    input: z.object({ image: z.string() }),
    output: z.object({ alt: z.string() }),
    role: "fast",
    instructions: "Describe the image.",
    resultGoesTo: "caller",
  },
  role: {
    role: "fast",
    provider: "box",
    model: "m1",
    tested: "untested",
    setIn: "config",
  },
};

const CHECKED: CheckedAnswer = {
  answer: { alt: "A red bicycle." },
  output: { alt: "A red bicycle." },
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
    call: () =>
      Promise.resolve({
        text: '{"alt":"A red bicycle."}',
        usage: {
          model: "m1",
          tokensIn: 11,
          tokensOut: 7,
          estimatedCostMicroUsd: null,
        },
        answeredBy: { provider: "box", model: "m1", tested: "untested" },
      }),
    check: () => Promise.resolve(CHECKED),
    cacheKeep: () => Promise.resolve(),
    result: (_run, checked) => Promise.resolve(checked.answer),
    usage: record => {
      records.push(record);
      return Promise.resolve();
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
  it("checks, gathers, looks in the cache, builds, calls, checks the answer, hands the result and records, in that order", async () => {
    const { steps, taken, records } = recording();
    const outcome = await runPipeline(RUN, steps, noTracer);

    expect(taken).toEqual([
      "permissions",
      "budget",
      "instructions",
      "data",
      "cacheLook",
      "request",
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
      },
    });
    expect(records).toMatchObject([
      { result: "succeeded", provider: "box", model: "m1", code: null },
    ]);
  });

  it("answers from the cache without building a request or calling the model", async () => {
    const { steps, taken, records } = recording({
      cacheLook: () => Promise.resolve(CHECKED),
    });
    const outcome = await runPipeline(RUN, steps, noTracer);

    expect(taken).toEqual([
      "permissions",
      "budget",
      "instructions",
      "data",
      "cacheLook",
      "result",
      "usage",
    ]);
    expect(outcome.usage).toMatchObject({ tokensIn: 0, tokensOut: 0 });
    expect(records).toMatchObject([{ result: "cached" }]);
  });

  it.each(["permissions", "budget"] as const)(
    "refused at %s, reads and sends nothing, and records the refusal",
    async step => {
      const refusal = new NextlyError({
        code: "AI_RESULT_TARGET_UNAVAILABLE",
        publicMessage: "refused",
      });
      const { steps, taken, records } = recording({
        [step]: () => Promise.reject(refusal),
      });
      await expect(runPipeline(RUN, steps, noTracer)).rejects.toBe(refusal);

      expect(taken).toEqual(
        step === "permissions"
          ? ["permissions", "usage"]
          : ["permissions", "budget", "usage"]
      );
      expect(records).toMatchObject([
        { result: "refused", code: "AI_RESULT_TARGET_UNAVAILABLE" },
      ]);
    }
  );
});
