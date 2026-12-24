/**
 * The model call: a time limit on every try, at most two retries, and only
 * for failures another try might not meet (a timeout, no connection, a busy
 * or failing provider). A provider that refuses, times out or can't be
 * reached ends the run with a plain message, its code and docs page, naming
 * the provider and the role and never the key, and nothing is written.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { pipelineRunner } from "../runner";
import { NOTHING_KEPT, type RunRecord } from "../types";

import {
  altTextTask,
  noTracer,
  completion,
  CONTENT_PHRASE,
  failure,
  KEY,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";
import { NOTHING_RECORDED } from "../steps/usage";

const TASK = altTextTask();
const LIMIT_MS = 40;

/** A run over `fetch`, retrying at once, with what it handed on and recorded. */
function runOver(
  fetch: ReturnType<typeof transport>,
  options: { fallback?: boolean } = {}
) {
  const handed: unknown[] = [];
  const records: RunRecord[] = [];
  const run = pipelineRunner(runtimeOver(fetch, options), {
    site: siteWith({ "posts/p1": POST }),
    tracer: noTracer,
    limits: { perAttemptMs: LIMIT_MS, retryWaitMs: 0 },
    steps: {
      result: (_run, answer) => {
        handed.push(answer);
        return Promise.resolve(NOTHING_KEPT);
      },
      usage: record => {
        records.push(record);
        return Promise.resolve(NOTHING_RECORDED);
      },
    },
  }).run(requestFor(TASK));
  return { run, handed, records };
}

/** Everything an error would put on the wire or in a log. */
function everything(error: unknown): string {
  if (!NextlyError.is(error)) return String(error);
  return JSON.stringify({
    message: error.publicMessage,
    data: error.publicData,
    log: error.logMessage,
    context: error.logContext,
    cause: error.cause === undefined ? null : String(error.cause),
  });
}

/** An answer that never comes: settles only when the call's signal stops it. */
function never(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(init.signal?.reason ?? new Error("aborted"))
    );
  });
}

/** The transport's own refusal, as core's `ctx.fetch` throws it. */
function transportRefusal(reason: string): Promise<Response> {
  return Promise.reject(
    NextlyError.forbidden({
      logContext: { reason, host: "models.example.com" },
    })
  );
}

