/**
 * Sign-in limits on a database in another region.
 *
 * The database store's count is a transaction of several statements, and a
 * process's first count also opens its connection and recounts the store's
 * entries, so at a cross-region round trip one count takes a couple of dozen
 * round trips. These tests put that distance between the store and its
 * database with a TCP proxy, and drive core's sign-in limiter over the store
 * exactly as the boot wires it, with its default time: a sign-in is let
 * through and counted, concurrent attempts still stop at the limit, and a
 * database that stops answering is still refused, within the time.
 *
 * SQLite has no network between a site and its file, so it is not run there.
 * Last, that a site's `rateLimit.storeTimeoutMs` reaches every store the boot
 * wires.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { RateLimiter } from "../../../auth/middleware/rate-limiter";
import { createAdapter } from "../../../database/factory";
import { container } from "../../../di/container";
import {
  InMemoryRateLimitStore,
  type RateLimitStore,
} from "../../../middleware/rate-limit";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { sanitizeConfig } from "../../../shared/types/config";
import { LIMIT_STORE_CALL_TIMEOUT_MS } from "../call-deadline";
import { coreRateLimitStoreFor } from "../core-limit-store";
import { limitStoreUnavailableReason, type LimitStore } from "../limit-store";
import { createMemoryLimitStore } from "../memory-limit-store";
import {
  selectLimitStore,
  type SelectedLimitStore,
} from "../select-limit-store";

import { startLatencyProxy, type LatencyProxy } from "./helpers/latency-proxy";

type TestAdapter = Awaited<ReturnType<typeof createAdapter>>;

/** The sign-in limit's window in these tests: long enough not to roll. */
const WINDOW_MS = 60 * 60_000;

/** What `promise` settled with, and how long it took. */
async function timed<T>(
  promise: Promise<T>
): Promise<{ value?: T; error?: unknown; ms: number }> {
  const started = performance.now();
  try {
    return { value: await promise, ms: performance.now() - started };
  } catch (error) {
    return { error, ms: performance.now() - started };
  }
}

/** How long the pool keeps an idle connection: as good as none. */
const IDLE_MS = 100;

/** Concurrent attempts on one key, past a limit of 3. */
const ATTEMPTS = 5;

/** A key no other test counts under. */
let keys = 0;
const freshKey = () => `auth-ip:203.0.113.${(keys += 1)}`;

