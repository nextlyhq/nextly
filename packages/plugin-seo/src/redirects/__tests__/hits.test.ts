/**
 * The Proxy's hit counter: a request never waits on it, and the hits noted
 * on a redirect while its last count is being written are written together,
 * once, with the latest time among them; a write that fails is let go and
 * the next hits still count; one that only waited is kept for the next hit,
 * unless its hits may have been stored.
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { redirectHits } from "../hits";

const ctx = {
  logger: { warn: vi.fn() },
} as unknown as PluginContext;

/** A writer whose writes finish only when released, recording each. */
function slowWriter() {
  const written: { id: string; hits: number; last: string }[] = [];
  let release: () => void = () => undefined;
  const write = vi.fn(
    (_ctx: PluginContext, id: string, noted: { hits: number; last: string }) =>
      new Promise<void>(resolve => {
        written.push({ id, ...noted });
        release = resolve;
      })
  );
  return { written, write, release: () => release() };
}

/** An error as a driver or an adapter throws it. */
function databaseError(code: string): Error {
  return Object.assign(new Error("the database's own words"), { code });
}

/** A site whose first count fails with `busy`, before or after its last statement; `added` are the hits each write stored or tried to. */
function siteBusyOnce(when: "before" | "after", busy: Error) {
  const added: unknown[] = [];
  let failed = false;
  const failOnce = (at: string) => {
    if (failed || at !== when) return;
    failed = true;
    throw busy;
  };
  const site = {
    logger: { warn: vi.fn() },
    self: { collections: {} },
    db: {
      withTransactionBounds: (_bounds: unknown, work: () => Promise<void>) =>
        work(),
    },
    services: {
      collections: {
        withTransaction: async (work: (tx: unknown) => Promise<void>) => {
          failOnce("before");
          await work({});
          failOnce("after");
        },
        updateEntryInTransaction: (
          _tx: unknown,
          _slug: string,
          _id: string,
          data: { hits: number }
        ) => {
          added.push(data.hits);
          return Promise.resolve();
        },
      },
      ownCollections: {
        listEntriesInTransaction: () =>
          Promise.resolve({ data: [{ id: "a", hits: 0 }] }),
      },
    },
  };
  return { ctx: site as unknown as PluginContext, added };
}

describe("redirectHits", () => {
  it("never waits, and writes the hits noted during a write together, once", async () => {
    const writer = slowWriter();
    const hits = redirectHits(writer.write);
    hits.note(ctx, "a", new Date("2026-11-12T10:00:00.000Z"));
    // The first write is under way; these are noted while it runs.
    hits.note(ctx, "a", new Date("2026-11-12T10:00:02.000Z"));
    hits.note(ctx, "a", new Date("2026-11-12T10:00:01.000Z"));
    hits.note(ctx, "b", new Date("2026-11-12T10:00:03.000Z"));
    expect(writer.written).toEqual([
      { id: "a", hits: 1, last: "2026-11-12T10:00:00.000Z" },
    ]);
    writer.release();
    await vi.waitFor(() => expect(writer.written).toHaveLength(2));
    writer.release();
    await vi.waitFor(() => expect(writer.written).toHaveLength(3));
    writer.release();
    await hits.written();
    expect(writer.written).toEqual([
      { id: "a", hits: 1, last: "2026-11-12T10:00:00.000Z" },
      { id: "a", hits: 2, last: "2026-11-12T10:00:02.000Z" },
      { id: "b", hits: 1, last: "2026-11-12T10:00:03.000Z" },
    ]);
  });

  it("lets a failed write go, logging it, and counts the next hits", async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error("database gone"))
      .mockResolvedValue(undefined);
    const hits = redirectHits(write);
    hits.note(ctx, "a");
    await hits.written();
    expect(ctx.logger.warn).toHaveBeenCalledTimes(1);
    hits.note(ctx, "a");
    await hits.written();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[2]).toMatchObject({ hits: 1 });
  });

  it.each([
    ["for the row, as core answers it", NextlyError.databaseBusy()],
    ["for the row, as PostgreSQL says it", databaseError("55P03")],
    [
      "for a connection, as the adapter says it",
      databaseError("NEXTLY_POOL_WAIT_TIMEOUT"),
    ],
  ])(
    "keeps the hits of a write that only waited %s, and writes them with the next hit, not before",
    async (_name, busy) => {
      const write = vi
        .fn()
        .mockRejectedValueOnce(busy)
        .mockResolvedValue(undefined);
      const hits = redirectHits(write);
      hits.note(ctx, "a", new Date("2026-11-12T10:00:05.000Z"));
      await hits.written();
      // Not tried again by itself: that would ask a busy database without end.
      expect(write).toHaveBeenCalledTimes(1);

      hits.note(ctx, "b", new Date("2026-11-12T10:00:06.000Z"));
      await hits.written();
      expect(
        write.mock.calls.slice(1).map(([, id, noted]) => [id, noted])
      ).toEqual(
        expect.arrayContaining([
          ["a", { hits: 1, last: "2026-11-12T10:00:05.000Z" }],
          ["b", { hits: 1, last: "2026-11-12T10:00:06.000Z" }],
        ])
      );
      expect(write).toHaveBeenCalledTimes(3);
    }
  );

  it("says once that hits can't be counted, and again only after one was", async () => {
    const warn = vi.fn();
    const quiet = { logger: { warn } } as unknown as PluginContext;
    const write = vi.fn().mockRejectedValue(new Error("database gone"));
    const hits = redirectHits(write);
    for (let i = 0; i < 3; i += 1) {
      hits.note(quiet, "a");
      await hits.written();
    }
    expect(warn).toHaveBeenCalledTimes(1);

    write.mockResolvedValueOnce(undefined);
    hits.note(quiet, "a");
    await hits.written();
    hits.note(quiet, "a");
    await hits.written();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("counts no hit twice when the wait came after the count's last statement", async () => {
    const busy = databaseError("NEXTLY_POOL_WAIT_TIMEOUT");
    const hitTwice = async (site: ReturnType<typeof siteBusyOnce>) => {
      const hits = redirectHits();
      for (let i = 0; i < 2; i += 1) {
        hits.note(site.ctx, "a");
        await hits.written();
      }
      return site.added;
    };

    // Stored perhaps, so the first hit is not in the second write.
    expect(await hitTwice(siteBusyOnce("after", busy))).toEqual([1, 1]);
    // The control: the same failure before anything was sent keeps it.
    expect(await hitTwice(siteBusyOnce("before", busy))).toEqual([2]);
  });
});
