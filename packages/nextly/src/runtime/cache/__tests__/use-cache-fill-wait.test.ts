/**
 * A `use cache` read waits for another request's fill of the same key for at
 * most a bound, one second unless the site sets another, then answers a miss
 * so its caller renders the value itself; a fill still under way past the
 * bound stops counting as under way, so a later read does not wait on it.
 *
 * The fill here is a promise nothing ever settles, as a render that hangs or a
 * frozen instance leaves one, rather than one resolved later. What separates
 * a sound handler from a plausible broken one: one that waits without limit
 * (the read never answers), one that times out the waiting read but keeps the
 * fill as under way (every later read waits its own bound again), and one that
 * gives up on a fill that does settle in time (a read misses a value that was
 * there).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_FILL_WAIT_MS } from "../cache-config";
import type { TagExpiryLedger } from "../tag-expiry-ledger";
import { publishTagExpiryLedger } from "../tag-expiry-view";
import useCacheHandler, { publishFillWaitMs } from "../use-cache-handler";

const T0 = Date.UTC(2026, 9, 30, 12, 0, 0);

/** A ledger that has recorded nothing, answering at once. */
const emptyLedger: TagExpiryLedger = {
  record: async tags => new Map(tags.map(tag => [tag, Date.now()] as const)),
  expiriesOf: async () => ({ now: undefined, expired: new Map() }),
  prune: async () => 0,
};

const entry = (text: string) => ({
  value: new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  }),
  tags: ["posts"],
  stale: 0,
  timestamp: Date.now(),
  expire: 3600,
  revalidate: 900,
});

/** A fill whose render never settles. */
function hangingFill(): Promise<ReturnType<typeof entry>> {
  return new Promise(() => undefined);
}

/** Whether `promise` has settled once pending timers and microtasks up to `ms` from now have run. */
async function settledWithin<T>(
  promise: Promise<T>,
  ms: number
): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  for (const key of [
    "__nextly_tag_expiry_view",
    "__nextly_cache_entries",
    "__nextly_cache_reads",
    "__nextly_cache_reads_overflowed_at",
  ]) {
    delete (globalThis as Record<string, unknown>)[key];
  }
  publishFillWaitMs(undefined);
  publishTagExpiryLedger(emptyLedger);
});
afterEach(() => {
  publishFillWaitMs(undefined);
  vi.useRealTimers();
});

describe("a use cache read during another request's fill", () => {
  it("waits one second by default", () => {
    expect(DEFAULT_FILL_WAIT_MS).toBe(1_000);
  });

  it("answers a miss once the bound passes, for a fill that never settles", async () => {
    void useCacheHandler.set("k", hangingFill());
    const reading = useCacheHandler.get("k", []);

    expect(await settledWithin(reading, DEFAULT_FILL_WAIT_MS - 1)).toBe(false);
    expect(await settledWithin(reading, 1)).toBe(true);
    expect(await reading).toBeUndefined();
  });

  it("stops counting that fill as under way, so a later read does not wait at all", async () => {
    void useCacheHandler.set("k", hangingFill());
    const first = useCacheHandler.get("k", []);
    await settledWithin(first, DEFAULT_FILL_WAIT_MS);

    const later = useCacheHandler.get("k", []);
    expect(await settledWithin(later, 0)).toBe(true);
    expect(await later).toBeUndefined();
  });

  it("still waits for a fill that settles within the bound, and reads its value", async () => {
    let finish!: (value: ReturnType<typeof entry>) => void;
    const pending = new Promise<ReturnType<typeof entry>>(resolve => {
      finish = resolve;
    });
    const writing = useCacheHandler.set("k", pending);
    const reading = useCacheHandler.get("k", []);
    await vi.advanceTimersByTimeAsync(DEFAULT_FILL_WAIT_MS - 100);
    finish(entry("fresh"));
    await writing;
    const found = await reading;
    expect(found).toBeDefined();
    expect(await new Response(found?.value).text()).toBe("fresh");
  });

  it("waits the bound the site set instead of the default", async () => {
    publishFillWaitMs(250);
    void useCacheHandler.set("k", hangingFill());
    const reading = useCacheHandler.get("k", []);

    expect(await settledWithin(reading, 249)).toBe(false);
    expect(await settledWithin(reading, 1)).toBe(true);
    expect(await reading).toBeUndefined();
  });
});
