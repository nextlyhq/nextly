/**
 * Under Cache Components a cached read's lifetime comes from its caller alone:
 * no clock and no database read decides it, because both, taken outside the
 * cache scope, stop a prerender. With Cache Components off the release bound
 * still applies, which the last cases hold so the first cannot pass against a
 * bound that was never consulted.
 *
 * Whether Cache Components is on is what the app told Nextly: its cached-read
 * module (`registerCachedRead`, which the root layout loads during
 * `next build` too) or its `instrumentation.ts` (`createRegister`, at server
 * start). Never `process.env.__NEXT_CACHE_COMPONENTS` read here: Next.js
 * inlines that only into code it bundles, and an installed Nextly is a
 * server-external package, so there it is always unset.
 *
 * @module runtime/cache/__tests__/release-cache-window-cache-components.test
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { maxCacheSeconds } = vi.hoisted(() => ({
  maxCacheSeconds: vi.fn(async () => 30),
}));

vi.mock("../../../di/container", () => ({
  container: { has: () => true, get: () => ({}) },
}));
vi.mock("../../../domains/releases/release-cache-bound", () => ({
  NO_RELEASE_CACHE_BOUND: { maxCacheSeconds: async () => false },
  releaseCacheBoundFor: () => ({ maxCacheSeconds }),
}));

import {
  recordCacheComponents,
  registerCachedRead,
  setCachedRead,
} from "../registered-read";
import { releaseBoundedRevalidate } from "../release-cache-window";

/** Runs `body`, counting every `Date` it constructs. */
async function countingClockReads(body: () => Promise<unknown>) {
  const RealDate = globalThis.Date;
  let reads = 0;
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args: ConstructorParameters<DateConstructor>) {
      reads += 1;
      return new target(...args);
    },
  });
  try {
    await body();
  } finally {
    globalThis.Date = RealDate;
  }
  return reads;
}

/** A stand-in for the app's `"use cache"` read function. */
const cachedRead = async () => undefined;

/** The caller's lifetimes, and the clock reads taken to answer them. */
async function answersAndClockReads() {
  let answers: Array<number | false> = [];
  const reads = await countingClockReads(async () => {
    answers = [
      await releaseBoundedRevalidate(undefined),
      await releaseBoundedRevalidate(600),
    ];
  });
  return { answers, reads };
}

beforeEach(() => {
  // As in a server-external Nextly: Next.js inlined nothing into this module.
  vi.stubEnv("__NEXT_CACHE_COMPONENTS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  setCachedRead(undefined);
  recordCacheComponents(false);
  maxCacheSeconds.mockClear();
});

describe("releaseBoundedRevalidate under Cache Components", () => {
  it("keeps the caller's lifetime once the app's cached-read module says it is on", async () => {
    // What the root layout's import does, during `next build` as at run time.
    registerCachedRead(cachedRead, "true");

    const { answers, reads } = await answersAndClockReads();

    expect(answers).toEqual([false, 600]);
    expect(reads).toBe(0);
    expect(maxCacheSeconds).not.toHaveBeenCalled();
  });

  it("keeps the caller's lifetime once the app's instrumentation says it is on", async () => {
    // What `createRegister(config, { cacheComponents })` records at start.
    recordCacheComponents(true);

    const { answers, reads } = await answersAndClockReads();

    expect(answers).toEqual([false, 600]);
    expect(reads).toBe(0);
    expect(maxCacheSeconds).not.toHaveBeenCalled();
  });

  it("stays on when the app's instrumentation does not pass the setting", async () => {
    // `createRegister(config)` with no `cacheComponents`: it cannot tell, so
    // what the cached-read module said stands.
    registerCachedRead(cachedRead, "true");
    recordCacheComponents(undefined);

    const { answers, reads } = await answersAndClockReads();

    expect(answers).toEqual([false, 600]);
    expect(reads).toBe(0);
  });

  it("reads a lifetime of 0 as none, kept until a write, on or off", async () => {
    recordCacheComponents(true);
    expect(await releaseBoundedRevalidate(0)).toBe(false);
    recordCacheComponents(false);
    expect(await releaseBoundedRevalidate(0)).toBe(30);
  });

  it("still bounds the lifetime by the next release with Cache Components off", async () => {
    registerCachedRead(cachedRead, undefined);

    expect(await releaseBoundedRevalidate(600)).toBe(30);
    expect(maxCacheSeconds).toHaveBeenCalledTimes(1);
  });

  it("decides from what the app told Nextly, not from its own process.env", async () => {
    // A value in Nextly's own environment is not the app's setting: nothing
    // registered says Cache Components is on, so the bound still applies.
    vi.stubEnv("__NEXT_CACHE_COMPONENTS", "true");

    expect(await releaseBoundedRevalidate(600)).toBe(30);
    expect(maxCacheSeconds).toHaveBeenCalledTimes(1);
  });
});
