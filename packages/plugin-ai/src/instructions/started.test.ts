/**
 * A run never goes out without the owner's instructions it should carry,
 * and never with more than a run carries. Both through the pipeline's own
 * steps and a provider transport that counts what it is sent:
 *
 * - the instructions can't be read (a site whose instructions table its
 *   migration hasn't made yet, say): the run is refused with a plain
 *   "unavailable", and the model is sent nothing;
 * - they come to more than 16,000 characters for one run: the run is
 *   refused naming the task, and the model is sent nothing.
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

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
} from "../pipeline/__tests__/fixtures";
import { pipelineRunner } from "../pipeline/runner";

import { startInstructions } from "./started";
import { brandVoiceRow, instructionRow, protectedTermsRow } from "./store";

const TASK = altTextTask({ reads: ["title", "body"] });

/**
 * A started plugin's context whose instructions collection answers a read
 * with `rows`, or fails it with `failure`, as core fails a read of a table
 * that isn't there.
 */
function siteAnswering(
  answer: { rows: readonly Record<string, unknown>[] } | { failure: Error }
): PluginContext {
  const listEntries = () =>
    "failure" in answer
      ? Promise.reject(answer.failure)
      : Promise.resolve({
          data: answer.rows,
          pagination: { hasMore: false },
        });
  return {
    services: { collections: { listEntries } },
    self: { collections: {} },
  } as unknown as PluginContext;
}

/** A run of the task on the post, the plugin started over `ctx`. */
async function runOver(ctx: PluginContext) {
  const fetch = transport(() =>
    Promise.resolve(completion('{"alt":"A red bicycle."}'))
  );
  const runtime = runtimeOver(fetch);
  startInstructions(runtime, ctx);
  const outcome = pipelineRunner(runtime, {
    site: siteWith({ "posts/p1": POST }),
    tracer: noTracer,
  }).run(requestFor(TASK));
  return { outcome, fetch };
}

describe("a run's instructions that can't be sent as they are", () => {
  it("refuses the run, sending nothing, when the instructions can't be read", async () => {
    const { outcome, fetch } = await runOver(
      siteAnswering({
        failure: new Error('no such table: "dc_ai_instructions"'),
      })
    );
    const error = await rejection(outcome);

    expect(NextlyError.is(error)).toBe(true);
    expect(NextlyError.is(error) && error.code).toBe("SERVICE_UNAVAILABLE");
    expect(NextlyError.is(error) && error.publicMessage).toBe(
      "The site's AI instructions can't be read right now, so nothing was sent to a model. Try again in a moment."
    );
    // Nothing about the table or the failure in what the caller reads.
    expect(
      JSON.stringify(NextlyError.is(error) && error.toResponseJSON("req"))
    ).not.toContain("dc_ai_instructions");
    expect(fetch.bodies).toHaveLength(0);
  });

  it("refuses the run, naming the task and sending nothing, when its instructions come to more than 16,000 characters", async () => {
    const long = "x".repeat(2_000);
    // Brand voice, terms, the collection's and both fields' instructions:
    // about 10,000 characters, which a run carries.
    const fits = [
      brandVoiceRow(long),
      protectedTermsRow(["Spring ride"]),
      instructionRow({ collection: "posts", field: null }, long),
      instructionRow({ collection: "posts", field: "title" }, long),
      instructionRow({ collection: "posts", field: "body" }, long),
    ].map((row, index) => ({ ...row, id: String(index) }));
    const sent = await runOver(siteAnswering({ rows: fits }));
    await sent.outcome;
    expect(sent.fetch.bodies).toHaveLength(1);

    // A task reading eight fields, each with 2,000 characters: over.
    const reads = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8"];
    const wide = altTextTask({ reads });
    const over = [
      brandVoiceRow(long),
      ...reads.map(field =>
        instructionRow({ collection: "posts", field }, long)
      ),
    ].map((row, index) => ({ ...row, id: String(index) }));
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const runtime = runtimeOver(fetch);
    startInstructions(runtime, siteAnswering({ rows: over }));
    const error = await rejection(
      pipelineRunner(runtime, {
        site: siteWith({
          "posts/p1": Object.fromEntries(reads.map(field => [field, "text"])),
        }),
        tracer: noTracer,
      }).run(requestFor(wide))
    );

    expect(NextlyError.is(error) && error.publicMessage).toMatch(
      /^The AI task "@test\/media\/alt-text" can't run: the site's instructions for it come to 18,\d{3} characters, more than the 16,000 one run carries\. Shorten the instructions for "posts" and its fields in the AI settings\. Nothing was sent to a model\.$/
    );
    expect(fetch.bodies).toHaveLength(0);
  });
});
