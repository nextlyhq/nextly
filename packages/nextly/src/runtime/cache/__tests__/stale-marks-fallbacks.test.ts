/**
 * What a revalidate profile does when its stale mark cannot be kept:
 *
 * - with no stale marks published, or no table for them yet, the tags expire
 *   at once, as before marks were kept, and the table is used as soon as it
 *   exists, with no restart;
 * - a stale marks read that fails keeps the marks known before, and the
 *   expiries read beside it still count;
 * - a refused stale record is retried as a stale mark, and expired at once
 *   instead once it has been refused for longer than the retries' bound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import { holdFailedStaleMark, STALE_MARK_RETRY_MS } from "../record-retry";
import { mergeStaleMark } from "../tag-stale-marks";
import {
  expireTags,
  MAX_LEDGER_CALLS_IN_FLIGHT,
  publishTagExpiryLedger,
  TAG_LOOKUP_TTL_MS,
} from "../tag-expiry-view";
import useCacheHandler from "../use-cache-handler";

import {
  MAX,
  memoryLedger,
  memoryStaleMarks,
  resetCacheState,
  useCacheFill,
  useCacheRead,
} from "./stale-marks-fixtures";

const T0 = Date.UTC(2026, 11, 23, 12, 0, 0);

const warn = vi.fn();
const info = vi.fn();
const ignore = () => undefined;

/** The warnings logged so far of `kind`. */
const logged = (kind: string) =>
  warn.mock.calls.filter(
    ([payload]) => (payload as { kind?: unknown }).kind === kind
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  resetCacheState();
  warn.mockReset();
  info.mockReset();
  setNextlyLogger({ warn, error: ignore, info, debug: ignore });
});
afterEach(() => {
  publishTagExpiryLedger(null);
  vi.useRealTimers();
  setNextlyLogger(undefined);
});

const fill = (key: string, tags: string[]) =>
  useCacheHandler.set(key, Promise.resolve(useCacheFill("v", tags)));

describe("a profile whose stale mark cannot be kept", () => {
  it("expires the tags at once when no stale marks are published", async () => {
    const ledger = memoryLedger();
    publishTagExpiryLedger(ledger.ledger);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], MAX);

    expect(await useCacheRead("k")).toBe("miss");
    expect(ledger.record).toHaveBeenCalledWith(["posts"]);
  });

  it("expires the tags at once while the table is missing, and marks them once it exists, with no restart", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    // No table: the store writes nothing and says so.
    marks.record.mockResolvedValueOnce(false);
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("before-migrate", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], MAX);
    expect(await useCacheRead("before-migrate")).toBe("miss");
    expect(ledger.record).toHaveBeenCalledTimes(1);

    // `nextly migrate` has run: the same store now records.
    vi.advanceTimersByTime(1);
    await fill("after-migrate", ["pages"]);
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["pages"], MAX);
    expect(await useCacheRead("after-migrate")).toBe("stale");
    expect(marks.rows.has("pages")).toBe(true);
    expect(ledger.record).toHaveBeenCalledTimes(1);
  });
});

describe("a stale marks read that fails", () => {
  it("keeps the marks known before, warns once, and still reads the expiries", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    await fill("other", ["pages"]);
    vi.advanceTimersByTime(1000);
    marks.markElsewhere("posts", 60_000);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("stale");

    marks.marksOf.mockRejectedValue(new Error("connection reset"));
    ledger.recordElsewhere("pages");
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);

    expect(await useCacheRead("k")).toBe("stale");
    expect(await useCacheRead("other")).toBe("miss");
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("stale");
    expect(logged("cache-tag-ledger-unreachable")).toHaveLength(1);
  });
});

