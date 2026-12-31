/**
 * The stale marks' two rules, on their own: how a new mark joins a tag's row
 * (the rule the SQL upsert applies on every dialect, held to it by the
 * integration tests), and what a row makes of an entry.
 */
import { drizzle } from "drizzle-orm/mysql-proxy";
import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../database/dialect-tables";
import {
  createTagStaleMarks,
  joinOwnMark,
  mergeStaleMark,
  STALE_WINDOW_CAP_MS,
  staleVerdict,
  staleWindowMs,
  type StaleMark,
} from "../tag-stale-marks";

const mark = (
  staleAt: number,
  staleExpiresAt: number,
  goneBefore = 0
): StaleMark => ({ staleAt, staleExpiresAt, goneBefore });

describe("a new stale mark joining a tag's row", () => {
  it("starts a row with its own window and nothing gone", () => {
    expect(mergeStaleMark(undefined, 100, 50)).toEqual(mark(100, 150));
  });

  it("folds a window that has ended into what is gone, and starts afresh", () => {
    expect(mergeStaleMark(mark(100, 200), 300, 50)).toEqual(
      mark(300, 350, 100)
    );
    // An earlier fold is kept when it is later.
    expect(mergeStaleMark(mark(100, 200, 150), 300, 50)).toEqual(
      mark(300, 350, 150)
    );
  });

  it("counts a window ending at the new mark's instant as ended", () => {
    expect(mergeStaleMark(mark(100, 300), 300, 50)).toEqual(
      mark(300, 350, 100)
    );
  });

  it("moves the stale point on within an open window, and extends it to the later mark's end", () => {
    expect(mergeStaleMark(mark(100, 1000), 200, 5000)).toEqual(mark(200, 5200));
  });

  it("shortens an open window to a later mark's shorter one", () => {
    expect(mergeStaleMark(mark(100, 1000), 200, 100)).toEqual(mark(200, 300));
  });

  it("never lengthens an open window by a retried mark, but shortens it or starts afresh once it has ended", () => {
    const retried = { retried: true };
    expect(mergeStaleMark(mark(100, 1000), 200, 5000, retried)).toEqual(
      mark(200, 1000)
    );
    expect(mergeStaleMark(mark(100, 1000), 200, 100, retried)).toEqual(
      mark(200, 300)
    );
    expect(mergeStaleMark(mark(100, 200), 300, 50, retried)).toEqual(
      mark(300, 350, 100)
    );
  });

  it("never moves the stale point back, nor the end, for a mark stamped by a clock that stepped back", () => {
    expect(mergeStaleMark(mark(500, 1000), 400, 100)).toEqual(mark(500, 1000));
    expect(mergeStaleMark(mark(500, 1000), 400, 5000)).toEqual(mark(500, 1000));
  });
});

describe("a process's own mark joining the shared one it was made beside", () => {
  // The database's clock is at least this far ahead of the process's.
  const offset = 50;
  const shared = mark(1000, 2000);

  it("joins at the database's time it was written at, though the offset would place it before the shared mark", () => {
    // By the offset it was made at 950, where its longer end would be dropped.
    expect(joinOwnMark(shared, mark(900, 6900), offset, 1001)).toEqual(
      mark(1001, 7001)
    );
  });

  it("leaves the later shared mark's end as it is when it was written before it", () => {
    // Known to be the earlier, so its shorter window decides nothing.
    expect(joinOwnMark(shared, mark(900, 1000), offset, 990)).toEqual(shared);
  });

  it("sets the end when not known to have landed but surely the later", () => {
    expect(joinOwnMark(shared, mark(1100, 7100), offset, undefined)).toEqual(
      mark(1150, 7150)
    );
  });

  it("keeps the earlier end when not known to have landed and maybe the earlier", () => {
    expect(joinOwnMark(shared, mark(900, 1000), offset, undefined)).toEqual(
      mark(1000, 1050)
    );
    expect(joinOwnMark(shared, mark(900, 6900), offset, undefined)).toEqual(
      shared
    );
  });

  it("carries what its own ended windows made gone, on the database's clock", () => {
    const own = mark(1100, 7100, 500);
    expect(joinOwnMark(shared, own, offset, undefined).goneBefore).toBe(550);
    expect(joinOwnMark(shared, own, offset, 1160).goneBefore).toBe(550);
    // The shared row's own is kept where it is the later.
    expect(
      joinOwnMark(mark(1000, 2000, 700), own, offset, undefined).goneBefore
    ).toBe(700);
  });
});

