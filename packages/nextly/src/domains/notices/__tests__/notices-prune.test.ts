/**
 * The Inbox's own clean-up windows, decided by the condition retention reads
 * and deletes by: an item goes 90 days after it was last recorded, a Done item
 * a year after it was marked Done, and an open alert never.
 *
 * The condition is evaluated here over plain rows, so each age and state is
 * one short case; the integration suite runs the same cases against every
 * dialect. Pruning also reads only what a delete by id needs: the ids, not each
 * notice's snapshot, which a backlog would otherwise transfer and parse batch
 * by batch.
 */
import { describe, expect, it, vi } from "vitest";

import { resolveAuditRetentionConfig } from "../../audit/retention-config";
import { NOTICES_RETENTION_GATE_KEY } from "../../retention/gate";
import {
  buildRetentionPasses,
  retentionPoliciesFrom,
} from "../../retention/passes";
import type {
  VersionsWhere,
  VersionsWhereCondition,
} from "../../versions/db-api";
import { deleteExpiredNotices } from "../notices-service";
import {
  NOTICES_MAX_BATCHES_PER_RUN,
  NOTICES_PRUNE_INTERVAL_MS,
  pruneNoticesSafely,
} from "../prune";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-01T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

interface Row {
  id: string;
  intent: "activity" | "operational";
  createdAt: Date;
  updatedAt: Date | null;
  resolvedAt: Date | null;
  doneAt: Date | null;
}

/** What the database answers for one condition, over a plain row. */
function matches(
  row: Row,
  where: VersionsWhereCondition | VersionsWhere
): boolean {
  if ("and" in where || "or" in where) {
    const all = (where as VersionsWhere).and;
    const any = (where as VersionsWhere).or;
    if (all) return all.every(part => matches(row, part));
    return (any ?? []).some(part => matches(row, part));
  }
  const condition = where as VersionsWhereCondition;
  const value = (row as unknown as Record<string, unknown>)[condition.column];
  switch (condition.op) {
    case "IS NULL":
      return value === null;
    case "IS NOT NULL":
      return value !== null;
    case "=":
      return value === condition.value;
    case "<":
      return (
        value instanceof Date &&
        value.getTime() < (condition.value as Date).getTime()
      );
    case "IN":
      return (condition.value as unknown[]).includes(value);
    default:
      throw new Error(`untested operator ${String(condition.op)}`);
  }
}

/** A notices table held in memory, read and deleted by retention's own condition. */
function table(rows: Row[]) {
  let left = [...rows];
  const select = vi.fn(
    async (
      _table: string,
      options: {
        where: VersionsWhere;
        orderBy: { column: string; direction: "asc" | "desc" }[];
        limit: number;
      }
    ) => {
      const [order] = options.orderBy;
      return left
        .filter(row => matches(row, options.where))
        .sort(
          (a, b) =>
            (a[order!.column as "createdAt"].getTime() -
              b[order!.column as "createdAt"].getTime()) *
            (order!.direction === "asc" ? 1 : -1)
        )
        .slice(0, options.limit)
        .map(row => ({ id: row.id }));
    }
  );
  const remove = vi.fn(async (_table: string, where: VersionsWhere) => {
    const before = left.length;
    left = left.filter(row => !matches(row, where));
    return before - left.length;
  });
  return {
    db: { select, delete: remove },
    select,
    remove,
    ids: () => left.map(row => row.id).sort(),
  };
}

/** An item recorded `days` ago and not touched since. */
function item(id: string, days: number, over: Partial<Row> = {}): Row {
  return {
    id,
    intent: "activity",
    createdAt: daysAgo(days),
    updatedAt: daysAgo(days),
    resolvedAt: null,
    doneAt: null,
    ...over,
  };
}

/** Which of these rows one pass of retention at NOW leaves. */
async function kept(rows: Row[]): Promise<string[]> {
  const notices = table(rows);
  await deleteExpiredNotices(notices.db as never, NOW, 500);
  return notices.ids();
}