describe("a provider that fails", () => {
  it.each([
    [
      "refuses the key (401)",
      401,
      "AI_PROVIDER_REFUSED",
      `The AI provider "box" refused its key for the "fast" role: it may have been revoked or mistyped. Nothing was written.`,
    ],
    [
      "refuses the key (403)",
      403,
      "AI_PROVIDER_REFUSED",
      `The AI provider "box" refused its key for the "fast" role: it may have been revoked or mistyped. Nothing was written.`,
    ],
    [
      "refuses the request (400)",
      400,
      "AI_PROVIDER_REFUSED",
      `The AI provider "box" refused the "fast" role's request. Nothing was written.`,
    ],
  ])(
    "%s: is asked once, and the run fails with its code, naming the provider and role and never the key",
    async (_what, status, code, message) => {
      const fetch = transport(() => Promise.resolve(failure(status)));
      const { run, handed, records } = runOver(fetch);
      const failed = await rejection(run);

      expect(failed).toMatchObject({
        code,
        publicMessage: message,
      });
      expect(fetch.bodies).toHaveLength(1);
      expect(everything(failed)).not.toContain(KEY);
      expect(everything(failed)).not.toContain(CONTENT_PHRASE);
      expect(handed).toEqual([]);
      expect(records).toMatchObject([{ result: "failed", code }]);
    }
  );

  it("times out on every try: three tries, each stopped at the limit, then AI_PROVIDER_TIMED_OUT", async () => {
    const fetch = transport((_attempt, init) => never(init));
    const { run, handed, records } = runOver(fetch);
    const started = Date.now();
    const failed = await rejection(run);

    expect(failed).toMatchObject({
      code: "AI_PROVIDER_TIMED_OUT",
      publicMessage: `The AI provider "box" didn't answer the "fast" role's request in time, after 3 tries. Nothing was written.`,
    });
    expect(fetch.bodies).toHaveLength(3);
    // Each try was stopped by its own limit, not left to run on.
    expect(Date.now() - started).toBeLessThan(LIMIT_MS * 3 + 2_000);
    expect(everything(failed)).not.toContain(KEY);
    expect(handed).toEqual([]);
    expect(records).toMatchObject([
      { result: "failed", code: "AI_PROVIDER_TIMED_OUT" },
    ]);
  });

  it("stopped by the transport's own deadline: counted as timed out and retried", async () => {
    const fetch = transport(() =>
      transportRefusal("outbound-deadline-exceeded")
    );
    const failed = await rejection(runOver(fetch).run);
    expect(failed).toMatchObject({ code: "AI_PROVIDER_TIMED_OUT" });
    expect(fetch.bodies).toHaveLength(3);
  });

  it("can't be reached: three tries, then AI_PROVIDER_UNREACHABLE", async () => {
    // A refused connection, as the transport's socket reports one.
    const fetch = transport(() =>
      Promise.reject(
        Object.assign(new Error("connect ECONNREFUSED 203.0.113.7:443"), {
          code: "ECONNREFUSED",
        })
      )
    );
    const { run, handed } = runOver(fetch);
    const failed = await rejection(run);

    expect(failed).toMatchObject({
      code: "AI_PROVIDER_UNREACHABLE",
      publicMessage: `The AI provider "box" couldn't be reached for the "fast" role, after 3 tries. Nothing was written.`,
    });
    expect(fetch.bodies).toHaveLength(3);
    expect(everything(failed)).not.toContain(KEY);
    expect(handed).toEqual([]);
  });

  it("refused by the transport (an address the site won't reach): once, AI_PROVIDER_UNREACHABLE", async () => {
    const fetch = transport(() => transportRefusal("outbound-private-address"));
    const failed = await rejection(runOver(fetch).run);
    expect(failed).toMatchObject({
      code: "AI_PROVIDER_UNREACHABLE",
      publicMessage: `The AI provider "box" couldn't be reached for the "fast" role, on its one try. Nothing was written.`,
    });
    // Another try would be refused the same way.
    expect(fetch.bodies).toHaveLength(1);
  });

  it.each([429, 500, 503])(
    "answering %s every time: three tries, then AI_PROVIDER_FAILED",
    async status => {
      const fetch = transport(() => Promise.resolve(failure(status)));
      const failed = await rejection(runOver(fetch).run);
      expect(failed).toMatchObject({
        code: "AI_PROVIDER_FAILED",
        publicMessage: `The AI provider "box" failed to answer the "fast" role's request (status ${status}), after 3 tries. Nothing was written.`,
      });
      expect(fetch.bodies).toHaveLength(3);
      expect(everything(failed)).not.toContain(KEY);
    }
  );
});

describe("retries", () => {
  it("answer on the try that works, after a busy provider, within two retries", async () => {
    const fetch = transport(attempt =>
      Promise.resolve(
        attempt < 3 ? failure(503) : completion('{"alt":"A red bicycle."}')
      )
    );
    const { run, records } = runOver(fetch);
    expect(await run).toMatchObject({ output: { alt: "A red bicycle." } });
    expect(fetch.bodies).toHaveLength(3);
    expect(records).toMatchObject([{ result: "answered" }]);
  });

  it("are the first provider's own: its fallback is asked only once its three tries have failed", async () => {
    const fetch = transport((_attempt, init) => {
      void init;
      return Promise.resolve(failure(503));
    });
    // The fallback answers; the first provider never does.
    const answering = transport(() =>
      Promise.resolve(completion('{"alt":"A red bicycle."}'))
    );
    const routed = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Request(input).url.startsWith("https://spare.example.com")
          ? answering(input, init)
          : fetch(input, init),
      { bodies: fetch.bodies, urls: fetch.urls }
    );
    const { run, records } = runOver(routed, { fallback: true });

    expect(await run).toMatchObject({
      output: { alt: "A red bicycle." },
      usage: { model: "s1" },
    });
    expect(fetch.bodies).toHaveLength(3);
    expect(answering.bodies).toHaveLength(1);
    expect(records).toMatchObject([
      { result: "answered", provider: "spare", model: "s1" },
    ]);
  });
});