describe("what a stale mark makes of an entry", () => {
  const row = mark(1000, 2000, 500);

  it("is gone when an ended window covers it", () => {
    expect(staleVerdict(row, 400, 1500, true)).toBe("gone");
  });

  it("is stale when the mark came after it and the window is open", () => {
    expect(staleVerdict(row, 900, 1500, true)).toBe("stale");
  });

  it("is gone when the mark came after it and the window has ended", () => {
    expect(staleVerdict(row, 900, 2000, true)).toBe("gone");
  });

  it("is fresh when it began after the mark, even once the window has ended", () => {
    expect(staleVerdict(row, 1001, 1500, true)).toBe("fresh");
    expect(staleVerdict(row, 1001, 5000, true)).toBe("fresh");
  });

  it("counts a mark in the instant the entry began as after it only on another clock", () => {
    expect(staleVerdict(row, 1000, 1500, true)).toBe("stale");
    expect(staleVerdict(row, 1000, 1500, false)).toBe("fresh");
  });

  it("reads a zero as nothing gone", () => {
    expect(staleVerdict(mark(1000, 2000, 0), 0, 1500, true)).toBe("stale");
  });
});

describe("a profile's window", () => {
  it("is its expire in milliseconds, capped at seven days", () => {
    expect(staleWindowMs(60)).toBe(60_000);
    expect(staleWindowMs(31_536_000)).toBe(STALE_WINDOW_CAP_MS);
    expect(staleWindowMs(Infinity)).toBe(STALE_WINDOW_CAP_MS);
    expect(STALE_WINDOW_CAP_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe("the MySQL upsert of a stale mark", () => {
  // MySQL applies an upsert's assignments in turn, each seeing the ones
  // before it, and Drizzle writes them in the table's column order. The fold
  // of an ended window reads the old `stale_at` and `stale_expires_at`, so
  // both must still hold the old mark when `gone_before` is set. The
  // statement is captured through Drizzle's proxy driver: no server needed,
  // the MySQL integration test holds what the database makes of it.
  beforeAll(() => loadDialectTables("mysql"));

  it.each([
    ["a mark", false],
    ["a retried mark", true],
  ])(
    "sets gone_before, then stale_expires_at, then stale_at, for %s",
    async (_name, retried) => {
      const statements: string[] = [];
      const db = drizzle(async (query: string) => {
        statements.push(query);
        // The clock read: the database's time, and how many rows exist.
        return { rows: query.startsWith("select") ? [[1_000, 1]] : [] };
      });
      const marks = createTagStaleMarks({
        getCapabilities: () => ({ dialect: "mysql" }),
        getDrizzle: <T>() => db as T,
        tableExists: async () => true,
      });

      // The answer is the database's time the clock read gave, which the
      // upsert wrote as the stale point.
      await expect(
        marks.record(["posts"], 60_000, { retried })
      ).resolves.toEqual({ at: 1_000 });

      const upsert = statements.find(query => query.startsWith("insert")) ?? "";
      const set = upsert.slice(upsert.indexOf("on duplicate key update"));
      const at = (column: string) => set.indexOf(`\`${column}\` =`);
      expect(at("gone_before")).toBeGreaterThan(-1);
      expect(at("gone_before")).toBeLessThan(at("stale_expires_at"));
      expect(at("stale_expires_at")).toBeLessThan(at("stale_at"));
      // Whether the old window has ended is asked of the database's clock as
      // the update applies, not of the time read before the statement.
      const fold = set.slice(at("gone_before"), at("stale_expires_at"));
      expect(fold).toContain("UTC_TIMESTAMP(6)");
    }
  );
});
