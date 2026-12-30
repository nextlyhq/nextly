/**
 * A revalidate profile through nextly's cache handlers, against the expiry
 * ledger and the stale marks kept in memory:
 *
 * - the profile split: no profile, `{ expire: 0 }` and `updateTag` expire at
 *   once; `"max"` and `{ expire: N }` mark the tags stale, on both handlers;
 * - the read rules: an entry begun before a mark is served stale until the
 *   window ends and not at all after it, one begun after it is fresh, and an
 *   expiry wins over any mark;
 * - an entry refreshed inside the window outlives the window;
 * - a later `"max"` never cancels an immediate expiry, whichever came first;
 * - `getExpiration` counts a mark only once it has made entries gone;
 * - a `use cache` fill begun before a mark is stored, and a page that joined
 *   it is marked stale too, within the depth bound;
 * - another instance's mark is judged on the database's clock by the lower
 *   bound learned for it: its window's end late, never early.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
import type { TagExpiryDurations } from "../revalidate-profile";
import { publishTagExpiryLedger, TAG_LOOKUP_TTL_MS } from "../tag-expiry-view";
import useCacheHandler from "../use-cache-handler";

import {
  cachedFetch,
  fetchRead,
  MAX,
  memoryLedger,
  memoryStaleMarks,
  resetCacheState,
  useCacheFill,
  useCacheRead,
} from "./stale-marks-fixtures";

const T0 = Date.UTC(2026, 11, 23, 12, 0, 0);
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ignore = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  resetCacheState();
  setNextlyLogger({ warn: ignore, error: ignore, info: ignore, debug: ignore });
});
afterEach(() => {
  publishTagExpiryLedger(null);
  vi.useRealTimers();
  setNextlyLogger(undefined);
});

/** Each handler, driven the same way: fill a key under tags, read it, expire tags. */
const HANDLERS = {
  "use cache": {
    fill: (key: string, tags: string[], at = Date.now()) =>
      useCacheHandler.set(key, Promise.resolve(useCacheFill("v", tags, at))),
    read: useCacheRead,
    expire: (tags: string[], durations?: TagExpiryDurations) =>
      useCacheHandler.updateTags(tags, durations),
  },
  incremental: {
    fill: (key: string, tags: string[]) =>
      new IncrementalHandler().set(key, cachedFetch(), { tags }),
    read: (key: string) => fetchRead(key),
    expire: (tags: string[], durations?: TagExpiryDurations) =>
      new IncrementalHandler().revalidateTag(tags, durations),
  },
};

describe.each(Object.entries(HANDLERS))(
  "a revalidate profile on the %s handler",
  (_name, handler) => {
    it.each([
      ["no profile, as revalidateTag(tag) and updateTag pass", undefined],
      ["{ expire: 0 }, as Nextly's own writes pass", { expire: 0 }],
      ["an empty profile", {}],
    ] as const)("%s expires the tags at once", async (_profile, durations) => {
      const ledger = memoryLedger();
      const marks = memoryStaleMarks();
      publishTagExpiryLedger(ledger.ledger, marks.store);
      await handler.fill("k", ["posts"]);
      vi.advanceTimersByTime(1);

      await handler.expire(["posts"], durations);

      expect(await handler.read("k")).toBe("miss");
      expect(ledger.record).toHaveBeenCalledWith(["posts"]);
      expect(marks.record).not.toHaveBeenCalled();
    });

    it.each([
      ['"max"', MAX, SEVEN_DAYS_MS],
      ["{ expire: 60 }", { expire: 60 }, 60_000],
    ] as const)(
      "%s marks the tags stale on every instance, capped at seven days",
      async (_profile, durations, windowMs) => {
        const ledger = memoryLedger();
        const marks = memoryStaleMarks();
        publishTagExpiryLedger(ledger.ledger, marks.store);
        await handler.fill("k", ["posts"]);
        vi.advanceTimersByTime(1);

        await handler.expire(["posts"], durations);

        expect(await handler.read("k")).toBe("stale");
        // A first mark, not a retry: it sets the window's end.
        expect(marks.record).toHaveBeenCalledWith(["posts"], windowMs, {
          retried: false,
        });
        expect(ledger.record).not.toHaveBeenCalled();
      }
    );

    it('never lets a later "max" cancel an immediate expiry, whichever came first', async () => {
      const ledger = memoryLedger();
      const marks = memoryStaleMarks();
      publishTagExpiryLedger(ledger.ledger, marks.store);
      await handler.fill("before-both", ["posts"]);
      vi.advanceTimersByTime(1);
      await handler.expire(["posts"], { expire: 0 });
      vi.advanceTimersByTime(1);
      await handler.expire(["posts"], MAX);
      expect(await handler.read("before-both")).toBe("miss");

      // And the other way round, on a tag of its own.
      await handler.fill("before-both-again", ["pages"]);
      vi.advanceTimersByTime(1);
      await handler.expire(["pages"], MAX);
      vi.advanceTimersByTime(1);
      await handler.expire(["pages"], { expire: 0 });
      expect(await handler.read("before-both-again")).toBe("miss");
    });
  }
);

