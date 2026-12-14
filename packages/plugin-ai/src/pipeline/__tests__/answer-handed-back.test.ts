/**
 * The answer is checked once, by core: the pipeline hands the model's answer
 * back as it came, with what it used, and core checks it against the task's
 * output shape, failing the run with that cost when it doesn't match. So an
 * answer of the wrong shape leaves the pipeline unchanged and isn't asked
 * for again.
 */
import { describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";
import type { RunRecord } from "../types";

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

const TASK = altTextTask();

describe.each([
  [
    "JSON of another shape",
    '{"caption":"A red bicycle."}',
    { caption: "A red bicycle." },
  ],
  ["JSON in a code fence", '```json\n{"caption":"x"}\n```', { caption: "x" }],
  [
    "no JSON at all",
    "Sure! Here is a poem about bicycles.",
    "Sure! Here is a poem about bicycles.",
  ],
])("an answer of %s", (_what, answered, handedBack) => {
  it("goes back to core as it came, with its usage, asked once", async () => {
    const fetch = transport(() => Promise.resolve(completion(answered)));
    const records: RunRecord[] = [];
    const outcome = await pipelineRunner(runtimeOver(fetch), {
      declaration: () => TASK,
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
      steps: {
        usage: record => {
          records.push(record);
          return Promise.resolve();
        },
      },
    }).run(requestFor(TASK));

    expect(outcome).toEqual({
      output: handedBack,
      usage: {
        model: "m1",
        tokensIn: 11,
        tokensOut: 7,
        estimatedCostMicroUsd: null,
      },
    });
    // Asked once: the shape is core's to judge, and isn't retried here.
    expect(fetch.bodies).toHaveLength(1);
    expect(records).toMatchObject([
      { result: "answered", usage: { tokensIn: 11, tokensOut: 7 } },
    ]);
  });
});
