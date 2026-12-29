/**
 * The whole call has a deadline, so a run fits the five minutes a hosted
 * function is commonly given whatever the provider does: each try's limit is
 * the smaller of its own and what is left, and no try, retry or fallback
 * starts once too little is left to be worth one. Fake timers stand in for
 * the minutes a slow provider takes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CALL_LIMITS, runDeadlineMs } from "../call";
import { pipelineRunner } from "../runner";

import {
  altTextTask,
  noTracer,
  POST,
  rejection,
  requestFor,
  runtimeOver,
  siteWith,
  transport,
} from "./fixtures";

const TASK = altTextTask();

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** A provider that never answers; it notes when each request came and when it was stopped. */
function silent(log: { at: number; stoppedAt?: number }[]) {
  return transport(
    (_attempt, init) =>
      new Promise<Response>((_resolve, reject) => {
        const entry: { at: number; stoppedAt?: number } = { at: Date.now() };
        log.push(entry);
        init?.signal?.addEventListener("abort", () => {
          entry.stoppedAt = Date.now();
          reject(init.signal?.reason ?? new Error("aborted"));
        });
      })
  );
}

describe("the call's deadline", () => {
  it("is 150 seconds, with tries of at most 60 and none started with under 10 left", () => {
    expect(CALL_LIMITS).toMatchObject({
      perAttemptMs: 60_000,
      runMs: 150_000,
      minAttemptMs: 10_000,
      retries: 2,
    });
  });

  it("cuts the last try short at the deadline, and starts no fallback after it", async () => {
    const log: { at: number; stoppedAt?: number }[] = [];
    const first = silent(log);
    const spare = transport(() => Promise.reject(new Error("never asked")));
    const routed = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) =>
        new Request(input).url.startsWith("https://spare.example.com")
          ? spare(input, init)
          : first(input, init),
      { bodies: first.bodies, urls: first.urls }
    );
    const started = Date.now();
    const failed = rejection(
      pipelineRunner(runtimeOver(routed, { fallback: true }), {
        site: siteWith({ "posts/p1": POST }),
        tracer: noTracer,
      }).run(requestFor(TASK))
    );
    await vi.runAllTimersAsync();

    expect(await failed).toMatchObject({ code: "AI_PROVIDER_TIMED_OUT" });
    // Tries at 0 s, 61 s (after a 1 s wait) and 123 s (after 2 s): the last
    // has 27 s left, not 60, and is stopped at the deadline.
    expect(
      log.map(each => [each.at - started, (each.stoppedAt ?? 0) - started])
    ).toEqual([
      [0, 60_000],
      [61_000, 121_000],
      [123_000, 150_000],
    ]);
    // The fallback would start with nothing left, so it isn't asked.
    expect(spare.bodies).toHaveLength(0);
  });

  it("starts no retry with less than the minimum left", async () => {
    const log: { at: number; stoppedAt?: number }[] = [];
    const fetch = silent(log);
    const started = Date.now();
    const failed = rejection(
      pipelineRunner(runtimeOver(fetch), {
        site: siteWith({ "posts/p1": POST }),
        tracer: noTracer,
        limits: { perAttemptMs: 60_000, runMs: 70_000 },
      }).run(requestFor(TASK))
    );
    await vi.runAllTimersAsync();

    expect(await failed).toMatchObject({
      code: "AI_PROVIDER_TIMED_OUT",
      publicMessage: `The AI provider "box" didn't answer the "fast" role's request in time, on its one try. Nothing was written.`,
    });
    // After the first try and its 1 s wait, 9 s would be left: no second try.
    expect(log.map(each => each.at - started)).toEqual([0]);
  });

  /** A run whose caller check takes `takesMs[n]` on its nth asking. */
  function slowlyRechecked(takesMs: readonly number[]) {
    let asked = 0;
    return {
      ...requestFor(TASK),
      recheckCaller: () => {
        const takes = takesMs[asked] ?? 0;
        asked += 1;
        return new Promise<void>(resolve => setTimeout(resolve, takes));
      },
    };
  }

  it("starts no first try when the caller check leaves less than the minimum", async () => {
    const log: { at: number; stoppedAt?: number }[] = [];
    const failed = rejection(
      pipelineRunner(runtimeOver(silent(log)), {
        site: siteWith({ "posts/p1": POST }),
        tracer: noTracer,
        limits: { perAttemptMs: 60_000, runMs: 30_000 },
      }).run(slowlyRechecked([25_000]))
    );
    await vi.runAllTimersAsync();

    expect(await failed).toMatchObject({ code: "AI_PROVIDER_TIMED_OUT" });
    // 30 s were left on entry; the check took 25 s, leaving 5: nothing sent.
    expect(log).toEqual([]);
  });

  it("starts no retry when the caller check leaves less than the minimum, ending with the try that failed", async () => {
    const log: { at: number; stoppedAt?: number }[] = [];
    const started = Date.now();
    const failed = rejection(
      pipelineRunner(runtimeOver(silent(log)), {
        site: siteWith({ "posts/p1": POST }),
        tracer: noTracer,
        limits: { perAttemptMs: 60_000, runMs: 100_000 },
      }).run(slowlyRechecked([0, 35_000]))
    );
    await vi.runAllTimersAsync();

    expect(await failed).toMatchObject({
      code: "AI_PROVIDER_TIMED_OUT",
      publicMessage: `The AI provider "box" didn't answer the "fast" role's request in time, on its one try. Nothing was written.`,
    });
    // The first try ran 0-60 s; after its 1 s wait 39 s were left, and the
    // check before the retry took 35 s of them, leaving 4: no second try.
    expect(log.map(each => each.at - started)).toEqual([0]);
  });

  it("ends at a caller's shorter deadline, and never later than its own, whatever is asked", async () => {
    for (const [deadlineMs, stoppedAt] of [
      [20_000, 20_000],
      [10 * 60_000, 60_000],
    ] as const) {
      const log: { at: number; stoppedAt?: number }[] = [];
      const started = Date.now();
      const failed = rejection(
        pipelineRunner(runtimeOver(silent(log)), {
          site: siteWith({ "posts/p1": POST }),
          tracer: noTracer,
          limits: { perAttemptMs: 60_000, runMs: 60_000, retries: 0 },
        }).run({ ...requestFor(TASK), deadlineMs })
      );
      await vi.runAllTimersAsync();

      expect(await failed).toMatchObject({ code: "AI_PROVIDER_TIMED_OUT" });
      // The one try is stopped at the lesser of the two.
      expect(log.map(each => (each.stoppedAt ?? 0) - started)).toEqual([
        stoppedAt,
      ]);
    }
  });
});

describe("how long a run's call may take", () => {
  it("is the pipeline's own limit, or a caller's shorter one, never longer", () => {
    expect(runDeadlineMs({}, CALL_LIMITS)).toBe(150_000);
    expect(runDeadlineMs({ deadlineMs: 50_000 }, CALL_LIMITS)).toBe(50_000);
    expect(runDeadlineMs({ deadlineMs: 400_000 }, CALL_LIMITS)).toBe(150_000);
    expect(runDeadlineMs({ deadlineMs: -1 }, CALL_LIMITS)).toBe(150_000);
  });
});