describe("the read rules for another instance's mark", () => {
  /**
   * A ledger and stale marks published, an entry filled under `posts`, then
   * marked by another instance a second later; returned a lookup's lifetime
   * after the mark, when this instance asks again.
   */
  async function filledThenMarkedElsewhere(windowMs: number) {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(1000);
    marks.markElsewhere("posts", windowMs);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    return { ledger, marks };
  }

  it("serves an entry begun before the mark stale until the window ends, and not at all after", async () => {
    await filledThenMarkedElsewhere(10_000);
    expect(await useCacheRead("k")).toBe("stale");
    vi.advanceTimersByTime(10_000);
    expect(await useCacheRead("k")).toBe("miss");
  });

  it("serves an entry begun after the mark as it is", async () => {
    await filledThenMarkedElsewhere(10_000);
    vi.advanceTimersByTime(1000);
    await HANDLERS["use cache"].fill("later", ["posts"]);
    expect(await useCacheRead("later")).toBe("fresh");
  });

  it("refuses an entry an expiry reached, whatever a mark says", async () => {
    const { ledger } = await filledThenMarkedElsewhere(10_000);
    ledger.recordElsewhere("posts");
    expect(await useCacheRead("k")).toBe("miss");
  });

  it("keeps an entry refreshed inside the window after the window ends", async () => {
    await filledThenMarkedElsewhere(20_000);
    expect(await useCacheRead("k")).toBe("stale");
    // The background refresh Next.js runs for a stale read stores a new fill.
    vi.advanceTimersByTime(100);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(20_000);
    expect(await useCacheRead("k")).toBe("fresh");
  });

  it("follows another instance's newer, longer window over this process's own shorter mark", async () => {
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(1000);
    // This process marks with a one-second window; another instance marks
    // half a second later with a minute.
    await useCacheHandler.updateTags(["posts"], { expire: 1 });
    vi.advanceTimersByTime(500);
    marks.markElsewhere("posts", 60_000);
    // Past this process's own window, once its lookup has seen the newer one.
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);

    expect(await useCacheRead("k")).toBe("stale");
  });

  it("follows this process's later, longer mark over an older snapshot by the database's time it landed at, with no render spent", async () => {
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await HANDLERS["use cache"].fill("first", ["posts"]);
    await HANDLERS["use cache"].fill("second", ["posts"]);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    // Another instance's one-second mark; a lookup reads it, and answers
    // only after this process's own minute-long mark has been recorded.
    marks.markElsewhere("posts", 1_000);
    const read = marks.marksOf.getMockImplementation();
    let answer: () => void = () => {};
    marks.marksOf.mockImplementationOnce(async tags => {
      const snapshot = await read?.(tags);
      await new Promise<void>(resolve => {
        answer = resolve;
      });
      return snapshot;
    });
    const reading = useCacheRead("first");
    // The lookup reads the stale marks now, before the mark below.
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], { expire: 60 });
    vi.advanceTimersByTime(19);
    answer();
    await reading;
    // The mark landed at a time on the database's clock, which orders it
    // after the snapshot's one-second mark exactly: its minute sets the end,
    // so past the snapshot's end the entry is still served stale.
    vi.advanceTimersByTime(1_001);
    expect(await useCacheRead("first")).toBe("stale");
    // The next lookup reads the row this process's mark is in.
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);

    expect(await useCacheRead("second")).toBe("stale");
  });

  /**
   * A lookup that reads the ledger first and the stale marks only once the
   * test lets it: what happens between its start and its stale marks read
   * is in or out of the snapshot by when that read runs.
   */
  function lookupHeldBeforeItsMarksRead(
    ledger: ReturnType<typeof memoryLedger>
  ) {
    const read = ledger.ledger.expiriesOf.bind(ledger.ledger);
    let release: () => void = () => {};
    vi.spyOn(ledger.ledger, "expiriesOf").mockImplementationOnce(async tags => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return read(tags);
    });
    return () => release();
  }

  it("lets a newer mark from another instance that its stale marks read found set the end over this process's mark", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    const readMarks = lookupHeldBeforeItsMarksRead(ledger);
    // The lookup begins; this process's "max" lands, then another instance's
    // one-second mark, and only then does the lookup read the stale marks.
    const reading = useCacheRead("k");
    // The lookup begins now, and waits on the ledger.
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], MAX);
    vi.advanceTimersByTime(1);
    marks.markElsewhere("posts", 1_000);
    readMarks();
    await reading;
    // Past the other instance's later, shorter window.
    vi.advanceTimersByTime(1_100);

    expect(await useCacheRead("k")).toBe("miss");
  });

  it("follows the shared row once its stale marks read began after this process's mark was recorded, though the lookup began before", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    const readMarks = lookupHeldBeforeItsMarksRead(ledger);
    const reading = useCacheRead("k");
    // The lookup begins now, and waits on the ledger.
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(1);
    // This process's one-second mark lands, then another instance's minute.
    await useCacheHandler.updateTags(["posts"], { expire: 1 });
    vi.advanceTimersByTime(1);
    marks.markElsewhere("posts", 60_000);
    readMarks();
    await reading;
    vi.advanceTimersByTime(1_001);

    expect(await useCacheRead("k")).toBe("stale");
  });

  it("keeps judging this process's recorded mark when a later stale marks read fails", async () => {
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(1_000);
    // Another instance's ten-second mark, read by a lookup.
    marks.markElsewhere("posts", 10_000);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("stale");
    // This process extends it to a minute, recorded; the next stale marks
    // read fails, so the lookup keeps the mark it read before.
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], { expire: 60 });
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    marks.marksOf.mockRejectedValueOnce(new Error("connection reset"));
    expect(await useCacheRead("k")).toBe("stale");
    // Past the ten seconds the kept mark ran to, within this process's minute.
    vi.advanceTimersByTime(1_000);

    expect(await useCacheRead("k")).toBe("stale");
  });

  it("keeps judging this process's recorded mark when a later ledger read fails", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(ledger.ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(1_000);
    marks.markElsewhere("posts", 10_000);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("stale");
    vi.advanceTimersByTime(1);
    await useCacheHandler.updateTags(["posts"], { expire: 60 });
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    // The next lookup's ledger read fails: it keeps what was known.
    vi.spyOn(ledger.ledger, "expiriesOf").mockRejectedValueOnce(
      new Error("connection reset")
    );
    expect(await useCacheRead("k")).toBe("stale");
    vi.advanceTimersByTime(1_000);

    expect(await useCacheRead("k")).toBe("stale");
  });

  it("serves an incremental entry stale, dated past its revalidate time", async () => {
    const marks = memoryStaleMarks();
    publishTagExpiryLedger(memoryLedger().ledger, marks.store);
    await HANDLERS.incremental.fill("k", ["posts"]);
    vi.advanceTimersByTime(1000);
    marks.markElsewhere("posts", 10_000);
    expect(await fetchRead("k")).toBe("stale");
    vi.advanceTimersByTime(10_000);
    expect(await fetchRead("k")).toBe("miss");
  });
});