describe("a refused stale record", () => {
  it("is retried as a stale mark, and other instances learn of it", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], MAX);
    // This process marked it anyway, and serves it stale meanwhile.
    expect(await useCacheRead("k")).toBe("stale");
    expect(marks.rows.has("posts")).toBe(false);
    expect(logged("cache-tag-stale-mark-failed")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(marks.rows.has("posts")).toBe(true);
    expect(ledger.record).not.toHaveBeenCalled();
    expect(info.mock.calls.map(([payload]) => payload.kind)).toContain(
      "cache-tag-record-recovered"
    );
  });

  it("keeps a newer refused mark of the same tag when an older retry lands", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    // The retry's statement reads the database's time, then answers only
    // once the test lets it: a write stamped before the newer mark below.
    let answer: () => void = () => {};
    marks.record.mockImplementationOnce(async (tags, windowMs) => {
      const at = marks.now();
      await new Promise<void>(resolve => {
        answer = resolve;
      });
      for (const tag of tags) {
        marks.rows.set(tag, mergeStaleMark(marks.rows.get(tag), at, windowMs));
      }
      return { at };
    });
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], MAX);
    // The retry starts, and waits on the database.
    await vi.advanceTimersByTimeAsync(1_000);
    vi.advanceTimersByTime(100);
    // A newer mark of the same tag is refused while the retry waits.
    const newerAt = Date.now();
    await useCacheHandler.updateTags(["posts"], { expire: 600 });
    answer();
    await vi.advanceTimersByTimeAsync(10_000);

    // Other instances learn of the newer mark too, not only the older one.
    expect(marks.rows.get("posts")?.staleAt).toBeGreaterThanOrEqual(newerAt);
  });

  it("records only what is left of the mark's window when a retry lands", async () => {
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    const markedAt = Date.now();
    await useCacheHandler.updateTags(["posts"], { expire: 60 });
    await vi.advanceTimersByTimeAsync(5_000);

    // The window still ends where the mark asked, not a minute after the retry.
    expect(marks.rows.get("posts")?.staleExpiresAt).toBe(markedAt + 60_000);
  });

  it("is expired at once instead when its window ends before a retry lands", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    marks.record
      .mockRejectedValueOnce(new Error("deadlock detected"))
      .mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], { expire: 2 });
    // Refused at once and at the first retry; the next retry comes after the
    // two-second window has ended.
    await vi.advanceTimersByTimeAsync(10_000);

    expect(marks.rows.has("posts")).toBe(false);
    expect(ledger.rows.has("posts")).toBe(true);
    expect(logged("cache-tag-stale-mark-expired-at-once")).toHaveLength(1);
  });

  it("never lengthens a window a newer mark from another instance set", async () => {
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    // This instance's "max" is refused.
    await useCacheHandler.updateTags(["posts"], MAX);
    vi.advanceTimersByTime(500);
    // Another instance marks the tag with a ten-second window after it.
    marks.markElsewhere("posts", 10_000);
    const newer = marks.rows.get("posts");
    // The refused "max" is retried after that newer mark.
    await vi.advanceTimersByTimeAsync(5_000);

    expect(marks.record.mock.calls.length).toBe(2);
    expect(marks.rows.get("posts")?.staleExpiresAt).toBe(newer?.staleExpiresAt);
  });

  it("retries two refused marks of a tag with the later one's window, as marks join", async () => {
    const marks = memoryStaleMarks();
    marks.record
      .mockRejectedValueOnce(new Error("deadlock detected"))
      .mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], { expire: 600 });
    vi.advanceTimersByTime(100);
    const laterAt = Date.now();
    await useCacheHandler.updateTags(["posts"], { expire: 3600 });
    await vi.advanceTimersByTimeAsync(5_000);

    // The later mark set the end, as it would have had both been recorded.
    expect(marks.rows.get("posts")?.staleExpiresAt).toBe(laterAt + 3_600_000);
  });

  it("records a mark given up as an expiry, though an earlier refused expiry of the tag landed late", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    // The expiry's statement runs at once, but answers only after its call
    // was given up on.
    let land: () => void = () => {};
    ledger.record.mockImplementationOnce(async tags => {
      const at = Date.now();
      await new Promise<void>(resolve => {
        land = resolve;
      });
      for (const tag of tags) ledger.rows.set(tag, at);
      return new Map(tags.map(tag => [tag, at] as const));
    });
    marks.record.mockRejectedValue(new Error("deadlock detected"));
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    const expiring = useCacheHandler.updateTags(["posts"]);
    await vi.advanceTimersByTimeAsync(5_000);
    await expiring;
    // A newer stale mark, refused, whose window ends before the first retry.
    const markedAt = Date.now();
    await useCacheHandler.updateTags(["posts"], { expire: 0.5 });
    // The given-up expiry lands now, before that retry.
    land();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);

    // The mark, expired at once, reached the ledger after the old expiry.
    expect(ledger.rows.get("posts")).toBeGreaterThanOrEqual(markedAt);
  });

  it("records a tag refused again during an earlier group's retry with its newer window, not the one it was grouped by", async () => {
    const marks = memoryStaleMarks();
    const write = marks.record.getMockImplementation();
    let answer: () => void = () => {};
    marks.record
      .mockRejectedValueOnce(new Error("deadlock detected"))
      .mockRejectedValueOnce(new Error("deadlock detected"))
      // The retry of the first group waits on the database.
      .mockImplementationOnce(async (tags, windowMs, options) => {
        await new Promise<void>(resolve => {
          answer = resolve;
        });
        return (await write?.(tags, windowMs, options)) ?? { at: undefined };
      })
      // A newer mark of the second group's tag is refused meanwhile.
      .mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await fill("k", ["first", "second"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["first"], { expire: 60 });
    await useCacheHandler.updateTags(["second"], { expire: 600 });
    await vi.advanceTimersByTimeAsync(1_000);
    vi.advanceTimersByTime(100);
    const newerAt = Date.now();
    await useCacheHandler.updateTags(["second"], { expire: 30 });
    answer();
    await vi.advanceTimersByTimeAsync(10_000);

    // The newer mark set the end, as it would have had it been recorded.
    expect(marks.rows.get("second")?.staleExpiresAt).toBe(newerAt + 30_000);
  });

  it("expires a retried mark at once when its window ends while it waits for a record slot", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    // Every record slot taken by expiries whose statements have not answered.
    const release: (() => void)[] = [];
    const write = ledger.record.getMockImplementation();
    ledger.record.mockImplementation(async tags => {
      await new Promise<void>(resolve => release.push(resolve));
      return (await write?.(tags)) ?? new Map();
    });
    publishTagExpiryLedger(ledger.ledger, marks.store);
    for (let i = 0; i < MAX_LEDGER_CALLS_IN_FLIGHT; i += 1) {
      void expireTags([`busy-${i}`]);
    }
    const deadline = Date.now() + 2_000;
    holdFailedStaleMark(["posts"], 2);
    // The retry starts with a second of the window left, and waits for a slot.
    await vi.advanceTimersByTimeAsync(1_000);
    // A slot frees only after the window has ended.
    await vi.advanceTimersByTimeAsync(1_500);
    ledger.record.mockImplementation(
      async tags => (await write?.(tags)) ?? new Map()
    );
    release.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    for (const go of release.splice(0)) go();
    await vi.advanceTimersByTimeAsync(10_000);

    // No window past the one the mark asked for reaches other instances.
    const row = marks.rows.get("posts");
    expect(row === undefined || row.staleExpiresAt <= deadline).toBe(true);
  });

  it("follows the shared row once a retried mark of this process's has landed", async () => {
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValueOnce(new Error("deadlock detected"));
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    // This process's one-second mark is refused, and lands on its retry.
    await useCacheHandler.updateTags(["posts"], { expire: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(marks.rows.has("posts")).toBe(true);
    // Another instance then extends the window to a minute.
    marks.markElsewhere("posts", 60_000);
    // Past this process's own window, after a lookup that read both.
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);

    expect(await useCacheRead("k")).toBe("stale");
  });

  it("is expired at once instead once it has been refused for longer than the retries' bound", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    marks.record.mockRejectedValue(new Error("permission denied"));
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await fill("k", ["posts"]);
    vi.advanceTimersByTime(1);

    await useCacheHandler.updateTags(["posts"], MAX);
    await vi.advanceTimersByTimeAsync(STALE_MARK_RETRY_MS - 1_000);
    expect(ledger.record).not.toHaveBeenCalled();
    expect(marks.record.mock.calls.length).toBeGreaterThan(2);

    await vi.advanceTimersByTimeAsync(31_000);

    // Recorded as an expiry for every other instance, and said once.
    expect(ledger.rows.has("posts")).toBe(true);
    expect(logged("cache-tag-stale-mark-expired-at-once")).toHaveLength(1);
    const tries = marks.record.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(marks.record.mock.calls.length).toBe(tries);
  });
});
