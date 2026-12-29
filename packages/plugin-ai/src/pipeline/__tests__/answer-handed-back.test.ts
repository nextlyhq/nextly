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
import { NOTHING_RECORDED } from "../steps/usage";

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
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
      steps: {
        usage: record => {
          records.push(record);
          return Promise.resolve(NOTHING_RECORDED);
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
        fieldsLeftOut: 0,
      },
    });
    // Asked once: the shape is core's to judge, and isn't retried here.
    expect(fetch.bodies).toHaveLength(1);
    expect(records).toMatchObject([
      { result: "answered", usage: { tokensIn: 11, tokensOut: 7 } },
    ]);
  });
});

describe("a task that needs structured output", () => {
  const STRUCTURED = altTextTask({
    abilities: { structuredOutput: true, imageInput: false },
  });

  /** A run of the structured task over a provider answering `answered`. */
  async function runAnswering(answered: string) {
    const fetch = transport(() => Promise.resolve(completion(answered)));
    const outcome = await pipelineRunner(runtimeOver(fetch), {
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
    }).run(requestFor(STRUCTURED));
    return { outcome, fetch };
  }

  it("asks for the answer in the shape core describes, as JSON Schema", async () => {
    const { outcome, fetch } = await runAnswering('{"alt":"A red bicycle."}');
    expect(outcome.output).toEqual({ alt: "A red bicycle." });
    expect(fetch.bodies).toHaveLength(1);
    // An OpenAI-compatible service is asked for JSON (it takes no schema in
    // the request), and the schema itself is in the instruction part; a
    // provider that takes one, such as OpenAI's, is sent it as `json_schema`.
    expect(fetch.bodies[0]).toMatchObject({
      response_format: { type: "json_object" },
    });
    const messages = fetch.bodies[0]?.["messages"] as {
      role: string;
      content: string;
    }[];
    expect(
      messages.find(message => message.role === "system")?.content
    ).toContain(JSON.stringify(STRUCTURED.output));
  });

  it("sends OpenAI the shape itself, as the request's JSON Schema", async () => {
    // OpenAI's Responses API, which its provider calls.
    const fetch = transport(() =>
      Promise.resolve(
        Response.json({
          id: "resp_1",
          object: "response",
          created_at: 1_764_720_000,
          status: "completed",
          model: "m1",
          output: [
            {
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: '{"alt":"A red bicycle."}',
                  annotations: [],
                },
              ],
            },
          ],
          incomplete_details: null,
          usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
        })
      )
    );
    await pipelineRunner(runtimeOver(fetch, { openai: true }), {
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
    }).run(requestFor(STRUCTURED));
    expect(fetch.bodies[0]).toMatchObject({
      text: { format: { type: "json_schema", schema: STRUCTURED.output } },
    });
  });

  it("hands back an answer that isn't JSON as its text, with its usage, for core to refuse", async () => {
    const { outcome, fetch } = await runAnswering("Sorry, I can't do that.");
    expect(outcome).toEqual({
      output: "Sorry, I can't do that.",
      usage: {
        model: "m1",
        tokensIn: 11,
        tokensOut: 7,
        estimatedCostMicroUsd: null,
        fieldsLeftOut: 0,
      },
    });
    expect(fetch.bodies).toHaveLength(1);
  });

  it("isn't asked of a task that doesn't need it", async () => {
    const fetch = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    await pipelineRunner(runtimeOver(fetch), {
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
    }).run(requestFor(TASK));
    expect(fetch.bodies[0]).not.toHaveProperty("response_format");
  });
});