describe('an hourly "max" mark', () => {
  it("keeps the window open past its first end, as Next.js's own handler does, so an entry unread since the last mark is still served stale", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    const hour = 60 * 60 * 1000;
    // A cron marks the tag every hour, from the first mark on.
    await useCacheHandler.updateTags(["posts"], MAX);
    for (let i = 1; i < 167; i += 1) {
      vi.advanceTimersByTime(hour);
      await useCacheHandler.updateTags(["posts"], MAX);
    }
    // Filled an hour and a half before the first mark's window ends, and
    // not read again: the marks after it come at 23:00 and at midnight, as
    // the seven days run out.
    vi.advanceTimersByTime(hour / 2);
    await HANDLERS["use cache"].fill("page", ["posts"]);
    vi.advanceTimersByTime(hour / 2);
    await useCacheHandler.updateTags(["posts"], MAX);
    vi.advanceTimersByTime(hour);
    await useCacheHandler.updateTags(["posts"], MAX);
    // Just past the seven days the first mark's window ran to.
    vi.advanceTimersByTime(10 * 60 * 1000);

    expect(await useCacheRead("page")).toBe("stale");
    // Nothing is gone, so Next.js discards no entry for these marks.
    expect(await useCacheHandler.getExpiration(["posts"])).toBe(0);
  });
});