describe("the Inbox's clean-up windows", () => {
  it("keeps an item 89 days after it was recorded and deletes it at 91", async () => {
    expect(await kept([item("young", 89), item("old", 91)])).toEqual(["young"]);
  });

  it("counts a replaced item from its latest update, not its first record", async () => {
    expect(
      await kept([
        item("replaced", 400, { updatedAt: daysAgo(89) }),
        item("stale", 400, { updatedAt: daysAgo(91) }),
      ])
    ).toEqual(["replaced"]);
  });

  it("counts an item written before updates were recorded from its first record", async () => {
    expect(
      await kept([
        item("young", 89, { updatedAt: null }),
        item("old", 91, { updatedAt: null }),
      ])
    ).toEqual(["young"]);
  });

  it("keeps a Done item a year from when it was marked Done, whatever its age", async () => {
    expect(
      await kept([
        item("done-364", 500, { doneAt: daysAgo(364) }),
        item("done-366", 500, { doneAt: daysAgo(366) }),
      ])
    ).toEqual(["done-364"]);
  });

  it("never deletes an open alert, however old", async () => {
    expect(await kept([item("open", 1000, { intent: "operational" })])).toEqual(
      ["open"]
    );
  });

  it("counts a fixed alert from the later of its last report and its fix", async () => {
    expect(
      await kept([
        // Open 120 days, fixed today: still shown as fixed.
        item("fixed-today", 120, {
          intent: "operational",
          resolvedAt: daysAgo(0),
        }),
        item("fixed-89", 200, {
          intent: "operational",
          resolvedAt: daysAgo(89),
        }),
        item("fixed-91", 200, {
          intent: "operational",
          resolvedAt: daysAgo(91),
        }),
        // Reported again 89 days ago, fixed before that report: kept.
        item("reported-89", 200, {
          intent: "operational",
          updatedAt: daysAgo(89),
          resolvedAt: daysAgo(150),
        }),
      ])
    ).toEqual(["fixed-89", "fixed-today", "reported-89"]);
  });

  it("reads only the ids of the oldest expired notices, oldest first, then deletes those", async () => {
    const notices = table([
      item("newer", 95),
      item("oldest", 300),
      item("middle", 200),
      item("young", 10),
    ]);
    expect(await deleteExpiredNotices(notices.db as never, NOW, 2)).toBe(2);
    expect(notices.select).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        columns: ["id"],
        limit: 2,
        orderBy: [{ column: "createdAt", direction: "asc" }],
      })
    );
    expect(notices.ids()).toEqual(["newer", "young"]);
    // Those ids, and only while they are still expired as they are deleted.
    const [, where] = notices.remove.mock.calls[0]!;
    const [, read] = notices.select.mock.calls[0]!;
    expect(where.and).toEqual([
      { column: "id", op: "IN", value: ["oldest", "middle"] },
      ...read.where.and!,
    ]);
  });

  it("passes every cutoff as a value computed from the clock", async () => {
    // Each threshold is a parameter, never date arithmetic in SQL, so every
    // dialect compares the same instants.
    const notices = table([]);
    await deleteExpiredNotices(notices.db as never, NOW, 500);
    const [, read] = notices.select.mock.calls[0]!;
    const instants = JSON.stringify(read.where);
    expect(instants).toContain(daysAgo(90).toISOString());
    expect(instants).toContain(daysAgo(365).toISOString());
  });
});

describe("the retention pass over notices", () => {
  it("deletes in bounded batches, and stops after a batch that was not full", async () => {
    const select = vi.fn(async (_table: string, options: { limit: number }) =>
      Array.from({ length: options.limit }, (_, i) => ({ id: `n${i}` }))
    );
    const remove = vi
      .fn()
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(3);
    expect(
      await pruneNoticesSafely(
        { db: { select, delete: remove } as never, now: () => NOW },
        10
      )
    ).toEqual({ removed: 1003, started: true });
    expect(remove).toHaveBeenCalledTimes(3);
    expect(
      select.mock.calls.every(([, options]) => options.limit === 500)
    ).toBe(true);
  });

  it("runs no more than its batches, however large the backlog", async () => {
    const select = vi.fn(async () =>
      Array.from({ length: 500 }, (_, i) => ({ id: `n${i}` }))
    );
    const remove = vi.fn(async () => 500);
    expect(
      await pruneNoticesSafely(
        { db: { select, delete: remove } as never, now: () => NOW },
        2
      )
    ).toEqual({ removed: 1000, started: true });
  });

  it("never throws into the write that offered it", async () => {
    const warn = vi.fn();
    expect(
      await pruneNoticesSafely(
        {
          db: {
            select: async () => {
              throw new Error("database gone");
            },
            delete: async () => 0,
          } as never,
          logger: { warn } as never,
        },
        5
      )
    ).toEqual({ removed: 0, started: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("the activity log's retention setting and the Inbox", () => {
  /** The notices pass a site with this audit setting gets, run once. */
  async function noticesPass(
    auditRetention: Parameters<typeof resolveAuditRetentionConfig>[0]
  ) {
    const notices = table([item("old", 91), item("young", 30)]);
    const passes = buildRetentionPasses({
      adapter: notices.db as never,
      gate: {} as never,
      now: () => NOW,
      ...retentionPoliciesFrom({
        auditRetention: resolveAuditRetentionConfig(auditRetention),
      }),
    });
    const pass = passes.find(p => p.key === NOTICES_RETENTION_GATE_KEY);
    await pass?.run(undefined);
    return { pass, left: notices.ids(), select: notices.select };
  }

  it("keeps the Inbox's windows when the activity log keeps everything", async () => {
    const { pass, left } = await noticesPass(false);
    expect(pass?.intervalMs()).toBe(NOTICES_PRUNE_INTERVAL_MS);
    expect(left).toEqual(["young"]);
  });

  it("keeps the Inbox's windows when the activity log keeps a day", async () => {
    const { pass, left } = await noticesPass({
      activityMaxAgeMs: DAY,
      intervalMs: 60_000,
      maxBatchesPerRun: 1,
    });
    expect(pass?.intervalMs()).toBe(NOTICES_PRUNE_INTERVAL_MS);
    // A day's window would have taken the 30-day item too.
    expect(left).toEqual(["young"]);
  });

  it("gives the notices pass its own batch budget", async () => {
    const select = vi.fn(async () =>
      Array.from({ length: 500 }, (_, i) => ({ id: `n${i}` }))
    );
    const remove = vi.fn(async () => 500);
    const [pass] = buildRetentionPasses({
      adapter: { select, delete: remove } as never,
      gate: {} as never,
      notices: true,
    });
    expect(pass?.key).toBe(NOTICES_RETENTION_GATE_KEY);
    await pass!.run(undefined);
    expect(remove).toHaveBeenCalledTimes(NOTICES_MAX_BATCHES_PER_RUN);
  });

  it("builds no notices pass where no configuration reached the call", () => {
    expect(
      buildRetentionPasses({
        adapter: {} as never,
        gate: {} as never,
        ...retentionPoliciesFrom(undefined),
      })
    ).toEqual([]);
  });
});
