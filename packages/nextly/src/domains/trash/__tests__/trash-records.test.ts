/**
 * Removing many named trash records takes them a bounded number at a time:
 * no statement names more ids than a driver binds, and every one named is
 * removed. A unit test over a database that keeps its rows in memory and
 * records the longest id list it was asked for.
 *
 * @module domains/trash/__tests__/trash-records.test
 */
import { describe, expect, it } from "vitest";

import { removeFromTrash } from "../trash-records";

type Condition = { column: string; op: string; value?: unknown };
type Where = { and: Condition[] };

/** A database holding trash rows in memory, noting each IN list it reads. */
function memoryDb(count: number) {
  const now = new Date("2026-11-01T00:00:00.000Z");
  const rows = Array.from({ length: count }, (_, i) => ({
    id: `t${String(i).padStart(4, "0")}`,
    kind: "entry",
    scopeSlug: "posts",
    itemId: `e${i}`,
    label: null,
    trashedByKind: "system",
    trashedById: null,
    trashedByName: null,
    trashedAt: now,
    purgeAt: now,
  }));
  let longest = 0;
  const matches = (row: Record<string, unknown>, where?: Where) =>
    (where?.and ?? []).every(condition => {
      if (condition.op === "IN") {
        const list = condition.value as unknown[];
        longest = Math.max(longest, list.length);
        return list.includes(row[condition.column]);
      }
      if (condition.op === "=")
        return row[condition.column] === condition.value;
      throw new Error(`the fake does not answer ${condition.op}`);
    });
  return {
    rows,
    longest: () => longest,
    select: async (
      _table: string,
      options: { where?: Where; limit?: number }
    ) =>
      rows.filter(row => matches(row, options.where)).slice(0, options.limit),
    transaction: async <T>(
      work: (tx: {
        delete: (t: string, w: Where) => Promise<number>;
      }) => Promise<T>
    ) =>
      work({
        delete: async (_table: string, where: Where) => {
          const before = rows.length;
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (matches(rows[i], where)) rows.splice(i, 1);
          }
          return before - rows.length;
        },
      }),
  };
}

describe("removing named trash records", () => {
  it("removes every one named, naming at most 200 ids in a statement", async () => {
    const db = memoryDb(450);
    const ids = db.rows.map(row => row.id);

    const removed = await removeFromTrash(db as never, { ids });

    expect(removed).toHaveLength(450);
    expect(db.rows).toEqual([]);
    expect(db.longest()).toBeLessThanOrEqual(200);
  });
});
