/**
 * Whether a recording created its notice is told by the row that stands, and
 * never by an id the call generated but did not store.
 */
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
} from "../notice-kinds";
import { NoticesService, type NoticesWriter } from "../notices-service";

afterEach(() => clearNoticeKindsForTests());

const kind = defineNoticeKind({
  key: "test.plain",
  intent: "activity",
  label: "Plain",
  subjectType: "thing",
  data: z.object({ n: z.number(), word: z.string().optional() }),
  render: data => ({ title: `Thing ${data.n}` }),
  // Filed by its word, where it has one.
  group: data => data.word ?? null,
});

function service(upsert: () => Promise<unknown>): NoticesService {
  registerNoticeKind(kind);
  return new NoticesService({
    db: {
      dialect: "sqlite",
      tableExists: async () => true,
      upsert,
      select: async () => [],
      count: async () => 0,
      delete: async () => 0,
      updateCount: async () => 0,
    } as never,
  });
}

const notice = {
  kind,
  userId: "u1",
  subjectId: "t1",
  occurrence: "1",
  data: { n: 1 },
};

/** How a group key is stored: its SHA-256 digest, compared exactly everywhere. */
function digestOf(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

describe("recording a notice", () => {
  it("does not report a notice created when the kept row vanished before its read-back", async () => {
    const result = await service(async () => null).record(notice);
    expect(result).toEqual({ created: false, id: null });
  });

  it("reports the row that stands, and created only when it is the new one", async () => {
    const kept = await service(async () => ({ id: "earlier" })).record(notice);
    expect(kept).toEqual({ created: false, id: "earlier" });
    const made = await service(async (...args: unknown[]) => ({
      id: (args[1] as { id: string }).id,
    })).record(notice);
    expect(made.created).toBe(true);
  });
});

describe("recording a notice inside the caller's transaction", () => {
  // The transaction holds a connection; a probe through the pool would wait
  // for a second one, which a one-connection pool never frees.
  function inTransaction() {
    registerNoticeKind(kind);
    const tableExists = vi.fn(async () => true);
    const svc = new NoticesService({
      db: {
        dialect: "postgresql",
        tableExists,
        upsert: async () => {
          throw new Error("the pool is not the transaction");
        },
        select: async () => [],
        count: async () => 0,
        delete: async () => 0,
        updateCount: async () => 0,
      } as never,
    });
    const upsert = vi.fn(
      async (_table: string, row: Record<string, unknown>) => ({ id: row.id })
    );
    const tx: NoticesWriter = {
      upsert: upsert as unknown as NoticesWriter["upsert"],
      select: async () => [],
      updateCount: async () => 0,
      // These kinds are not summed up, so nothing is queued on it.
      insert: vi.fn(async () => []) as unknown as NoticesWriter["insert"],
    };
    return { svc, tableExists, tx, upsert };
  }

  it("never asks the pool whether the table exists", async () => {
    const { svc, tableExists, tx, upsert } = inTransaction();
    await svc.ready();
    tableExists.mockClear();
    const result = await svc.record(notice, tx);
    expect(tableExists).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(result.created).toBe(true);
  });

  it("writes nothing when the table was not found ready beforehand", async () => {
    const { svc, tableExists, tx, upsert } = inTransaction();
    const result = await svc.record(notice, tx);
    expect(tableExists).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(result).toEqual({ created: false, id: null });
  });
});

/** When the standing row was last written. */
const WRITTEN = new Date("2026-01-01T00:00:00.000Z");

describe("a repeat of a notice already recorded", () => {
  /** A database whose row for this identity stands with `stored` as its snapshot. */
  function standing(stored: unknown) {
    registerNoticeKind(kind);
    const updateCount = vi.fn(async () => 1);
    const upsert = vi.fn(async () => ({ id: "earlier" }));
    const svc = new NoticesService({
      db: {
        dialect: "sqlite",
        tableExists: async () => true,
        upsert,
        select: async () => [{ data: stored, updatedAt: WRITTEN }],
        count: async () => 0,
        delete: async () => 0,
        updateCount,
      } as never,
    });
    return { svc, updateCount, upsert };
  }

  it("changes nothing when its snapshot is the same, whatever order the database keeps its keys in", async () => {
    const { svc, updateCount } = standing({ word: "a", n: 1 });
    const result = await svc.record({ ...notice, data: { n: 1, word: "a" } });
    expect(result).toEqual({ created: false, id: "earlier" });
    expect(updateCount).not.toHaveBeenCalled();
  });

  it("changes nothing when the database hands the same snapshot back as text", async () => {
    const { svc, updateCount } = standing(JSON.stringify({ n: 1 }));
    await svc.record(notice);
    expect(updateCount).not.toHaveBeenCalled();
  });

  it("replaces it when its snapshot changed: new text, moved up, unread again, not Done", async () => {
    const { svc, updateCount } = standing({ n: 1 });
    const result = await svc.record({ ...notice, data: { n: 2, word: "b" } });
    expect(result).toEqual({ created: false, id: "earlier", replaced: true });
    expect(updateCount).toHaveBeenCalledTimes(1);
    const [, written, where] = updateCount.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
      unknown,
    ];
    expect(written).toMatchObject({
      data: { n: 2, word: "b" },
      groupKey: digestOf("b"),
      readAt: null,
      doneAt: null,
      resolvedAt: null,
    });
    expect(written.updatedAt).toBeInstanceOf(Date);
    // Only the row that stands for this identity, and only while it is still
    // the report this repeat compared itself with: written at that time, and
    // fixed or not as it was (here, not), so a close landing first misses.
    expect(where).toEqual({
      and: [
        { column: "id", op: "=", value: "earlier" },
        { column: "updatedAt", op: "=", value: WRITTEN },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    });
  });

  it("leaves it as it stands, read state included, when its writer keeps the first report", async () => {
    const { svc, updateCount } = standing({ n: 1 });
    const result = await svc.record({
      ...notice,
      data: { n: 2, word: "b" },
      onRepeat: "keep",
    });
    expect(result).toEqual({ created: false, id: "earlier" });
    expect(updateCount).not.toHaveBeenCalled();
  });

  it("leaves it standing when its writer's keepStanding says so, judged on the stored snapshot read through the kind", async () => {
    const { svc, updateCount } = standing(JSON.stringify({ n: 3 }));
    const seen: unknown[] = [];
    const result = await svc.record({
      ...notice,
      data: { n: 2 },
      keepStanding: stored => {
        seen.push(stored);
        return stored.n > 2;
      },
    });
    expect(result).toEqual({ created: false, id: "earlier" });
    expect(updateCount).not.toHaveBeenCalled();
    // Decoded from the text the database handed back.
    expect(seen).toEqual([{ n: 3 }]);
  });

  it("replaces as usual when keepStanding throws or the stored snapshot no longer reads", async () => {
    const thrown = standing({ n: 1 });
    expect(
      await thrown.svc.record({
        ...notice,
        data: { n: 2 },
        keepStanding: () => {
          throw new Error("a writer's predicate broke");
        },
      })
    ).toEqual({ created: false, id: "earlier", replaced: true });
    expect(thrown.updateCount).toHaveBeenCalledTimes(1);

    const unreadable = standing({ n: "not a number" });
    const asked = vi.fn(() => true);
    expect(
      await unreadable.svc.record({
        ...notice,
        data: { n: 2 },
        keepStanding: asked,
      })
    ).toEqual({ created: false, id: "earlier", replaced: true });
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks keepStanding again of the row a newer write left, when that write landed between its read and its update", async () => {
    registerNoticeKind(kind);
    // The first read of the standing row finds n 1; the update then misses,
    // because another write made the row n 3 meanwhile; the read after it
    // finds n 3. Only the replace's own read of the row (by its columns)
    // takes these rows: the table probe, and any other read, finds nothing.
    const reads = [
      [{ data: { n: 1 }, updatedAt: WRITTEN }],
      [{ data: { n: 3 }, updatedAt: new Date(WRITTEN.getTime() + 1) }],
    ];
    const select = vi.fn(
      async (_table: string, query: { columns?: string[] }) =>
        JSON.stringify(query.columns) ===
        JSON.stringify(["data", "updatedAt", "resolvedAt"])
          ? (reads.shift() ?? [])
          : []
    );
    const updateCount = vi.fn(async () => 0);
    const svc = new NoticesService({
      db: {
        dialect: "sqlite",
        tableExists: async () => true,
        upsert: async () => ({ id: "earlier" }),
        select,
        count: async () => 0,
        delete: async () => 0,
        updateCount,
      } as never,
    });
    const result = await svc.record({
      ...notice,
      data: { n: 2 },
      keepStanding: stored => stored.n > 2,
    });
    expect(result).toEqual({ created: false, id: "earlier" });
    // One update, which missed; the newer row was then kept, not overwritten.
    expect(updateCount).toHaveBeenCalledTimes(1);
    expect(reads).toEqual([]);
  });
});

describe("a changed repeat of a summed-up notice", () => {
  const hourly = defineNoticeKind({
    key: "test.hourly",
    intent: "activity",
    label: "Hourly",
    subjectType: "thing",
    data: z.object({ n: z.number() }),
    render: data => ({ title: `Thing ${data.n}` }),
    channels: { inApp: true, email: true, emailTiming: "hourly" },
  });

  afterEach(() => vi.useRealTimers());

  // Proves a repeat reported anew queues the summary of the window its
  // WRITTEN time is in, not the window of the moment it was reported. A row
  // last written at an hour's last millisecond, repeated at that same
  // instant, is written 1 ms later, in the next hour: queued on the
  // reporting moment it would sit in the 11:00 window's notices with no job
  // for that window, and in the 10:00 window's job, which no longer reads it.
  it("queues the summary of the hour its written time is in, when that is past the hour it was reported in", async () => {
    const lastMs = new Date("2030-03-04T10:59:59.999Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(lastMs);
    registerNoticeKind(hourly);
    const updateCount = vi.fn(async () => 1);
    const insert = vi.fn(async () => []);
    const db = {
      dialect: "sqlite",
      tableExists: async () => true,
      upsert: async () => ({ id: "earlier" }),
      // The standing row, read by id; any other read (no earlier notice in
      // the hour, the table's columns) finds nothing.
      select: async (
        _table: string,
        options?: { where?: { and?: Array<{ column: string; op: string }> } }
      ) => {
        const first = options?.where?.and?.[0];
        return first?.column === "id" && first.op === "="
          ? [{ data: { n: 1 }, updatedAt: lastMs, resolvedAt: null }]
          : [];
      },
      count: async () => 0,
      delete: async () => 0,
      updateCount,
      insert,
      transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> =>
        work(db),
    };
    const svc = new NoticesService({ db: db as never });

    const result = await svc.record({
      ...notice,
      kind: hourly,
      data: { n: 2 },
    });
    expect(result).toEqual({ created: false, id: "earlier", replaced: true });

    // Written 1 ms past the stored time, which is not before now.
    const [, written] = updateCount.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(written.updatedAt).toEqual(new Date("2030-03-04T11:00:00.000Z"));

    // One job, for the 11:00 hour.
    expect(insert).toHaveBeenCalledTimes(1);
    const [table, row] = insert.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(table).toBe("nextly_jobs");
    expect(row.input).toEqual({
      userId: "u1",
      kind: "test.hourly",
      windowStart: "2030-03-04T11:00:00.000Z",
      windowEnd: "2030-03-04T12:00:00.000Z",
      zone: null,
      utcFallback: false,
    });
    expect(row.run_at).toEqual(new Date("2030-03-04T12:01:00.000Z"));
  });
});

describe("who a notice is written for", () => {
  it("is never the person whose own act it reports", async () => {
    const upsert = vi.fn(async () => ({ id: "x" }));
    const result = await service(upsert).record({ ...notice, actor: "u1" });
    expect(result).toEqual({ created: false, id: null });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("is written for anyone else, with the kind's tab and group on the row", async () => {
    const upsert = vi.fn(
      async (_table: string, row: Record<string, unknown>) => ({
        id: row.id,
      })
    );
    const result = await service(upsert as never).record({
      ...notice,
      data: { n: 1, word: "w" },
      actor: "someone-else",
    });
    expect(result.created).toBe(true);
    expect(upsert.mock.calls[0]?.[1]).toMatchObject({
      intent: "activity",
      critical: false,
      groupKey: digestOf("w"),
      readAt: null,
      resolvedAt: null,
      doneAt: null,
    });
  });
});

describe("a notices table from before the Inbox's columns", () => {
  // Before `nextly migrate` the table stands but lacks the columns a write
  // names; a notice written in the caller's transaction would fail it.
  function unmigrated() {
    registerNoticeKind(kind);
    const upsert = vi.fn(async () => ({ id: "x" }));
    const svc = new NoticesService({
      db: {
        dialect: "postgresql",
        tableExists: async () => true,
        upsert,
        select: async (_table: string, options?: { columns?: string[] }) => {
          if (options?.columns?.includes("intent")) {
            throw new Error('column "intent" does not exist');
          }
          return [];
        },
        count: async () => 0,
        delete: async () => 0,
        updateCount: async () => 0,
      } as never,
    });
    const txUpsert = vi.fn(async () => ({ id: "y" }));
    const tx: NoticesWriter = {
      upsert: txUpsert as unknown as NoticesWriter["upsert"],
      select: async () => [],
      updateCount: async () => 0,
      // These kinds are not summed up, so nothing is queued on it.
      insert: vi.fn(async () => []) as unknown as NoticesWriter["insert"],
    };
    return { svc, upsert, tx, txUpsert };
  }

  it("is not ready, so a transaction that reports a change writes no notice", async () => {
    const { svc, tx, txUpsert } = unmigrated();
    expect(await svc.ready()).toBe(false);
    expect(await svc.record(notice, tx)).toEqual({ created: false, id: null });
    expect(txUpsert).not.toHaveBeenCalled();
  });

  it("records nothing through the pool either", async () => {
    const { svc, upsert } = unmigrated();
    expect(await svc.record(notice)).toEqual({ created: false, id: null });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("a repeat of a snapshot that is itself a string", () => {
  const word = defineNoticeKind({
    key: "test.word",
    intent: "activity",
    label: "Word",
    subjectType: "thing",
    data: z.string(),
    render: data => ({ title: data }),
  });

  it("changes nothing when the same string comes back decoded, even one that reads as a number", async () => {
    registerNoticeKind(word);
    const updateCount = vi.fn(async () => 1);
    const svc = new NoticesService({
      db: {
        dialect: "sqlite",
        tableExists: async () => true,
        upsert: async () => ({ id: "earlier" }),
        select: async () => [{ data: "42" }],
        count: async () => 0,
        delete: async () => 0,
        updateCount,
      } as never,
    });
    await svc.record({ ...notice, kind: word, data: "42" });
    expect(updateCount).not.toHaveBeenCalled();
  });
});
