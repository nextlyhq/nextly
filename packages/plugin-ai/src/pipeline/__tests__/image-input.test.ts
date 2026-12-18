/**
 * A task that needs the model to see an image can't run on this version:
 * every request is text, so a model would answer about an image it never
 * saw, in the right shape, and be paid for it. Such a task is refused before
 * anything is read or sent, with what refused it recorded.
 */
import { describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";
import type { RunRecord } from "../types";

import {
  altTextTask,
  completion,
  noTracer,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";
import { NOTHING_RECORDED } from "../steps/usage";

/** A run of `task` over a provider that would answer, noting its record. */
async function runOf(imageInput: boolean) {
  const task = altTextTask({
    abilities: { structuredOutput: false, imageInput },
  });
  const fetch = transport(() =>
    Promise.resolve(completion('{"alt":"A red bicycle."}'))
  );
  const site = siteWith({ "posts/p1": POST });
  const records: RunRecord[] = [];
  const run = pipelineRunner(runtimeOver(fetch), {
    site,
    tracer: noTracer,
    steps: {
      usage: record => {
        records.push(record);
        return Promise.resolve(NOTHING_RECORDED);
      },
    },
  }).run(requestFor(task));
  return { run, fetch, site, records };
}

describe("a task that needs image input", () => {
  it("is refused before anything is read or sent, and the refusal recorded", async () => {
    const { run, fetch, site, records } = await runOf(true);
    expect(await rejection(run)).toMatchObject({
      code: "AI_IMAGE_INPUT_UNAVAILABLE",
      publicMessage: `The AI task "@test/media/alt-text" needs a model to see an image, which this version of @nextlyhq/plugin-ai can't send yet. Nothing was sent to a model, and nothing was written.`,
    });
    expect(fetch.bodies).toHaveLength(0);
    expect(site.reads).toEqual([]);
    expect(records).toMatchObject([
      { result: "refused", code: "AI_IMAGE_INPUT_UNAVAILABLE" },
    ]);
  });

  it("runs as before when the task doesn't need one", async () => {
    const { run, fetch } = await runOf(false);
    await run;
    expect(fetch.bodies).toHaveLength(1);
  });
});