describeEachDialect("sign-in limits on a distant database", dialect => {
  if (dialect === "sqlite") {
    it.skip("has no network to put a distance on", () => undefined);
    return;
  }

  let current: TestNextly;
  let target: URL;
  /** What each test opened, closed after it. */
  let opened: Array<{
    proxy: LatencyProxy;
    adapter: TestAdapter;
    selected: SelectedLimitStore;
  }> = [];

  beforeAll(async () => {
    // Migrates the database, `nextly_limit_store` included.
    current = await createTestNextly({ dialect });
    const url = process.env.DATABASE_URL;
    if (url === undefined) throw new Error("no database to put a distance on");
    target = new URL(url);
  });

  afterEach(async () => {
    for (const { proxy, adapter, selected } of opened) {
      // Whatever a failed test left held finishes first, so nothing below
      // waits on a statement that never ends.
      proxy.resume();
      await selected.close();
      // Ended by the adapter before the proxy closes: a connection cut
      // under a pooled client would be an error nobody is listening for.
      await adapter.disconnect();
      await proxy.close();
    }
    opened = [];
  });

  afterAll(async () => {
    await current.destroy();
  });

  /**
   * A site's sign-in limiter on the database store, `roundTripMs` from its
   * database, as a serverless function that has not counted anything yet
   * holds it: wired as the boot wires it, with the store's default time, on
   * a pool like the one on Vercel (at most 3 connections, none kept open), so
   * a count also opens its connection.
   */
  async function distantSignInLimiter(roundTripMs: number) {
    const proxy = await startLatencyProxy({
      host: target.hostname,
      port: Number(target.port) || (dialect === "mysql" ? 3306 : 5432),
      roundTripMs,
    });
    const proxied = new URL(target.href);
    proxied.hostname = "127.0.0.1";
    proxied.port = String(proxy.port);
    const adapter = await createAdapter({
      type: dialect,
      url: proxied.href,
      pool: { max: 3, min: 0, idleTimeoutMs: IDLE_MS },
    });
    // The connection the adapter checked on connecting closes, as a
    // function's idle connections do between requests.
    await new Promise(resolve => setTimeout(resolve, IDLE_MS * 3));
    const secret = "a secret for the distant sign-in limit";
    const selected = selectLimitStore("database", {
      adapter,
      secret,
    });
    opened.push({ proxy, adapter, selected });
    const counts = coreRateLimitStoreFor(
      undefined,
      () => selected.store,
      secret
    );
    return { proxy, limiter: new RateLimiter(counts) };
  }

  describe.each([90, 150])("%i ms away", roundTripMs => {
    it("lets a process's first sign-in through, and counts it", async () => {
      const { limiter } = await distantSignInLimiter(roundTripMs);
      const key = freshKey();

      const first = await timed(limiter.check(key, 5, WINDOW_MS));

      expect(first.error).toBeUndefined();
      expect(first.value?.allowed).toBe(true);
      expect(first.value?.remaining).toBe(4);
      // Counted once: the next attempt finds the first one in the store.
      const second = await limiter.check(key, 5, WINDOW_MS);
      expect(second.remaining).toBe(3);
    });
  });

  it("stops concurrent attempts at the limit, counting each once", async () => {
    const { limiter } = await distantSignInLimiter(90);
    const key = freshKey();
    const limit = 3;

    const attempts = await Promise.all(
      Array.from({ length: ATTEMPTS }, () =>
        timed(limiter.check(key, limit, WINDOW_MS))
      )
    );

    // None answered as unavailable: every attempt was decided by its count.
    expect(attempts.map(attempt => attempt.error)).toEqual(
      Array.from({ length: ATTEMPTS }, () => undefined)
    );
    expect(attempts.filter(attempt => attempt.value?.allowed)).toHaveLength(
      limit
    );
    // The store holds exactly the admitted attempts: refusals record nothing.
    const after = await limiter.check(key, limit, WINDOW_MS);
    expect(after.allowed).toBe(false);
    expect(after.remaining).toBe(0);
  });

  it("still refuses sign-in, within the time, once the database stops answering", async () => {
    const { proxy, limiter } = await distantSignInLimiter(90);
    // Connected and counting, as a running site is.
    await limiter.check(freshKey(), 5, WINDOW_MS);
    proxy.hold();

    const stalled = await timed(limiter.check(freshKey(), 5, WINDOW_MS));

    expect(limitStoreUnavailableReason(stalled.error)).toBe("timeout");
    expect(stalled.ms).toBeGreaterThanOrEqual(LIMIT_STORE_CALL_TIMEOUT_MS - 50);
    expect(stalled.ms).toBeLessThan(LIMIT_STORE_CALL_TIMEOUT_MS + 1000);
    // The stalled statements finish, so their connection closes cleanly.
    proxy.resume();
  });
});

describe("a site's rateLimit.storeTimeoutMs, at boot", () => {
  let booted: TestNextly | undefined;

  afterEach(async () => {
    await booted?.destroy();
    booted = undefined;
  });

  /** What a call came to: "answered", or the unavailable reason. */
  const outcomeOf = (call: Promise<unknown>) =>
    call.then(
      () => "answered",
      (error: unknown) => limitStoreUnavailableReason(error)
    );

  it("holds the selected store, and core's own limits on it, to the site's time", async () => {
    const memory = createMemoryLimitStore();
    // An app's own store that answers in 300 ms, inside the default time.
    const slow: LimitStore = {
      shared: true,
      update: async (keys, apply) => {
        await new Promise(resolve => setTimeout(resolve, 300));
        return memory.update(keys, apply);
      },
      read: keys => memory.read(keys),
      sweep: () => memory.sweep(),
    };
    booted = await createTestNextly({
      rateLimit: sanitizeConfig({
        rateLimit: { store: slow, storeTimeoutMs: 100 },
      }).rateLimit,
    });

    const outcomes = await Promise.all([
      outcomeOf(
        container
          .get<LimitStore>("limitStore")
          .update(["k"], () => ({ write: new Map(), result: undefined }))
      ),
      outcomeOf(
        container
          .get<RateLimitStore>("coreRateLimitStore")
          .increment("auth-ip:203.0.113.1", WINDOW_MS)
      ),
    ]);

    expect(outcomes).toEqual(["timeout", "timeout"]);
  });

  it("holds an app's store of the earlier contract to the site's time", async () => {
    const earlier = new InMemoryRateLimitStore();
    const slowEarlier: RateLimitStore = {
      increment: async (key, windowMs) => {
        await new Promise(resolve => setTimeout(resolve, 300));
        return earlier.increment(key, windowMs);
      },
      reset: key => earlier.reset(key),
    };
    booted = await createTestNextly({
      rateLimit: sanitizeConfig({
        rateLimit: { store: slowEarlier, storeTimeoutMs: 100 },
      }).rateLimit,
    });

    expect(
      await outcomeOf(
        container
          .get<RateLimitStore>("coreRateLimitStore")
          .increment("auth-ip:203.0.113.1", WINDOW_MS)
      )
    ).toBe("timeout");
  });
});
