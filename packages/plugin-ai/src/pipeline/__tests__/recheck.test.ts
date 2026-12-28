/**
 * Before every model call (the first try, each retry and the role's
 * fallback) the run asks core again whether its caller still stands
 * (`request.recheckCaller`). Once they don't (a key revoked, expired or
 * changed, an account no longer active), the try stops before anything is
 * sent, and the run fails with AI_CALLER_NO_LONGER_STANDS, recorded on the
 * run. A run from a Nextly that can't be asked is refused before anything
 * is read or sent.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import type { FetchFunction } from "../../providers/catalog";
import { pipelineRunner } from "../runner";
import type { RunRecord } from "../types";

import {
  altTextTask,
  completion,
  failure,
  noTracer,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";
import { NOTHING_RECORDED } from "../steps/usage";

const TASK = altTextTask();

/** Core's answer once the caller no longer stands, as `recheckCaller` gives it. */
function noLongerStands(): NextlyError {
  return NextlyError.authRequired({
    logContext: { reason: "ai-run-caller-no-longer-stands", cause: "revoked" },
  });
}

/**
 * A run whose provider answers by `answer`, and whose caller stands for the
 * first `stands` re-checks; `events` holds each re-check and each request,
 * in order.
 */
async function runWhile(
  stands: number,
  answer: (url: string, attempt: number) => Promise<Response>,
  options: { fallback?: boolean } = {}
) {
  const events: string[] = [];
  const records: RunRecord[] = [];
  let checks = 0;
  // Every request the provider is sent, noted as which provider it went to.
  const answering: FetchFunction = input => {
    const url = new Request(input).url;
    events.push(url.startsWith("https://spare.example.com") ? "spare" : "box");
    return answer(url, events.filter(event => event !== "recheck").length);
  };
  const outcome = pipelineRunner(runtimeOver(answering, options), {
    site: siteWith({ "posts/p1": POST }),
    tracer: noTracer,
    limits: { retryWaitMs: 0 },
    steps: {
      usage: record => {
        records.push(record);
        return Promise.resolve(NOTHING_RECORDED);
      },
    },
  }).run({
    ...requestFor(TASK),
    recheckCaller: () => {
      events.push("recheck");
      checks += 1;
      return checks > stands
        ? Promise.reject(noLongerStands())
        : Promise.resolve();
    },
  });
  return { outcome, events, records };
}

const ANSWERED = () => Promise.resolve(completion('{"alt":"A red bicycle."}'));

describe("re-checking the run's caller", () => {
  it("asks before the model call, and calls the model while the caller stands", async () => {
    const { outcome, events } = await runWhile(1, ANSWERED);
    expect(await outcome).toMatchObject({ output: { alt: "A red bicycle." } });
    expect(events).toEqual(["recheck", "box"]);
  });

  it("stops before the first call once the caller no longer stands, sending nothing", async () => {
    const { outcome, events, records } = await runWhile(0, ANSWERED);
    const failed = await rejection(outcome);
    expect(failed).toMatchObject({
      code: "AI_CALLER_NO_LONGER_STANDS",
      publicMessage: `The AI task "@test/media/alt-text" stopped: whoever it runs for may no longer use it (their API key revoked, expired or changed, or their account no longer active). Nothing more was sent to a model.`,
    });
    expect(events).toEqual(["recheck"]);
    expect(records).toMatchObject([
      { result: "failed", code: "AI_CALLER_NO_LONGER_STANDS" },
    ]);
  });

  it("stops before a retry once the caller no longer stands", async () => {
    const { outcome, events } = await runWhile(1, () =>
      Promise.resolve(failure(503))
    );
    expect(await rejection(outcome)).toMatchObject({
      code: "AI_CALLER_NO_LONGER_STANDS",
    });
    expect(events).toEqual(["recheck", "box", "recheck"]);
  });

  it("stops before the role's fallback once the caller no longer stands", async () => {
    const { outcome, events } = await runWhile(
      3,
      url =>
        Promise.resolve(
          url.startsWith("https://spare.example.com")
            ? completion('{"alt":"A red bicycle."}')
            : failure(503)
        ),
      { fallback: true }
    );
    expect(await rejection(outcome)).toMatchObject({
      code: "AI_CALLER_NO_LONGER_STANDS",
    });
    // Three tries at the first provider, each re-checked; the fallback's
    // re-check refuses, and it is never asked.
    expect(events).toEqual([
      "recheck",
      "box",
      "recheck",
      "box",
      "recheck",
      "box",
      "recheck",
    ]);
  });

  it("refuses a run from a Nextly that can't be asked, reading and sending nothing", async () => {
    const fetch = transport(ANSWERED);
    const site = siteWith({ "posts/p1": POST });
    const { recheckCaller: _recheck, ...unaskable } = requestFor(TASK);
    const refused = await rejection(
      pipelineRunner(runtimeOver(fetch), { site, tracer: noTracer }).run(
        unaskable
      )
    );
    expect(refused).toMatchObject({ code: "AI_CALLER_NOT_RECHECKABLE" });
    expect(fetch.bodies).toHaveLength(0);
    expect(site.reads).toEqual([]);
  });
});
