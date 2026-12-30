/**
 * The cache tag stale marks on every dialect:
 *
 * - a mark is read back by key with the database's time;
 * - the upsert joins a mark to a row exactly as `mergeStaleMark` does, on
 *   each dialect: an open window moves its stale point on and keeps the
 *   earlier, shorter end; an ended window folds into `gone_before`, which on
 *   MySQL holds only if its assignments are made in the right order; and
 *   twenty concurrent marks end in one row, its end set by a mark at its stale point;
 * - a prune removes only rows older than its age, in batches, keeping one
 *   marked again after the prune found it;
 * - both handlers end to end on a booted nextly: one instance marks a tag
 *   stale through its handlers, another serves its entries stale and then
 *   fresh once refreshed, and what that refresh's lookup costs with the
 *   marks read beside the expiries is recorded.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { cacheTagStaleMarksTables } from "../../../schemas/cache-tag-stale-marks";
import IncrementalHandler from "../incremental-cache-handler";
import { ledgerFor } from "../tag-expiry-ledger";
import {
  publishTagExpiryLedger,
  refreshTagExpiries,
  TAG_LOOKUP_TTL_MS,
} from "../tag-expiry-view";
import {
  createTagStaleMarks,
  mergeStaleMark,
  staleMarksFor,
  type StaleMark,
  type TagStaleMarks,
} from "../tag-stale-marks";
import useCacheHandler from "../use-cache-handler";

import { cachedFetch, MAX, useCacheFill } from "./stale-marks-fixtures";

/** Wait `ms` of real time, so the database's clock moves on. */
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describeEachDialect("the cache tag stale marks", dialect => {
  let current: TestNextly;
  let marks: TagStaleMarks;

  const table = () =>
    cacheTagStaleMarksTables(dialect).nextlyCacheTagStaleMarks;
  const db = () =>
    current.adapter.getDrizzle<{
      delete(table: unknown): PromiseLike<unknown>;
    }>();
  const markOf = async (tag: string): Promise<StaleMark | undefined> =>
    (await marks.marksOf([tag]))?.marks.get(tag);

  beforeAll(async () => {
    current = await createTestNextly({ dialect });
    marks = createTagStaleMarks(current.adapter);
  });
  afterAll(async () => {
    await current?.destroy();
  });
  beforeEach(async () => {
    await db().delete(table());
  });

  it("reads a mark back by key, with the database's time", async () => {
    expect((await marks.marksOf(["posts"]))?.marks.size).toBe(0);

    const written = await marks.record(
      ["posts", "posts:hello", "posts"],
      60_000
    );
    const found = await marks.marksOf(["posts", "posts:hello", "never"]);

    // The record answers the database's time it wrote, which is the stale
    // point the row holds: the time this process orders its own mark by.
    expect(written).not.toBe(false);
    const at = written === false ? undefined : written.at;
    expect(Number.isFinite(at)).toBe(true);
    expect(found?.marks.get("posts")?.staleAt).toBe(at);
    expect(found?.marks.get("posts:hello")?.staleAt).toBe(at);

    expect([...(found?.marks.keys() ?? [])].sort()).toEqual([
      "posts",
      "posts:hello",
    ]);
    const mark = found?.marks.get("posts");
    expect(Number.isFinite(found?.now)).toBe(true);
    expect(mark?.staleAt).toBeLessThanOrEqual(found?.now ?? -1);
    expect(mark?.staleExpiresAt).toBe((mark?.staleAt ?? 0) + 60_000);
    expect(mark?.goneBefore).toBe(0);
  });

  it("extends an open window to a later mark's longer one", async () => {
    await marks.record(["posts"], 1_000);
    const first = await markOf("posts");
    await pause(20);
    await marks.record(["posts"], 60_000);
    const second = await markOf("posts");

    expect(second?.staleAt).toBeGreaterThan(first?.staleAt ?? Infinity);
    expect(second).toEqual(mergeStaleMark(first, second?.staleAt ?? 0, 60_000));
    expect(second?.staleExpiresAt).toBe((second?.staleAt ?? 0) + 60_000);
  });

  it("never lengthens an open window by a retried mark, and lets one start its own once the window has ended", async () => {
    await marks.record(["posts"], 1_000);
    const newer = await markOf("posts");
    await pause(20);
    await marks.record(["posts"], 60_000, { retried: true });
    const kept = await markOf("posts");

    expect(kept?.staleAt).toBeGreaterThan(newer?.staleAt ?? Infinity);
    expect(kept?.staleExpiresAt).toBe(newer?.staleExpiresAt);
    expect(kept).toEqual(
      mergeStaleMark(newer, kept?.staleAt ?? 0, 60_000, { retried: true })
    );

    await pause(1_100);
    await marks.record(["posts"], 60_000, { retried: true });
    const own = await markOf("posts");
    expect(own?.staleExpiresAt).toBe((own?.staleAt ?? 0) + 60_000);
    expect(own?.goneBefore).toBe(kept?.staleAt);
  });

  it("shortens an open window to a later mark's shorter one", async () => {
    await marks.record(["posts"], 60_000);
    const first = await markOf("posts");
    await pause(20);
    await marks.record(["posts"], 1_000);
    const second = await markOf("posts");

    expect(second).toEqual(mergeStaleMark(first, second?.staleAt ?? 0, 1_000));
    expect(second?.staleExpiresAt).toBe((second?.staleAt ?? 0) + 1_000);
  });

  it("folds an ended window into what is gone, in the order MySQL applies assignments", async () => {
    await marks.record(["posts"], 50);
    const first = await markOf("posts");
    await pause(150);
    await marks.record(["posts"], 60_000);
    const second = await markOf("posts");

    expect(second).toEqual(mergeStaleMark(first, second?.staleAt ?? 0, 60_000));
    expect(second?.goneBefore).toBe(first?.staleAt);
    expect(second?.staleExpiresAt).toBe((second?.staleAt ?? 0) + 60_000);
  });

  it("ends twenty concurrent marks in one row, its end set by a mark at its stale point", async () => {
    const before = (await marks.marksOf(["clock"]))?.now;
    await marks.record(["clock"], 60_000);
    const start = (await marks.marksOf(["clock"]))?.now ?? 0;
    expect(before === undefined || before <= start).toBe(true);
    // Each a window of its own, so the end tells which mark set it.
    const windows = Array.from({ length: 20 }, (_, i) => 60_000 + i * 60_000);
    await Promise.all(
      windows.map(windowMs => marks.record(["posts"], windowMs))
    );
    const end = (await marks.marksOf(["clock"]))?.now ?? Infinity;
    const row = await markOf("posts");

    expect(row?.goneBefore).toBe(0);
    expect(row?.staleAt).toBeGreaterThanOrEqual(start);
    expect(row?.staleAt).toBeLessThanOrEqual(end);
    // Set by a mark stamped at the stale point the row ended with: a mark
    // stamped before it, committed after, leaves the end alone.
    expect(windows).toContain((row?.staleExpiresAt ?? 0) - (row?.staleAt ?? 0));
  });

  it("prunes only the rows older than its age, on the database's clock, in batches", async () => {
    const old = Array.from({ length: 1200 }, (_, i) => `old-${i}`);
    await marks.record(old, 60_000);
    await pause(1500);
    await marks.record(["new"], 60_000);

    // One batch of a thousand, then the rest.
    expect(await marks.prune(750, { maxBatches: 1 })).toBe(1000);
    expect(await marks.prune(750)).toBe(200);
    expect([
      ...((await marks.marksOf([...old.slice(0, 3), "new"]))?.marks.keys() ??
        []),
    ]).toEqual(["new"]);
  });

  it("keeps a row marked again after the prune found it", async () => {
    await marks.record(["old-a", "old-b"], 60_000);
    await pause(1500);
    // Each delete is preceded by "old-a" being marked again, as a mark landing
    // between the prune's select and its delete would be.
    const adapter = current.adapter;
    const racing = createTagStaleMarks({
      getCapabilities: () => adapter.getCapabilities(),
      tableExists: name => adapter.tableExists(name),
      getDrizzle: (() => {
        const real = adapter.getDrizzle<Record<string, unknown>>();
        return new Proxy(real, {
          get(target, key, receiver) {
            if (key !== "delete") return Reflect.get(target, key, receiver);
            return (into: unknown) => ({
              where: async (condition: unknown) => {
                await marks.record(["old-a"], 60_000);
                return (
                  target.delete as (t: unknown) => {
                    where(c: unknown): Promise<unknown>;
                  }
                )(into).where(condition);
              },
            });
          },
        });
      }) as never,
    });

    expect(await racing.prune(750)).toBe(1);
    expect([
      ...((await marks.marksOf(["old-a", "old-b"]))?.marks.keys() ?? []),
    ]).toEqual(["old-a"]);
  });
});

