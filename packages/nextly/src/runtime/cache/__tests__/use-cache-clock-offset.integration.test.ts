/**
 * A `use cache` fill completes, and is read back, with the server's clock and
 * the database's up to five minutes apart either way, on PostgreSQL through
 * the real tag expiry ledger: the server's clock is moved before the services
 * register, so every time this process reads is off from the database's.
 *
 * Each case fills a key whose tag nothing expired, and a key whose tag this
 * process expired just before the fill began. Both must be stored, answered
 * by the handler, and not discarded by Next.js, which drops an entry begun at
 * or before what `getExpiration` answers. A handler that compared the
 * database's times with this process's without the offset would refuse the
 * second fill on one side, or let Next.js discard it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createTagExpiryLedger } from "../tag-expiry-ledger";
import useCacheHandler from "../use-cache-handler";

const FIVE_MINUTES = 5 * 60 * 1000;

/** Wait `ms` of real time, so both clocks move on. */
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const entry = (text: string, tags: string[]) => ({
  value: new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  }),
  tags,
  stale: 0,
  timestamp: Date.now(),
  expire: 3600,
  revalidate: 900,
});

const ON_POSTGRES = getConfiguredTestDialects().includes("postgresql");

describe.skipIf(!ON_POSTGRES).each([
  ["ahead of", FIVE_MINUTES],
  ["behind", -FIVE_MINUTES],
])(
  "a use cache fill with the server's clock five minutes %s the database's (postgresql)",
  (_side, offsetMs) => {
    let current: TestNextly | undefined;

    beforeEach(async () => {
      // Only the clock this process reads moves; timers and the database run
      // on as they are, and the clock keeps moving with real time.
      vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
      vi.setSystemTime(Date.now() + offsetMs);
      for (const key of [
        "__nextly_tag_expiry_view",
        "__nextly_cache_entries",
        "__nextly_cache_reads",
        "__nextly_cache_reads_overflowed_at",
      ]) {
        delete (globalThis as Record<string, unknown>)[key];
      }
      current = await createTestNextly({ dialect: "postgresql" });
    }, 180_000);

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      vi.useRealTimers();
    });

    /** Fills `key` under `tag`, then asks for it as a reader and as Next.js would. */
    async function fillAndRead(key: string, tag: string) {
      const filled = entry(`value of ${key}`, [tag]);
      await useCacheHandler.set(key, Promise.resolve(filled));
      const found = await useCacheHandler.get(key, []);
      const text =
        found === undefined
          ? undefined
          : await new Response(found.value).text();
      const expiration = await useCacheHandler.getExpiration([tag]);
      return { text, begun: filled.timestamp, expiration };
    }

    it("runs with the two clocks the offset apart", async () => {
      // The database's clock, as the ledger reads it, against this process's:
      // without this, a clock that never moved would pass every case below.
      if (current === undefined) throw new Error("the services did not start");
      const ledger = createTagExpiryLedger(current.adapter);
      const probe = `probe-${offsetMs}`;
      await ledger.record([probe]);
      const { now: databaseNow } = await ledger.expiriesOf([probe]);
      expect(databaseNow).toBeDefined();
      const apart = Date.now() - (databaseNow ?? Number.NaN);
      expect(Math.abs(apart - offsetMs)).toBeLessThan(60_000);
    }, 60_000);

    it("stores and answers a fill whose tag nothing expired", async () => {
      const { text, begun, expiration } = await fillAndRead(
        "fresh",
        `fresh-${offsetMs}`
      );
      expect(text).toBe("value of fresh");
      expect(expiration).toBeLessThan(begun);
    }, 60_000);

    it("stores and answers a fill begun after this process expired its tag", async () => {
      const tag = `expired-${offsetMs}`;
      await useCacheHandler.updateTags([tag]);
      // The fill begins after the expiry, on both clocks.
      await pause(1_500);
      const { text, begun, expiration } = await fillAndRead(
        "after-expiry",
        tag
      );
      expect(text).toBe("value of after-expiry");
      // The expiry was recorded and is known, and the fill is judged begun after it.
      expect(expiration).toBeGreaterThan(0);
      expect(expiration).toBeLessThan(begun);
    }, 60_000);
  }
);
