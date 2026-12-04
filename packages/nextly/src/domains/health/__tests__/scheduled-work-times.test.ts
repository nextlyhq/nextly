/**
 * Recording when a jobs pass started: one update once the row exists, an
 * insert the first time, and a pass that still goes on to its jobs when the
 * record cannot be written.
 */
import { describe, expect, it } from "vitest";

import { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import {
  JOBS_LAST_PASS_STARTED_AT_KEY,
  recordJobsPassStarted,
  storedInstant,
} from "../scheduled-work-times";

const NOW = new Date("2026-06-01T12:00:00.000Z");

/** A meta table of one optional row, recording each statement made. */
function metaTable(existing: boolean) {
  const statements: string[] = [];
  let row: Record<string, unknown> | undefined = existing
    ? { key: JOBS_LAST_PASS_STARTED_AT_KEY }
    : undefined;
  return {
    statements,
    row: () => row,
    async updateCount(table: string, data: Record<string, unknown>) {
      statements.push(`update ${table}`);
      if (row === undefined) return 0;
      row = { ...row, ...data };
      return 1;
    },
    async insert(table: string, data: Record<string, unknown>) {
      statements.push(`insert ${table}`);
      if (row !== undefined) throw new Error("duplicate key");
      row = data;
      return data;
    },
  };
}

describe("recordJobsPassStarted", () => {
  it("updates the row in one statement once it exists", async () => {
    const db = metaTable(true);
    await recordJobsPassStarted(db, { now: () => NOW });
    expect(db.statements).toEqual(["update nextly_meta"]);
    expect(storedInstant(JSON.parse(String(db.row()?.value)))).toEqual(NOW);
  });

  it("inserts the row the first time", async () => {
    const db = metaTable(false);
    await recordJobsPassStarted(db, { now: () => NOW });
    expect(db.statements).toEqual(["update nextly_meta", "insert nextly_meta"]);
    expect(db.row()).toMatchObject({ key: JOBS_LAST_PASS_STARTED_AT_KEY });
    expect(storedInstant(JSON.parse(String(db.row()?.value)))).toEqual(NOW);
  });

  it("lets a pass that lost the race to insert the row go on", async () => {
    const db = metaTable(false);
    // Another pass inserts the row between this one's update and insert.
    const update = db.updateCount.bind(db);
    db.updateCount = async (table, data) => {
      const n = await update(table, data);
      await db.insert(table, { key: JOBS_LAST_PASS_STARTED_AT_KEY, ...data });
      return n;
    };
    await expect(
      recordJobsPassStarted(db, { now: () => NOW })
    ).resolves.toBeUndefined();
  });
});

describe("a pass whose start cannot be recorded", () => {
  it("still goes on to look for due jobs, and completes", async () => {
    const asked: string[] = [];
    const adapter = {
      // The record's statement fails, as on a database whose meta table is
      // missing; the jobs table answers that nothing is due.
      updateCount: async (table: string) => {
        if (table === "nextly_meta") throw new Error("no such table");
        return 0;
      },
      insert: async () => ({}),
      select: async (table: string) => {
        asked.push(table);
        return [];
      },
      selectOne: async () => null,
      delete: async () => 0,
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
        fn({ select: async () => [], updateCount: async () => 0 }),
    };

    await expect(
      runJobsPass(adapter as never, new JobRegistry(), {
        now: () => NOW,
        retentionMs: null,
      })
    ).resolves.toMatchObject({ claimed: 0 });
    expect(asked).toContain("nextly_jobs");
  });
});