describe("getExpiration and stale marks", () => {
  it("answers no expiry for a mark whose window is open, and the mark once it has ended", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    await useCacheHandler.updateTags(["posts"], { expire: 10 });
    expect(await useCacheHandler.getExpiration(["posts"])).toBe(0);

    vi.advanceTimersByTime(10_001);
    const expiration = await useCacheHandler.getExpiration(["posts"]);
    expect(expiration).toBeGreaterThanOrEqual(T0);
    expect(expiration).toBeLessThan(T0 + 1);
  });

  it("answers an earlier window that ended, while a later one is open", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    await useCacheHandler.updateTags(["posts"], { expire: 1 });
    vi.advanceTimersByTime(2_000);
    await useCacheHandler.updateTags(["posts"], { expire: 60 });

    const expiration = await useCacheHandler.getExpiration(["posts"]);
    expect(expiration).toBeGreaterThanOrEqual(T0);
    expect(expiration).toBeLessThan(T0 + 1);
  });

  it("answers no expiry for another instance's open window, on a clock an hour ahead", async () => {
    const marks = memoryStaleMarks(60 * 60 * 1000);
    publishTagExpiryLedger(memoryLedger(60 * 60 * 1000).ledger, marks.store);
    marks.markElsewhere("posts", 10_000);
    expect(await useCacheHandler.getExpiration(["posts"])).toBe(0);
    vi.advanceTimersByTime(10_000 + TAG_LOOKUP_TTL_MS);
    expect(await useCacheHandler.getExpiration(["posts"])).toBe(T0);
  });
});

describe("a use cache fill begun before a stale mark", () => {
  it("is stored and read stale, and a page that joined it is marked stale too", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    // A render's inner fill begins, held open, before the mark.
    const innerBegan = Date.now();
    let finish: (entry: ReturnType<typeof useCacheFill>) => void = () => {};
    const storing = useCacheHandler.set(
      "inner",
      new Promise(resolve => {
        finish = resolve;
      })
    );
    vi.advanceTimersByTime(10);
    await useCacheHandler.updateTags(["posts"], MAX);
    vi.advanceTimersByTime(10);
    // A page begun after the mark joins the held fill.
    const pageBegan = Date.now();
    vi.advanceTimersByTime(10);
    finish(useCacheFill("old", ["posts"], innerBegan));
    await storing;
    vi.advanceTimersByTime(10);
    await HANDLERS["use cache"].fill("page", ["posts"], pageBegan);
    // A page begun once the fill had finished drew nothing old.
    vi.advanceTimersByTime(10);
    await HANDLERS["use cache"].fill("after", ["posts"]);

    expect(await useCacheRead("inner")).toBe("stale");
    expect(await useCacheRead("page")).toBe("stale");
    expect(await useCacheRead("after")).toBe("fresh");
  });

  it("keeps a joined page gone once its re-mark's window ends, though a later mark re-marks that depth", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    // An inner fill begins, held open, before a mark with a one-second window.
    const innerBegan = Date.now();
    let finish: (entry: ReturnType<typeof useCacheFill>) => void = () => {};
    const storing = useCacheHandler.set(
      "inner",
      new Promise(resolve => {
        finish = resolve;
      })
    );
    vi.advanceTimersByTime(10);
    await useCacheHandler.updateTags(["posts"], { expire: 1 });
    vi.advanceTimersByTime(10);
    // A page begun after the mark joins the held fill, and holds its old value.
    const pageBegan = Date.now();
    vi.advanceTimersByTime(10);
    finish(useCacheFill("old", ["posts"], innerBegan));
    await storing;
    vi.advanceTimersByTime(10);
    await HANDLERS["use cache"].fill("page", ["posts"], pageBegan);

    // Past that window, unread: a later mark, with a fill begun before it and
    // a page that joined that fill, re-marks both depths the page was
    // covered at (the inner fill's, and the page's own for what joined it).
    vi.advanceTimersByTime(2_000);
    const laterInnerBegan = Date.now();
    let finishLater: (
      entry: ReturnType<typeof useCacheFill>
    ) => void = () => {};
    const storingLater = useCacheHandler.set(
      "later-inner",
      new Promise(resolve => {
        finishLater = resolve;
      })
    );
    vi.advanceTimersByTime(10);
    await useCacheHandler.updateTags(["posts"], { expire: 600 });
    vi.advanceTimersByTime(10);
    const laterPageBegan = Date.now();
    vi.advanceTimersByTime(10);
    finishLater(useCacheFill("old", ["posts"], laterInnerBegan));
    await storingLater;
    vi.advanceTimersByTime(10);
    await HANDLERS["use cache"].fill("later-page", ["posts"], laterPageBegan);

    // The page's old value outlived its window: it is not served again.
    expect(await useCacheRead("page")).toBe("miss");
  });

  it("marks joined fills stale three levels deep, and no deeper", async () => {
    publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
    const began = [Date.now()];
    vi.advanceTimersByTime(10);
    await useCacheHandler.updateTags(["posts"], MAX);
    // Each level begins before the one inside it finishes, and is stored as
    // it finishes, each one judged by the re-mark the one before made.
    for (let level = 1; level <= 4; level += 1) {
      vi.advanceTimersByTime(10);
      began.push(Date.now());
      vi.advanceTimersByTime(10);
      await HANDLERS["use cache"].fill(
        `level-${level - 1}`,
        ["posts"],
        began[level - 1]
      );
    }
    vi.advanceTimersByTime(10);
    await HANDLERS["use cache"].fill("level-4", ["posts"], began[4]);

    expect(await useCacheRead("level-0")).toBe("stale");
    expect(await useCacheRead("level-1")).toBe("stale");
    expect(await useCacheRead("level-2")).toBe("stale");
    expect(await useCacheRead("level-3")).toBe("stale");
    // Level 3 was the third re-marked depth: it re-marked nothing more.
    expect(await useCacheRead("level-4")).toBe("fresh");
  });
});

