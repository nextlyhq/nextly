// A transaction opened through the adapter's Drizzle handle (as core's services, repositories and
// a plugin's raw handle open theirs) is held to the scope's lock-wait bound, as one opened through
// `transaction()` is; a bound sent on a transaction already open takes hold for the rest of it; and
// either way the connection goes back to the pool with the session's own lock wait put back.
//
// A pool of one connection makes "the session" observable: the lock wait before, inside and after
// the transaction are all read from the same connection.
//
// Self-skips when TEST_MYSQL_URL is unset.

import mysql from "mysql2/promise";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMySqlAdapter, type MySqlAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_MYSQL_URL;

const canConnect = async (url: string): Promise<boolean> => {
  const conn = await mysql.createConnection(url).catch(() => undefined);
  if (!conn) return false;
  await conn.end().catch(() => undefined);
  return true;
};

describe("MySQL transactions keep the scope's lock-wait bound", async () => {
  const available = TEST_DB_URL ? await canConnect(TEST_DB_URL) : false;
  if (!available) {
    it.skip("Skipping: TEST_MYSQL_URL not set or unreachable", () => {});
    return;
  }

  let adapter: MySqlAdapter;

  /** The session's lock wait, in seconds, on the pool's one connection. */
  const sessionLockWait = async (): Promise<number> => {
    const [row] = await adapter.executeQuery<{ t: number }>(
      "SELECT @@SESSION.innodb_lock_wait_timeout AS t"
    );
    return Number(row.t);
  };

  type Handle = {
    transaction<T>(
      work: (tx: { execute(query: unknown): Promise<unknown> }) => Promise<T>
    ): Promise<T>;
  };

  /** The lock wait as a statement inside `tx` sees it. */
  const insideLockWait = async (tx: {
    execute(query: unknown): Promise<unknown>;
  }): Promise<number> => {
    const result = (await tx.execute(
      sql.raw("SELECT @@SESSION.innodb_lock_wait_timeout AS t")
    )) as unknown[];
    const rows = (Array.isArray(result[0]) ? result[0] : result) as {
      t: number;
    }[];
    return Number(rows[0]?.t);
  };

  beforeAll(async () => {
    adapter = createMySqlAdapter({ url: TEST_DB_URL, pool: { max: 1 } });
    await adapter.connect();
  });

  afterAll(async () => {
    await adapter?.disconnect();
  });

  it("bounds a transaction opened through the Drizzle handle, and puts the session's back", async () => {
    const before = await sessionLockWait();
    const handle = adapter.getDrizzle<Handle>();
    const inside = await adapter.withTransactionBounds(
      { lockWaitMs: 3_000 },
      () => handle.transaction(tx => insideLockWait(tx))
    );
    expect(inside).toBe(3);
    expect(await sessionLockWait()).toBe(before);
  });

  it("bounds a transaction already open from the moment a bound is sent on it", async () => {
    const before = await sessionLockWait();
    const seen = await adapter.transaction(async ctx => {
      const read = async () =>
        Number(
          (
            await ctx.execute<{ t: number }>(
              "SELECT @@SESSION.innodb_lock_wait_timeout AS t"
            )
          )[0]?.t
        );
      const opened = await read();
      expect(await adapter.boundOpenTransaction({ lockWaitMs: 5_000 })).toBe(
        true
      );
      const bounded = await read();
      // `0` leaves the session's own setting again.
      await adapter.boundOpenTransaction({ lockWaitMs: 0 });
      return { opened, bounded, unbounded: await read() };
    });
    expect(seen).toEqual({ opened: before, bounded: 5, unbounded: before });
    expect(await sessionLockWait()).toBe(before);
  });

  it("sends nothing outside a transaction", async () => {
    expect(await adapter.boundOpenTransaction({ lockWaitMs: 5_000 })).toBe(
      false
    );
  });
});