describeEachDialect(
  "a stale mark through both handlers, from one instance to another",
  dialect => {
    let current: TestNextly;

    const globalView = globalThis as { __nextly_tag_expiry_view?: unknown };

    /**
     * Runs `body` as another instance of the same site would: a view of the
     * shared tables of its own, with nothing this one knows, then puts this
     * instance's view back.
     */
    async function asOtherInstance(body: () => Promise<void>): Promise<void> {
      const mine = globalView.__nextly_tag_expiry_view;
      delete globalView.__nextly_tag_expiry_view;
      publishTagExpiryLedger(
        ledgerFor(current.adapter),
        staleMarksFor(current.adapter)
      );
      try {
        await body();
      } finally {
        globalView.__nextly_tag_expiry_view = mine;
      }
    }

    beforeAll(async () => {
      current = await createTestNextly({ dialect });
    });
    afterAll(async () => {
      await current?.destroy();
    });

    it("serves both handlers' entries stale, then fresh once refreshed, and records the refresh's cost", async () => {
      const tag = `swr-${dialect}`;
      const fetchTag = `swr-fetch-${dialect}`;
      // This instance fills an entry in each handler.
      await useCacheHandler.set(
        "swr:use-cache",
        Promise.resolve(useCacheFill("old", [tag]))
      );
      const pages = new IncrementalHandler();
      await pages.set("swr:fetch", cachedFetch(60), { tags: [fetchTag] });
      await pause(5);

      // Another instance marks both tags stale through its own handlers.
      await asOtherInstance(async () => {
        await useCacheHandler.updateTags([tag], MAX);
        await new IncrementalHandler().revalidateTag([fetchTag], {
          expire: 3600,
        });
      });
      const recorded = await staleMarksFor(current.adapter).marksOf([
        tag,
        fetchTag,
      ]);
      expect(recorded?.marks.size).toBe(2);

      // Once this instance asks again, it serves both stale.
      await pause(TAG_LOOKUP_TTL_MS + 100);
      const stale = await useCacheHandler.get("swr:use-cache", []);
      expect(stale?.revalidate).toBe(-1);
      await stale?.value.cancel();
      const staleFetch = await pages.get("swr:fetch", {
        kind: "FETCH",
        revalidate: 60,
      });
      expect(
        (Date.now() - (staleFetch?.lastModified ?? Date.now())) / 1000
      ).toBeGreaterThan(60);

      // The background refreshes Next.js runs for those reads store new fills.
      await useCacheHandler.set(
        "swr:use-cache",
        Promise.resolve(useCacheFill("new", [tag]))
      );
      await pages.set("swr:fetch", cachedFetch(60), { tags: [fetchTag] });
      const fresh = await useCacheHandler.get("swr:use-cache", []);
      expect(fresh?.revalidate).toBe(3600);
      expect(await new Response(fresh?.value).text()).toBe("new");
      const freshFetch = await pages.get("swr:fetch", {
        kind: "FETCH",
        revalidate: 60,
      });
      expect(
        (Date.now() - (freshFetch?.lastModified ?? 0)) / 1000
      ).toBeLessThan(60);

      // What a refresh of one tag costs: the expiries alone, then the
      // expiries and the stale marks read together, as each lookup now does.
      const timed = async (withMarks: boolean): Promise<number> => {
        const runs: number[] = [];
        for (let i = 0; i < 20; i += 1) {
          // A newly published ledger asks afresh about every tag.
          publishTagExpiryLedger(
            ledgerFor(current.adapter),
            withMarks ? staleMarksFor(current.adapter) : undefined
          );
          const began = performance.now();
          await refreshTagExpiries([tag]);
          runs.push(performance.now() - began);
        }
        runs.sort((a, b) => a - b);
        return runs[Math.floor(runs.length / 2)] ?? Infinity;
      };
      const expiriesOnly = await timed(false);
      const withMarks = await timed(true);
      console.log(
        `[stale marks] ${dialect}: median refresh of one tag ${expiriesOnly.toFixed(2)} ms with the expiries alone, ${withMarks.toFixed(2)} ms with the stale marks beside them`
      );
      expect(withMarks).toBeLessThan(1000);
      // This instance's view back as registration left it.
      publishTagExpiryLedger(
        ledgerFor(current.adapter),
        staleMarksFor(current.adapter)
      );
    }, 60_000);
  }
);
