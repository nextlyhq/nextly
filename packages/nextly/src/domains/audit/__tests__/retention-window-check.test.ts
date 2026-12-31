/**
 * What a start does after another start moves the retention record under it,
 * without a database: the record is a stand-in whose compare-and-set always
 * loses, so every attempt finds another start's windows.
 *
 * The database-backed cases, two real instances racing on PostgreSQL and
 * MySQL, are in `retention-change-row.integration.test.ts`; these hold the
 * two ends the race does not reach on demand.
 */
import { describe, expect, it } from "vitest";

import type { AuditLogWriter } from "../audit-log-writer";
import { resolveAuditRetentionConfig } from "../retention-config";
import {
  recordRetentionWindowChange,
  type RetentionWindowCheckDeps,
} from "../retention-window-check";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Windows as recorded, with `activity` days for the activity log: agents'
 * reads go with it where it is shorter than their own 30.
 */
function windows(activity: number) {
  return { activity, auth: 180, agentReads: Math.min(30, activity) };
}

/**
 * A record that holds `reads` in turn, one per read, and refuses every
 * compare-and-set, as one that another start moves each time would.
 */
function movingRecord(reads: readonly unknown[]): {
  deps: RetentionWindowCheckDeps;
  readCount: () => number;
  rows: unknown[];
} {
  let read = 0;
  const rows: unknown[] = [];
  const audit: AuditLogWriter = {
    write: async event => {
      rows.push(event);
    },
  };
  return {
    deps: {
      meta: {
        getEntry: async () => ({
          present: true,
          value: reads[Math.min(read++, reads.length - 1)] as never,
        }),
        insertIfAbsent: async () => undefined,
        compareAndSet: async () => false,
      },
      transaction: work => work(undefined),
      audit,
    },
    readCount: () => read,
    rows,
  };
}

describe("a start that loses the record to another start", () => {
  it("is done when what it reads next is its own windows", async () => {
    const { deps, readCount, rows } = movingRecord([windows(90), windows(7)]);
    expect(
      await recordRetentionWindowChange(
        deps,
        resolveAuditRetentionConfig({ activityMaxAgeMs: 7 * DAY })
      )
    ).toBe("taken");
    // Read again, in a transaction of its own, rather than gave up blind.
    expect(readCount()).toBe(2);
    expect(rows).toEqual([]);
  });

  it("gives up after three attempts, naming the windows it runs with and the last it found", async () => {
    const { deps, readCount, rows } = movingRecord([
      windows(90),
      windows(60),
      windows(45),
      windows(30),
    ]);
    await expect(
      recordRetentionWindowChange(
        deps,
        resolveAuditRetentionConfig({ activityMaxAgeMs: 7 * DAY })
      )
    ).rejects.toMatchObject({
      logContext: {
        reason: "retention-windows-not-recorded",
        attempts: 3,
        windows: windows(7),
        lastRecorded: windows(45),
      },
    });
    expect(readCount()).toBe(3);
    expect(rows).toEqual([]);
  });
});
