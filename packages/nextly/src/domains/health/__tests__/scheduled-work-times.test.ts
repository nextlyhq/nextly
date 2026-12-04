/**
 * Recording when a jobs pass started: one update once the row exists, an
 * insert the first time, a lost insert race left alone, any other failure
 * said once in the server log, and the record made before the pass touches
 * the jobs table, never stopping it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getNextlyLogger,
  setNextlyLogger,
  type NextlyLogger,
} from "../../../observability/logger";
import { JobRegistry, defineJob } from "../../jobs/job-registry";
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
    async select(table: string) {
      statements.push(`select ${table}`);
      return row === undefined ? [] : [{ key: row.key }];
    },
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

/** The logger module's own calls, so a test may hand in a fresh copy. */
interface LoggerModule {
  getNextlyLogger: typeof getNextlyLogger;
  setNextlyLogger: typeof setNextlyLogger;
}

/** Nextly's logger replaced by one that keeps each warning, until restored. */
function capturedWarnings(
  logging: LoggerModule = { getNextlyLogger, setNextlyLogger }
): { warnings: object[]; restore: () => void } {
  const saved = logging.getNextlyLogger();
  const warnings: object[] = [];
  const quiet = () => undefined;
  const capturing: NextlyLogger = {
    error: quiet,
    warn: payload => warnings.push(payload),
    info: quiet,
    debug: quiet,
  };
  logging.setNextlyLogger(capturing);
  return { warnings, restore: () => logging.setNextlyLogger(saved) };
}

/**
 * A fresh copy of the writer, whose "said once" flag starts unset, with the
 * warnings its own copy of the logger receives.
 */
async function freshWriter(): Promise<{
  record: typeof recordJobsPassStarted;
  warnings: object[];
}> {
  vi.resetModules();
  const logging = await import("../../../observability/logger");
  const { warnings, restore } = capturedWarnings(logging);
  restoreLogger = restore;
  const { recordJobsPassStarted: record } = await import(
    "../scheduled-work-times"
  );
  return { record, warnings };
}

let restoreLogger: (() => void) | undefined;
afterEach(() => {
  restoreLogger?.();
  restoreLogger = undefined;
});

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

  it("leaves a lost insert race alone, saying nothing", async () => {
    const { record, warnings } = await freshWriter();
    const db = metaTable(false);
    // Another pass inserts the row between this one's update and insert.
    const update = db.updateCount.bind(db);
    db.updateCount = async (table, data) => {
      const n = await update(table, data);
      await db.insert(table, { key: JOBS_LAST_PASS_STARTED_AT_KEY, ...data });
      return n;
    };
    await expect(record(db, { now: () => NOW })).resolves.toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("says once per process, in the server log, that an insert failed for another reason", async () => {
    const { record, warnings } = await freshWriter();
    const db = metaTable(false);
    // No row arrives: the insert failed for a reason of its own.
    db.insert = async table => {
      db.statements.push(`insert ${table}`);
      throw new Error("connection reset");
    };

    await expect(record(db, { now: () => NOW })).resolves.toBeUndefined();
    await expect(record(db, { now: () => NOW })).resolves.toBeUndefined();
    expect(warnings).toEqual([
      expect.objectContaining({
        kind: "jobs-pass-start-not-recorded",
        error: "connection reset",
      }),
    ]);
  });
});

describe("a pass and its record", () => {
  /** An adapter whose meta and jobs tables log each statement, in order. */
  function orderedAdapter(failMeta: boolean) {
    const log: string[] = [];
    const meta = (table: string) => {
      if (table === "nextly_meta" && failMeta) {
        throw new Error("no such table");
      }
    };
    return {
      log,
      updateCount: async (table: string) => {
        log.push(table);
        meta(table);
        return table === "nextly_meta" ? 1 : 0;
      },
      insert: async (table: string, row: Record<string, unknown>) => {
        log.push(table);
        meta(table);
        return row;
      },
      select: async (table: string) => {
        log.push(table);
        return [];
      },
      selectOne: async () => null,
      delete: async (table: string) => {
        log.push(table);
        return 0;
      },
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
        fn({ select: async () => [], updateCount: async () => 0 }),
    };
  }

  /** A registry with a sweep, so the pass writes to the jobs table at once. */
  function withSweep(): JobRegistry {
    const registry = new JobRegistry();
    registry.register(
      defineJob({ slug: "test:sweep", sweep: true, handler: async () => {} })
    );
    return registry;
  }

  it("is made before the pass's first statement on the jobs table", async () => {
    const adapter = orderedAdapter(false);
    await runJobsPass(adapter as never, withSweep(), {
      now: () => NOW,
      retentionMs: null,
    });
    expect(adapter.log[0]).toBe("nextly_meta");
    expect(adapter.log).toContain("nextly_jobs");
  });

  it("never stops the pass when it fails: the pass still goes on to its jobs", async () => {
    const { restore } = capturedWarnings();
    restoreLogger = restore;
    const adapter = orderedAdapter(true);
    await expect(
      runJobsPass(adapter as never, withSweep(), {
        now: () => NOW,
        retentionMs: null,
      })
    ).resolves.toMatchObject({ claimed: 0 });
    expect(adapter.log).toContain("nextly_jobs");
  });
});
