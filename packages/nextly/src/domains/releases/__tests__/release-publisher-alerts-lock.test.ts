/**
 * The publishers' job takes the release's row lock before anything else in
 * its transaction.
 *
 * A change that sorts the release takes the same lock, so it either waits for
 * these alerts and then fixes them, or committed before the job read
 * anything. On MySQL's repeatable read, a plain read first would fix the
 * job's snapshot from before such a change, and the job would leave its new
 * alerts open after the release was sorted. So the order of the calls is the
 * property: the lock, then the reads and writes.
 */
import { afterEach, describe, expect, it } from "vitest";

import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import { RELEASE_STOPPED_NOTICE } from "../release-stopped-notice";
import { RELEASES_TABLE } from "../release-tables";
import { ReleasesRepository, type ReleasesDbApi } from "../releases-repository";

afterEach(() => clearNoticeKindsForTests());

/** A database recording every call its transaction is asked, in order. */
function recording() {
  const calls: string[] = [];
  const tx = {
    lockRow: async (table: string, id: string) => {
      calls.push(`lock ${table} ${id}`);
    },
    select: async (table: string): Promise<unknown[]> => {
      calls.push(`select ${table}`);
      if (table === "users") return [{ id: "p1" }];
      // No alert of this stop fixed yet, and the release still stopped: the
      // alert stays open.
      if (table === NOTICES_TABLE) return [];
      return [{ id: "r1" }];
    },
    upsert: async (table: string, row: Record<string, unknown>) => {
      calls.push(`upsert ${table}`);
      return { id: row.id };
    },
    insert: async (table: string) => {
      calls.push(`insert ${table}`);
      return undefined;
    },
    updateCount: async () => 0,
  };
  const db = {
    dialect: "mysql",
    tableExists: async () => true,
    // Nobody told yet, and the notices table has its current columns.
    select: async () => [],
    transaction: async <T>(work: (handle: typeof tx) => Promise<T>) => work(tx),
  };
  return { db: db as unknown as ReleasesDbApi, calls };
}

describe("the publishers' job", () => {
  it("locks the release before its first read", async () => {
    registerNoticeKind(RELEASE_STOPPED_NOTICE);
    const { db, calls } = recording();
    const repository = new ReleasesRepository(db, undefined, undefined, () =>
      Promise.resolve(["p1"])
    );

    expect(
      await repository.tellPublishers({
        kind: "releases.stopped",
        releaseId: "r1",
        occurrence: "4",
        data: { title: "Launch", scheduledAt: null },
        onRepeat: "replace",
      })
    ).toBe(1);

    expect(calls[0]).toBe(`lock ${RELEASES_TABLE} r1`);
    expect(calls.slice(1)).toContain(`upsert ${NOTICES_TABLE}`);
  });
});