describe("another instance's mark on a clock ahead of this process's", () => {
  it("is judged past its window's end late by the lookup's error, never early", async () => {
    // The database runs a minute ahead, and each lookup reports its time two
    // seconds before it answers: the offset learned is two seconds short.
    const skew = 60_000;
    const marks = memoryStaleMarks(skew, 2_000);
    publishTagExpiryLedger(memoryLedger(skew).ledger, marks.store);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(1000);
    // Its window ends 20 s after the mark, on the database's clock.
    marks.markElsewhere("posts", 20_000);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("stale");
    // A millisecond before the window ends.
    vi.advanceTimersByTime(20_000 - TAG_LOOKUP_TTL_MS - 1);
    expect(await useCacheRead("k")).toBe("stale");
    // Ended a second ago, but judged by a bound two seconds short: still
    // stale, late.
    vi.advanceTimersByTime(1_000);
    expect(await useCacheRead("k")).toBe("stale");
    // Past the error, within a lookup's lifetime of the end: gone.
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);
    expect(await useCacheRead("k")).toBe("miss");
  });

  it("learns the clock from the stale marks when the ledger has no row, and judges an entry begun after the mark fresh", async () => {
    const skew = 60_000;
    const marks = memoryStaleMarks(skew);
    publishTagExpiryLedger(memoryLedger(skew).ledger, marks.store);
    marks.markElsewhere("posts", 10_000);
    vi.advanceTimersByTime(3_000);
    // Begun three seconds after the mark, which on the database's clock is a
    // minute ahead of this process's.
    await HANDLERS["use cache"].fill("k", ["posts"]);
    expect(await useCacheRead("k")).toBe("fresh");
  });
});

describe("a lookup of the expiries and the stale marks", () => {
  it("reads one table after the other, so it never holds two connections at once", async () => {
    const ledger = memoryLedger();
    const marks = memoryStaleMarks();
    let inFlight = 0;
    let most = 0;
    const order: string[] = [];
    // Each read counts as holding a connection from its start until it
    // answers, a few turns later; two reads started together would overlap.
    const counted =
      <A extends unknown[], R>(
        name: string,
        read: (...args: A) => Promise<R>
      ) =>
      async (...args: A): Promise<R> => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        order.push(name);
        try {
          await Promise.resolve();
          await Promise.resolve();
          return await read(...args);
        } finally {
          inFlight -= 1;
        }
      };
    publishTagExpiryLedger(
      {
        ...ledger.ledger,
        expiriesOf: counted("expiries", ledger.ledger.expiriesOf),
      },
      { ...marks.store, marksOf: counted("marks", marks.store.marksOf) }
    );
    marks.markElsewhere("posts", 60_000);
    // Filled after the mark, so it reads as fresh once both tables answer.
    vi.advanceTimersByTime(1);
    await HANDLERS["use cache"].fill("k", ["posts"]);
    vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS);

    expect(await useCacheRead("k")).toBe("fresh");
    // Both tables asked at the fill and again at the read, never together.
    expect(order).toEqual(["expiries", "marks", "expiries", "marks"]);
    expect(most).toBe(1);
  });
});
