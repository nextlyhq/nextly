/**
 * What `rateLimit.store` selects, for the limit store contract and for core's
 * own limits, and that an app's store of the earlier contract keeps serving
 * those.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { InMemoryRateLimitStore } from "../../../middleware/rate-limit";
import { restLimitCounts } from "../../../middleware/rest-limits";
import { sanitizeConfig } from "../../../shared/types/config";
import { LIMIT_STORE_CALL_TIMEOUT_MS } from "../call-deadline";
import { coreRateLimitStoreFor } from "../core-limit-store";
import { limitStoreUnavailableReason, type LimitStore } from "../limit-store";
import {
  resolveStoreSetting,
  resolveSweepSetting,
} from "../limit-store-setting";
import { createMemoryLimitStore } from "../memory-limit-store";
import { selectLimitStore } from "../select-limit-store";

/** An adapter the selection may hand the database store, and nothing calls. */
const adapter = {
  getCapabilities: () => ({ dialect: "sqlite" }),
} as unknown as DrizzleAdapter;

describe("rateLimit.store", () => {
  it("selects memory by default and when named", () => {
    expect(resolveStoreSetting(undefined)).toEqual({ selection: "memory" });
    expect(resolveStoreSetting("memory")).toEqual({ selection: "memory" });
  });

  it("selects the database when named", () => {
    expect(resolveStoreSetting("database")).toEqual({ selection: "database" });
  });

  it("selects an app's own store of the limit store contract", () => {
    const own = createMemoryLimitStore();
    expect(resolveStoreSetting(own)).toEqual({ selection: own });
  });

  it("keeps an app's store of the earlier contract for core's own limits, and counts newer limits in memory", () => {
    const earlier = new InMemoryRateLimitStore();
    expect(resolveStoreSetting(earlier)).toEqual({
      selection: "memory",
      legacy: earlier,
    });
  });

  it("refuses anything else, naming the setting", () => {
    expect(() => resolveStoreSetting("redis")).toThrow(
      expect.objectContaining({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [expect.objectContaining({ path: "rateLimit.store" })],
        },
      })
    );
  });

  it("reaches the sanitized config under both contracts", () => {
    const earlier = new InMemoryRateLimitStore();
    const withEarlier = sanitizeConfig({
      rateLimit: { enabled: true, store: earlier },
    });
    expect(withEarlier.rateLimit?.store).toBe(earlier);
    expect(withEarlier.rateLimit?.limitStore).toBe("memory");

    const withDatabase = sanitizeConfig({
      rateLimit: {
        enabled: true,
        store: "database",
        singleInstance: true,
        maxEntries: 50,
      },
    });
    // Core's own limits see no store of the earlier contract, as before.
    expect(withDatabase.rateLimit?.store).toBeUndefined();
    expect(withDatabase.rateLimit?.limitStore).toBe("database");
    expect(withDatabase.rateLimit?.singleInstance).toBe(true);
    expect(withDatabase.rateLimit?.maxEntries).toBe(50);

    const byDefault = sanitizeConfig({});
    expect(byDefault.rateLimit?.limitStore).toBe("memory");
    expect(byDefault.rateLimit?.singleInstance).toBe(false);
  });

  it("refuses a bound that is not a positive whole number", () => {
    expect(() =>
      sanitizeConfig({ rateLimit: { enabled: true, maxEntries: 0 } })
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    expect(() =>
      sanitizeConfig({ rateLimit: { enabled: true, maxEntries: 1.5 } })
    ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
  });

  it("builds the store each selection names: memory unshared, the database and an app's own shared", async () => {
    const memory = selectLimitStore("memory", { adapter, secret: "s" });
    expect(memory.store.shared).toBe(false);

    const database = selectLimitStore("database", { adapter, secret: "s" });
    expect(database.store.shared).toBe(true);
    await database.close();

    const own = { ...createMemoryLimitStore(), shared: true };
    expect(selectLimitStore(own, { adapter, secret: "s" }).store.shared).toBe(
      true
    );
  });
});

/** A memory store whose every update answers `delayMs` after it is asked. */
function slowStore(delayMs: number): LimitStore {
  const store = createMemoryLimitStore();
  return {
    shared: false,
    update: async (keys, apply) => {
      await new Promise(resolve => setTimeout(resolve, delayMs));
      return store.update(keys, apply);
    },
    read: keys => store.read(keys),
    sweep: () => store.sweep(),
  };
}

/** What a sign-in attempt on `store` came to: its record, or the unavailable reason. */
async function signInOn(store: LimitStore, timeoutMs?: number) {
  const selected = selectLimitStore(store, {
    adapter,
    secret: "s",
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const counts = coreRateLimitStoreFor(undefined, () => selected.store, "s");
  const consume = counts.consume;
  if (consume === undefined) throw new Error("the core store has no consume");
  return consume.call(counts, "auth-ip:203.0.113.1", 5, 60_000).then(
    record => ({ record }),
    (error: unknown) => ({ reason: limitStoreUnavailableReason(error) })
  );
}

describe("rateLimit.storeTimeoutMs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives a store, by default, the time a first count over a distant database takes", async () => {
    vi.useFakeTimers();
    // A process's first count on the database store, 150 ms from its
    // database: a new connection, a recount, and the count's own transaction.
    const attempt = signInOn(slowStore(3_000));
    await vi.advanceTimersByTimeAsync(3_000);

    expect(await attempt).toEqual({
      record: expect.objectContaining({ allowed: true, count: 1 }),
    });
  });

  it("still answers a store that does not answer as unavailable, at the default time", async () => {
    vi.useFakeTimers();
    const attempt = signInOn(slowStore(60_000));
    await vi.advanceTimersByTimeAsync(LIMIT_STORE_CALL_TIMEOUT_MS);

    expect(await attempt).toEqual({ reason: "timeout" });
  });

  it("holds every store call to the time the site set", async () => {
    vi.useFakeTimers();
    const refused = signInOn(slowStore(300), 200);
    const answered = signInOn(slowStore(300), 400);
    await vi.advanceTimersByTimeAsync(400);

    expect(await refused).toEqual({ reason: "timeout" });
    expect(await answered).toEqual({
      record: expect.objectContaining({ allowed: true }),
    });
  });

  it("holds an app's store of the earlier contract to the time the site set, for sign-in and the REST limit alike", async () => {
    vi.useFakeTimers();
    const earlier = new InMemoryRateLimitStore();
    const slowEarlier = {
      increment: async (key: string, windowMs: number) => {
        await new Promise(resolve => setTimeout(resolve, 300));
        return earlier.increment(key, windowMs);
      },
      reset: (key: string) => earlier.reset(key),
    };
    const reasonOf = (call: Promise<unknown>) =>
      call.then(
        () => "answered",
        (error: unknown) => limitStoreUnavailableReason(error)
      );
    const signIn = coreRateLimitStoreFor(
      slowEarlier,
      () => createMemoryLimitStore(),
      "s",
      200
    );
    const rest = restLimitCounts(
      { store: slowEarlier, storeTimeoutMs: 200 },
      () => Promise.resolve()
    );
    const signInByDefault = coreRateLimitStoreFor(
      slowEarlier,
      () => createMemoryLimitStore(),
      "s"
    );

    const outcomes = Promise.all([
      reasonOf(signIn.increment("k", 60_000)),
      reasonOf(rest.increment("k", 60_000)),
      reasonOf(signInByDefault.increment("k", 60_000)),
    ]);
    await vi.advanceTimersByTimeAsync(300);

    expect(await outcomes).toEqual(["timeout", "timeout", "answered"]);
  });

  it("keeps the default for a time no timer keeps, from a config defineConfig never checked", async () => {
    vi.useFakeTimers();
    // A timer given NaN, or more than 2^31 - 1 ms, fires at once: held to
    // such a time, every call would be refused.
    const attempts = [Number.NaN, 2 ** 31, 0].map(timeoutMs =>
      signInOn(slowStore(300), timeoutMs)
    );
    await vi.advanceTimersByTimeAsync(300);

    for (const attempt of attempts) {
      expect(await attempt).toEqual({
        record: expect.objectContaining({ allowed: true }),
      });
    }
  });

  it("reaches the sanitized config, and refuses what is not a whole number of milliseconds up to a minute", () => {
    expect(
      sanitizeConfig({ rateLimit: { enabled: true, storeTimeoutMs: 8000 } })
        .rateLimit?.storeTimeoutMs
    ).toBe(8000);
    expect(sanitizeConfig({}).rateLimit?.storeTimeoutMs).toBeUndefined();
    for (const storeTimeoutMs of [0, -1, 1.5, 60_001, Number.NaN]) {
      expect(() =>
        sanitizeConfig({ rateLimit: { enabled: true, storeTimeoutMs } })
      ).toThrow(expect.objectContaining({ code: "VALIDATION_ERROR" }));
    }
  });
});

describe("rateLimit.sweep", () => {
  it("keeps the store's own timer when nothing is set", () => {
    expect(resolveSweepSetting(undefined)).toBe("timer");
    expect(sanitizeConfig({}).rateLimit?.sweep).toBe("timer");
  });

  it.each(["timer", "jobs", "app"] as const)("takes %s as set", sweep => {
    expect(sanitizeConfig({ rateLimit: { sweep } }).rateLimit?.sweep).toBe(
      sweep
    );
  });

  it("refuses any other value, naming the setting", () => {
    for (const wrong of ["cron", "", "TIMER", 5, null]) {
      let failure: unknown;
      try {
        resolveSweepSetting(wrong);
      } catch (error) {
        failure = error;
      }
      expect(failure, String(wrong)).toMatchObject({
        code: "VALIDATION_ERROR",
      });
      expect(JSON.stringify(failure), String(wrong)).toContain(
        "rateLimit.sweep"
      );
    }
  });
});
