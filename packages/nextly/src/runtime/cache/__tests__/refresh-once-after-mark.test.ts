/**
 * After a revalidate profile marks a tag stale, each entry under it is
 * refreshed in the background once per instance, however sparse the reads
 * after the mark: a stale read sets off one refresh, and the entry that
 * refresh stores reads as fresh.
 *
 * Each case drives a handler as Next.js does: a read that is answered stale
 * (or not at all) is followed by the background fill Next.js runs for it, and
 * the case counts those fills. Reads are spaced further apart than a fill
 * takes, so no read joins another's fill.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setNextlyLogger } from "../../../observability/logger";
import IncrementalHandler from "../incremental-cache-handler";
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

const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);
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

/**
 * The cached fetch's own revalidate time, in seconds: longer than every case,
 * so a read is answered stale only for the mark, never for its own age.
 */
const REVALIDATE_SECONDS = 3600;

/** Each handler, driven the same way: fill a key under tags, read it, mark tags. */
const HANDLERS = {
  incremental: {
    fill: (key: string) =>
      new IncrementalHandler().set(key, cachedFetch(REVALIDATE_SECONDS), {
        tags: ["posts"],
      }),
    read: (key: string) => fetchRead(key, REVALIDATE_SECONDS),
    mark: () => new IncrementalHandler().revalidateTag(["posts"], MAX),
  },
  "use cache": {
    fill: (key: string) =>
      useCacheHandler.set(
        key,
        Promise.resolve(useCacheFill("v", ["posts"], Date.now()))
      ),
    read: useCacheRead,
    mark: () => useCacheHandler.updateTags(["posts"], MAX),
  },
};

/** How long a background fill takes, from the read that set it off to its store. */
const FILL_MS = 300;

describe.each(Object.entries(HANDLERS))(
  "a revalidate-profile mark on the %s handler",
  (_name, handler) => {
    /**
     * Reads `key` `times` times, `apartMs` apart, running the background fill
     * Next.js runs after each read it is answered stale or not at all; answers
     * how many fills the reads set off.
     */
    async function sparseReads(
      key: string,
      times: number,
      apartMs: number
    ): Promise<{ fills: number; answers: string[] }> {
      let fills = 0;
      const answers: string[] = [];
      for (let i = 0; i < times; i += 1) {
        const answer = await handler.read(key);
        answers.push(answer);
        if (answer !== "fresh") {
          fills += 1;
          vi.advanceTimersByTime(FILL_MS);
          await handler.fill(key);
        }
        vi.advanceTimersByTime(apartMs);
      }
      return { fills, answers };
    }

    it.each([
      ["a few seconds", 5_000],
      ["past a lookup's lifetime", TAG_LOOKUP_TTL_MS + 1_000],
      ["past the fill window", 70_000],
    ])(
      "refreshes an entry once after this instance's mark, with reads %s apart",
      async (_spacing, apartMs) => {
        publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
        await handler.fill("k");
        vi.advanceTimersByTime(1_000);
        await handler.mark();
        vi.advanceTimersByTime(1_000);

        const { fills, answers } = await sparseReads("k", 5, apartMs);
        expect({ fills, answers }).toEqual({
          fills: 1,
          answers: ["stale", "fresh", "fresh", "fresh", "fresh"],
        });
      }
    );

    it("refreshes an entry once after another instance's mark, with sparse reads", async () => {
      const marks = memoryStaleMarks();
      publishTagExpiryLedger(memoryLedger().ledger, marks.store);
      await handler.fill("k");
      vi.advanceTimersByTime(1_000);
      marks.markElsewhere("posts", 600_000);
      vi.advanceTimersByTime(TAG_LOOKUP_TTL_MS + 1_000);

      const { fills, answers } = await sparseReads("k", 5, 10_000);
      expect({ fills, answers }).toEqual({
        fills: 1,
        answers: ["stale", "fresh", "fresh", "fresh", "fresh"],
      });
    });

    it("refreshes once a fill stored with no read of its key after the mark, as a path rendered from its fallback shell is", async () => {
      publishTagExpiryLedger(memoryLedger().ledger, memoryStaleMarks().store);
      await handler.mark();
      vi.advanceTimersByTime(5_000);
      // Stored without a read of its own key: Next.js rendered it behind the
      // route's fallback shell, whose key the read asked for.
      await handler.fill("k");
      vi.advanceTimersByTime(5_000);

      const { fills } = await sparseReads("k", 5, 10_000);
      // At most the one refresh a fill that may have begun before the mark
      // costs; never a second.
      expect(fills).toBeLessThanOrEqual(1);
    });
  }
);
