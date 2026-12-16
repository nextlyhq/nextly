/**
 * The AI SDK reports every call it makes, prompts and answers included, to
 * any telemetry integration registered in the process and on the `ai:telemetry`
 * diagnostics channel, unless the call turns that off. Every call the package
 * makes turns it off: a run through the pipeline, and the direct runner's
 * run, stream and embedding. An integration and a channel subscriber stand
 * in for whatever else the site runs.
 */
import { tracingChannel } from "node:diagnostics_channel";

import { registerTelemetry } from "ai";
import { describe, expect, it } from "vitest";

import { directRunner } from "../../provider";
import { pipelineRunner } from "../runner";

import {
  altTextTask,
  completion,
  CONTENT_PHRASE,
  noTracer,
  POST,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

/** Everything the SDK reported, by hook or channel event, as text. */
const reported: string[] = [];

// An integration that answers every hook the SDK calls.
registerTelemetry(
  new Proxy(
    {},
    {
      get: (_target, hook) =>
        typeof hook === "string" && hook.startsWith("on")
          ? (event: unknown) => {
              reported.push(`${hook} ${JSON.stringify(event)}`);
            }
          : undefined,
    }
  )
);
tracingChannel("ai:telemetry").subscribe({
  start: message => {
    reported.push(`channel ${JSON.stringify(message)}`);
  },
  end: () => undefined,
  asyncStart: () => undefined,
  asyncEnd: () => undefined,
  error: () => undefined,
});

/** A provider answering chat with alt text, and embeddings with one vector. */
function answering() {
  return transport((_attempt, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      input?: unknown;
      stream?: boolean;
    };
    if (body.input !== undefined) {
      return Promise.resolve(
        Response.json({
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
          model: "m1",
          usage: { prompt_tokens: 3, total_tokens: 3 },
        })
      );
    }
    if (body.stream === true) {
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({
          id: "c1",
          object: "chat.completion.chunk",
          created: 1,
          model: "m1",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      return Promise.resolve(
        new Response(
          `${chunk({ role: "assistant", content: "A red bicycle." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } }
        )
      );
    }
    return Promise.resolve(completion('{"alt":"A red bicycle."}'));
  });
}

const TASK = altTextTask();

describe("the AI SDK's own telemetry", () => {
  it("hears nothing of a run through the pipeline", async () => {
    reported.length = 0;
    await pipelineRunner(runtimeOver(answering()), {
      site: siteWith({ "posts/p1": POST }),
      tracer: noTracer,
    }).run(requestFor(TASK));
    expect(reported).toEqual([]);
  });

  it("hears nothing of the direct runner's run, stream or embedding", async () => {
    reported.length = 0;
    const runner = directRunner(runtimeOver(answering()));
    await runner.run(requestFor(TASK, { image: CONTENT_PHRASE }));
    const stream = await runner.stream(
      requestFor(TASK, { image: CONTENT_PHRASE })
    );
    for await (const _text of stream.text) {
      // Read to the end, as a caller does.
    }
    await stream.usage;
    await runner.embed({
      texts: [CONTENT_PHRASE],
      personId: null,
      agent: null,
    });
    expect(reported).toEqual([]);
  });

  it("is listening: a call that doesn't turn it off is heard (the control)", async () => {
    reported.length = 0;
    const { generateText } = await import("ai");
    const source = runtimeOver(answering());
    const target = await source.target("fast");
    await generateText({
      model: target.source.languageModel(target.model),
      prompt: CONTENT_PHRASE,
      maxRetries: 0,
    });
    expect(reported.join("\n")).toContain(CONTENT_PHRASE);
  });
});
