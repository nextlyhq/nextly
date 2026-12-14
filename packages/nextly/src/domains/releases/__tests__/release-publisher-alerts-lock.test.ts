/**
 * How the publishers' job holds the release's row lock: never while it writes
 * the alerts, and first in the short transaction that judges them.
 *
 * The alerts are written a chunk of people per transaction without the lock,
 * so a change that schedules, cancels or runs the release never waits on the
 * fan-out. The last transaction takes the lock before anything else: a change
 * that sorted the release meanwhile committed before the lock was granted, so
 * the check that follows sees it (on MySQL's repeatable read, a plain read
 * first would fix that transaction's snapshot from before the change). So the
 * order of the calls is the property, per transaction.
 *
 * The alerts are written in the order of their unique key, as the index
 * stores them: on MySQL, two runs at once writing them in any other order
 * can end one run as a deadlock, when its insert lands in the gap the other
 * run is waiting to lock.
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

/** Every call a transaction was asked, in order, one list per transaction. */
type Transactions = string[][];

/**
 * A database recording each transaction's calls. Every account asked about
 * exists, nobody has been told yet, no alert of the stop is fixed, and the
 * release is still stopped.
 */
function recording() {
  const transactions: Transactions = [];
  /** Each alert as written, in the order written, across transactions. */
  const written: Array<{ userId: string; dedupeKey: string }> = [];
  const db = {
    dialect: "mysql",
    tableExists: async () => true,
    select: async () => [],
    transaction: async <T>(work: (handle: unknown) => Promise<T>) => {
      const calls: string[] = [];
      transactions.push(calls);
      const tx = {
        lockRow: async (table: string, id: string) => {
          calls.push(`lock ${table} ${id}`);
        },
        select: async (
          table: string,
          query?: {
            where?: { and: Array<{ column: string; value?: unknown }> };
          }
        ): Promise<unknown[]> => {
          calls.push(`select ${table}`);
          if (table === "users") {
            const ids = query?.where?.and.find(c => c.column === "id")?.value;
            return (Array.isArray(ids) ? ids : []).map(id => ({ id }));
          }
          if (table === NOTICES_TABLE) return [];
          return [{ id: "r1" }];
        },
        upsert: async (table: string, row: Record<string, unknown>) => {
          calls.push(`upsert ${table}`);
          if (table === NOTICES_TABLE) {
            written.push({
              userId: String(row.userId),
              dedupeKey: String(row.dedupeKey),
            });
          }
          return { id: row.id };
        },
        insert: async (table: string) => {
          calls.push(`insert ${table}`);
          return undefined;
        },
        updateCount: async () => 0,
      };
      return work(tx);
    },
  };
  return { db: db as unknown as ReleasesDbApi, transactions, written };
}

/** A repository whose publishers are these people. */
function repositoryOf(db: ReleasesDbApi, publishers: string[]) {
  return new ReleasesRepository(db, undefined, undefined, () =>
    Promise.resolve(publishers)
  );
}

const STOP = {
  kind: "releases.stopped" as const,
  releaseId: "r1",
  occurrence: "4",
  data: { title: "Launch", scheduledAt: null },
  onRepeat: "replace" as const,
};

describe("the publishers' job", () => {
  it("writes the alerts without the release's lock, then locks it first in the transaction that judges them", async () => {
    registerNoticeKind(RELEASE_STOPPED_NOTICE);
    const { db, transactions } = recording();

    expect(await repositoryOf(db, ["p1"]).tellPublishers(STOP)).toBe(1);

    const writes = transactions.slice(0, -1);
    const last = transactions.at(-1) ?? [];
    expect(writes.flat()).toContain(`upsert ${NOTICES_TABLE}`);
    expect(writes.flat().some(call => call.startsWith("lock "))).toBe(false);
    expect(last[0]).toBe(`lock ${RELEASES_TABLE} r1`);
    expect(last).not.toContain(`upsert ${NOTICES_TABLE}`);
  });

  it("writes a hundred people per transaction, each committed on its own", async () => {
    registerNoticeKind(RELEASE_STOPPED_NOTICE);
    const { db, transactions } = recording();
    const publishers = Array.from({ length: 250 }, (_, i) => `p${i}`);

    expect(await repositoryOf(db, publishers).tellPublishers(STOP)).toBe(250);

    const upserts = transactions.map(
      calls => calls.filter(call => call === `upsert ${NOTICES_TABLE}`).length
    );
    // Three chunks of alerts, then the short transaction that judges them.
    expect(upserts).toEqual([100, 100, 50, 0]);
  });

  it("writes the alerts in the order of their unique key, whatever order the publishers come in", async () => {
    registerNoticeKind(RELEASE_STOPPED_NOTICE);
    const { db, written } = recording();
    const publishers = Array.from({ length: 250 }, (_, i) => `p${i}`);

    expect(await repositoryOf(db, publishers).tellPublishers(STOP)).toBe(250);

    // Everyone once, and the keys as the notices service wrote them, read
    // off the rows rather than worked out here again.
    expect(written.map(alert => alert.userId).sort()).toEqual(
      [...publishers].sort()
    );
    const keys = written.map(alert => alert.dedupeKey);
    expect(keys).toEqual([...keys].sort());
    // The publishers' own order is not the keys' order, so a run that kept
    // it would fail the line above.
    expect(written.map(alert => alert.userId)).not.toEqual(publishers);
  });
});
