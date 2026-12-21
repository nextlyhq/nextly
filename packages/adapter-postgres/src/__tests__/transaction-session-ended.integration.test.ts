// A transaction's session can be ended while no statement runs on it: by the
// server (`idle_in_transaction_session_timeout` set on the database or the
// role), or by an operator's `pg_terminate_backend`. node-postgres reports
// that as an `error` event on the checked-out client, and an `error` event
// nobody listens for ends the process.
//
// So every transaction, bounded or not, fails on its next statement instead,
// and the process carries on. A transaction outside `withTransactionBounds`
// is the one that had no listener.
//
// Self-skips when TEST_POSTGRES_URL is unset.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPostgresAdapter, type PostgresAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_POSTGRES_URL;

const canConnect = async (url: string): Promise<boolean> => {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => {});
  }
};

const sleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

/** The database's code on `error`, or on one it was made over (`cause`). */
function codeIn(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof current !== "object" || current === null) return undefined;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = cause;
  }
  return undefined;
}

/** Ends the session `pid` from a connection of the test's own. */
async function endSession(pid: number): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DB_URL });
  await client.connect();
  try {
    await client.query("SELECT pg_terminate_backend($1)", [pid]);
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe("a PostgreSQL transaction whose session is ended while it is idle", async () => {
  const available = TEST_DB_URL ? await canConnect(TEST_DB_URL) : false;
  if (!available) {
    it.skip("Skipping: TEST_POSTGRES_URL not set or unreachable", () => {});
    return;
  }

  let adapter: PostgresAdapter;
  /** Errors nobody handled while a case ran: an ended session must add none. */
  const unhandled: unknown[] = [];
  const heard = (error: unknown) => unhandled.push(error);

  beforeAll(async () => {
    adapter = createPostgresAdapter({ url: TEST_DB_URL });
    await adapter.connect();
    process.on("uncaughtException", heard);
  });

  afterAll(async () => {
    process.off("uncaughtException", heard);
    await adapter.disconnect();
  });

  it.each([
    ["outside withTransactionBounds", false],
    ["inside withTransactionBounds", true],
  ])(
    "fails its next statement, %s, and the process carries on",
    async (_, bounded) => {
      unhandled.length = 0;
      let pid = 0;
      let ended: () => void = () => undefined;
      const sessionGone = new Promise<void>(resolve => {
        ended = resolve;
      });
      const work = () =>
        adapter.transaction(async tx => {
          const [row] = await tx.execute<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid"
          );
          pid = Number(row?.pid);
          // Idle: no statement runs while the session is ended.
          await sessionGone;
          await tx.execute("SELECT 1");
        });
      const running = bounded
        ? adapter.withTransactionBounds({ idleMs: 60_000 }, work)
        : work();
      running.catch(() => undefined);
      while (pid === 0) await sleep(20);
      await endSession(pid);
      // Time for the driver to hear the end of the session.
      await sleep(500);
      ended();

      const failure = await running.then(
        () => undefined,
        (error: unknown) => error
      );
      expect(failure).toBeDefined();
      // It names what ended the session (57P01, ended by an operator), not
      // only the "not queryable" its next statement met.
      expect(codeIn(failure)).toBe("57P01");
      expect(unhandled).toEqual([]);
      // The adapter still answers, on a connection of its own.
      await expect(adapter.executeQuery("SELECT 1 AS one")).resolves.toEqual([
        { one: 1 },
      ]);
    },
    30_000
  );

  it("fails with the idle bound's own code when the server ends the session at that bound", async () => {
    unhandled.length = 0;
    let started: () => void = () => undefined;
    const idle = new Promise<void>(resolve => {
      started = resolve;
    });
    const running = adapter.withTransactionBounds({ idleMs: 1_000 }, () =>
      adapter.transaction(async tx => {
        await tx.execute("SELECT 1");
        started();
        // Idle past the bound: the server ends the session, then this goes on.
        await sleep(1_800);
        await tx.execute("SELECT 1");
      })
    );
    running.catch(() => undefined);
    await idle;
    const failure = await running.then(
      () => undefined,
      (error: unknown) => error
    );
    // 25P03: idle_in_transaction_session_timeout, which a caller reads to
    // learn its transaction met the bound.
    expect(codeIn(failure)).toBe("25P03");
    expect(unhandled).toEqual([]);
  }, 30_000);

  it.each([
    ["ends it by its own idle bound", "bound"],
    ["ends it for an operator", "terminated"],
  ] as const)(
    "gives the pool its connection back when the server %s while the work holding it never returns",
    async (_, how) => {
      unhandled.length = 0;
      // A pool of one: a connection the ended transaction kept would leave
      // every other read waiting for good, as a build's small pool did.
      const small = createPostgresAdapter({
        url: TEST_DB_URL,
        pool: { max: 1, connectionTimeoutMs: 5_000 },
      });
      await small.connect();
      let pid = 0;
      // Never resolved: the work stays stuck, as work waiting on something
      // it will not get does, so only the session's end can free anything.
      const stuck = new Promise<void>(() => undefined);
      const work = () =>
        small.transaction(async tx => {
          const [row] = await tx.execute<{ pid: number }>(
            "SELECT pg_backend_pid() AS pid"
          );
          pid = Number(row?.pid);
          await stuck;
        });
      const running =
        how === "bound"
          ? small.withTransactionBounds({ idleMs: 1_000 }, work)
          : work();
      running.catch(() => undefined);
      while (pid === 0) await sleep(20);
      if (how === "terminated") await endSession(pid);
      else await sleep(1_500);
      try {
        // Ordinary reads, on a fresh connection, within a few seconds.
        const started = Date.now();
        for (let n = 0; n < 3; n += 1) {
          await expect(small.executeQuery("SELECT 1 AS one")).resolves.toEqual([
            { one: 1 },
          ]);
        }
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(unhandled).toEqual([]);
      } finally {
        await small.disconnect().catch(() => undefined);
      }
    },
    30_000
  );
});
