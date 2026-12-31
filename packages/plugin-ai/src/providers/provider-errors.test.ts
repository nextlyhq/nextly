/**
 * A provider's failed answer reaches core as the plugin's own error, naming
 * the provider and the HTTP status alone. The provider SDK's error carries the
 * request it sent (the run's input) and the body it got back, either of which
 * can hold content or a provider's echo of a key, so neither is kept, not even
 * as the error's cause.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { AIProviderRunRequest } from "nextly/ai-contract";
import { describe, expect, it } from "vitest";

import { resolveOptions } from "../options";
import { createAIProvider, directRunner } from "../provider";
import { createAIRuntime } from "../runtime";

import type { FetchFunction } from "./catalog";

const SECRET = "sk-echoed-back-by-the-provider";
const INPUT = "red-bicycle-private-draft";

/** A provider answering every request with `status`, its body echoing a key. */
function failingWith(status: number): FetchFunction {
  return () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          error: { message: `bad key ${SECRET}`, type: "error" },
        }),
        { status, headers: { "content-type": "application/json" } }
      )
    );
}
const failing = failingWith(400);

function providerOver(fetch: FetchFunction) {
  const options = resolveOptions({
    providers: [
      {
        kind: "openai-compatible",
        id: "box",
        baseURL: "https://models.example.com/v1",
      },
    ],
  });
  const runtime = createAIRuntime(
    {
      ...options,
      roles: {
        writer: { provider: "box", model: "m1" },
        embedding: { provider: "box", model: "e1" },
      },
    },
    directRunner
  );
  runtime.useTransport(fetch);
  return createAIProvider(runtime);
}

const REQUEST: AIProviderRunRequest = {
  task: {
    owner: "@test/media",
    name: "alt-text",
    role: "writer",
    writesToTarget: false,
  },
  input: { image: INPUT },
  target: null,
  personId: null,
  agent: null,
  startedBy: "api",
  jobId: null,
};

/** Everything an error would put in a log: its messages, context and cause. */
function logged(error: unknown): string {
  if (!NextlyError.is(error)) return String(error);
  return JSON.stringify({
    publicMessage: error.publicMessage,
    logMessage: error.logMessage,
    logContext: error.logContext,
    cause: error.cause === undefined ? null : String(error.cause),
  });
}

describe("a provider's failed answer", () => {
  it.each([
    ["a run", () => providerOver(failing).run(REQUEST)],
    [
      "an embedding",
      () =>
        providerOver(failing).embed({
          texts: [INPUT],
          personId: null,
          agent: null,
        }),
    ],
  ])(
    "fails %s naming the provider and the status, and nothing it sent or got back",
    async (_what, call) => {
      const failure = await call().then(
        () => undefined,
        (error: unknown) => error
      );

      expect(NextlyError.is(failure)).toBe(true);
      expect(failure).toMatchObject({
        logContext: {
          reason: "ai-provider-failed",
          provider: "box",
          status: 400,
          // A refused request: the same content would be refused again.
          retryable: false,
        },
      });
      expect(logged(failure)).not.toContain(SECRET);
      expect(logged(failure)).not.toContain(INPUT);
      expect((failure as NextlyError).cause).toBeUndefined();
    }
  );

  it.each([401, 403])(
    "fails a run the provider answers with %s as a refused key, and nothing it sent or got back",
    async status => {
      const failure = await providerOver(failingWith(status))
        .run(REQUEST)
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(failure).toMatchObject({
        logContext: {
          reason: "ai-provider-key-refused",
          provider: "box",
          status,
        },
      });
      expect((failure as NextlyError).publicMessage).toContain(
        "refused its key"
      );
      expect(logged(failure)).not.toContain(SECRET);
      expect(logged(failure)).not.toContain(INPUT);
    }
  );

  // A 503 is retried, and the SDK then reports the retries as one error
  // holding the last answer, whose status is the one named. Slow by design:
  // the retries wait between attempts as they do on a live site.
  it("fails a run retried on a 503 naming the last answer's status, and nothing it sent or got back", async () => {
    const failure = await providerOver(failingWith(503))
      .run(REQUEST)
      .then(
        () => undefined,
        (error: unknown) => error
      );

    expect(failure).toMatchObject({
      logContext: {
        reason: "ai-provider-failed",
        provider: "box",
        status: 503,
        retryable: true,
      },
    });
    expect(logged(failure)).not.toContain(SECRET);
    expect(logged(failure)).not.toContain(INPUT);
  }, 20_000);
});
