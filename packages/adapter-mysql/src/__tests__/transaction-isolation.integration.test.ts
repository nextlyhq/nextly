// The isolation level each transaction the MySQL adapter opens runs at.
//
// READ COMMITTED unless the call names a level or the adapter is configured
// to keep REPEATABLE READ; set for each transaction the adapter opens, before
// it begins, so the session's own level is unchanged afterwards; and never for
// a call joined to an open transaction, where MySQL refuses it (error 1568).
//
// The level is read from performance_schema, not `@@transaction_isolation`:
// that variable is the SESSION's level, and a one-shot `SET TRANSACTION
// ISOLATION LEVEL` (no SESSION keyword), which applies to the next
// transaction alone, never shows in it, even inside the transaction it set
// (measured on MySQL 8.0: it reads REPEATABLE-READ throughout). The current
// transaction's event in `events_transactions_current` carries the level the
// transaction actually runs at.
//
// The behaviour the level exists for is checked too: a plain read made after
// a row lock sees what another connection committed before the lock. The same
// steps on an adapter kept at REPEATABLE READ answer the old value, which is
// the control that shows the steps reach the snapshot at all.
//
// On a server whose sessions start with autocommit off, a pooled statement
// leaves a transaction open, where a level set before the next transaction
// would be refused (error 1568): the adapter sends none there, and reports
// none, with a warning.
//
// Self-skips when TEST_MYSQL_URL is unset.

import { sql, type SQL } from "drizzle-orm";
import mysql from "mysql2/promise";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";

import { createMySqlAdapter, type MySqlAdapter } from "../index";

const TABLE = "int_txmy_isolation";
const TEST_DB_URL = process.env.TEST_MYSQL_URL;

const canConnect = async (url: string): Promise<boolean> => {
  // Bounded connect so an unreachable TEST_MYSQL_URL cannot hang the suite.
  try {
    const connection = await mysql.createConnection({
      uri: url,
      connectTimeout: 5000,
    });
    await connection.query("SELECT 1");
    await connection.end();
    return true;
  } catch {
    return false;
  }
};

/** Runs one statement in whatever transaction handle it was made for. */
type Exec = (text: string) => Promise<Record<string, unknown>[]>;

/** The Drizzle handle, as far as these tests use it. */
interface DrizzleHandle {
  execute(query: SQL): Promise<[unknown, unknown]>;
  transaction<T>(
    work: (tx: DrizzleHandle) => Promise<T>,
    config?: { isolationLevel?: TransactionOptions["isolationLevel"] }
  ): Promise<T>;
}

const viaContext =
  (ctx: TransactionContext): Exec =>
  text =>
    ctx.execute<Record<string, unknown>>(text);
const viaDrizzle =
  (tx: DrizzleHandle): Exec =>
  async text => {
    const [rows] = await tx.execute(sql.raw(text));
    return Array.isArray(rows) ? rows : [];
  };

/**
 * The level the transaction `exec` runs in is at, as performance_schema
 * records it for this connection's current transaction ("READ COMMITTED",
 * "REPEATABLE READ"), with whether that transaction is still open.
 */
async function levelIn(
  exec: Exec
): Promise<{ level: unknown; state: unknown }> {
  // A read of a table first, so InnoDB has started the transaction.
  await exec(`SELECT COUNT(*) AS n FROM ${TABLE}`);
  const [row] = await exec(
    "SELECT ISOLATION_LEVEL AS level, STATE AS state FROM performance_schema.events_transactions_current WHERE THREAD_ID = PS_CURRENT_THREAD_ID()"
  );
  return { level: row?.level, state: row?.state };
}

// Gated on a reachable server, as the suite needs one: an unset or
// unreachable TEST_MYSQL_URL skips the whole suite, each test reported as
// skipped by name, rather than failing it.
const available = TEST_DB_URL ? await canConnect(TEST_DB_URL) : false;

describe.skipIf(!available)(
  "MySQL: the level the adapter's transactions open at",
  () => {
    // One connection, so the statement after a transaction runs on the
    // connection the transaction ran on, and its session can be read.
    let adapter: MySqlAdapter;

    beforeAll(async () => {
      adapter = createMySqlAdapter({ url: TEST_DB_URL, pool: { max: 1 } });
      await adapter.connect();
      await adapter.executeQuery(`DROP TABLE IF EXISTS ${TABLE}`);
      await adapter.executeQuery(
        `CREATE TABLE ${TABLE} (id varchar(32) PRIMARY KEY, title varchar(64) NOT NULL) ENGINE=InnoDB`
      );
    });

    beforeEach(async () => {
      await adapter.executeQuery(`DELETE FROM ${TABLE}`);
      await adapter.executeQuery(
        `INSERT INTO ${TABLE} (id, title) VALUES ('row', 'committed')`
      );
    });

    afterAll(async () => {
      await adapter.executeQuery(`DROP TABLE IF EXISTS ${TABLE}`);
      await adapter.disconnect();
    });

    /** The session's own level and the connection's id, read outside any transaction. */
    const session = async (on: MySqlAdapter = adapter) =>
      (
        await on.executeQuery<{ level: string; id: unknown }>(
          "SELECT @@SESSION.transaction_isolation AS level, CONNECTION_ID() AS id"
        )
      )[0];

    it("reports READ COMMITTED once connected, on a server whose binary log is off or row-based", () => {
      // The local test container runs with --skip-log-bin; CI's MySQL keeps a
      // row-based binary log on. Neither is statement-based.
      expect(adapter.getCapabilities().transactionIsolation).toEqual({
        level: "read committed",
      });
    });

    it("opens a transaction at READ COMMITTED when the call names no level, through the adapter and through the Drizzle handle", async () => {
      const throughAdapter = await adapter.transaction(ctx =>
        levelIn(viaContext(ctx))
      );
      const throughHandle = await adapter
        .getDrizzle<DrizzleHandle>()
        .transaction(tx => levelIn(viaDrizzle(tx)));

      expect(throughAdapter).toEqual({
        level: "READ COMMITTED",
        state: "ACTIVE",
      });
      expect(throughHandle).toEqual({
        level: "READ COMMITTED",
        state: "ACTIVE",
      });
    });

    it("leaves the session's own level as it was", async () => {
      const before = await session();
      let inside: unknown;
      await adapter.transaction(async ctx => {
        inside = (
          await ctx.execute<{ id: unknown }>("SELECT CONNECTION_ID() AS id")
        )[0]?.id;
      });
      const after = await session();

      // The same connection, so its session is the one the transaction ran in.
      expect(after?.id).toBe(inside);
      expect(after?.level).toBe(before?.level);
      expect(after?.level).toBe("REPEATABLE-READ");
    });

    it("opens at the level the call names, through the adapter and through the Drizzle handle", async () => {
      const snapshot = await adapter.transaction(
        ctx => levelIn(viaContext(ctx)),
        { isolationLevel: "repeatable read", readOnly: true }
      );
      const serializable = await adapter.transaction(
        ctx => levelIn(viaContext(ctx)),
        { isolationLevel: "serializable" }
      );
      const handleNamed = await adapter
        .getDrizzle<DrizzleHandle>()
        .transaction(tx => levelIn(viaDrizzle(tx)), {
          isolationLevel: "repeatable read",
        });

      expect(snapshot.level).toBe("REPEATABLE READ");
      expect(serializable.level).toBe("SERIALIZABLE");
      expect(handleNamed.level).toBe("REPEATABLE READ");
      // And the next transaction that names none is back at the adapter's level.
      expect(
        (await adapter.transaction(ctx => levelIn(viaContext(ctx)))).level
      ).toBe("READ COMMITTED");
    });

    it.each([
      ["adapter.transaction in adapter.transaction", "adapter", "adapter"],
      [
        "the Drizzle handle's transaction in adapter.transaction",
        "adapter",
        "handle",
      ],
      ["adapter.transaction in the Drizzle handle's", "handle", "adapter"],
      ["Drizzle's own tx.transaction in the Drizzle handle's", "handle", "own"],
    ] as const)(
      "a call joined to an open transaction sets no level, even one it names, and runs at the outer's: %s",
      async (_way, outerWay, innerWay) => {
        const inner = async (outerTx: DrizzleHandle | undefined) => {
          if (innerWay === "adapter") {
            return adapter.transaction(ctx => levelIn(viaContext(ctx)), {
              isolationLevel: "serializable",
            });
          }
          if (innerWay === "own" && outerTx !== undefined) {
            return outerTx.transaction(tx => levelIn(viaDrizzle(tx)));
          }
          return adapter
            .getDrizzle<DrizzleHandle>()
            .transaction(tx => levelIn(viaDrizzle(tx)), {
              isolationLevel: "serializable",
            });
        };
        const seen =
          outerWay === "adapter"
            ? await adapter.transaction(async ctx => ({
                outer: await levelIn(viaContext(ctx)),
                inner: await inner(undefined),
              }))
            : await adapter
                .getDrizzle<DrizzleHandle>()
                .transaction(async tx => ({
                  outer: await levelIn(viaDrizzle(tx)),
                  inner: await inner(tx),
                }));

        // No 1568 was raised (the call above resolved), and the joined part ran
        // inside the outer's transaction, at its level.
        expect(seen.outer).toEqual({
          level: "READ COMMITTED",
          state: "ACTIVE",
        });
        expect(seen.inner).toEqual(seen.outer);
      }
    );

    describe("a plain read after a row lock", () => {
      /**
       * In one transaction of `on`: a plain read, then a commit from a
       * connection of its own, then a locking read, then a plain read. Answers
       * what the locking and the last plain read saw.
       */
      async function readAroundACommit(
        on: MySqlAdapter
      ): Promise<{ locked: unknown; plain: unknown }> {
        return on.transaction(async ctx => {
          // The first plain read, where REPEATABLE READ takes its snapshot.
          await ctx.execute(`SELECT title FROM ${TABLE} WHERE id = 'row'`);
          const other = await mysql.createConnection({ uri: TEST_DB_URL });
          try {
            await other.query(
              `UPDATE ${TABLE} SET title = 'B''s' WHERE id = 'row'`
            );
          } finally {
            await other.end();
          }
          const [locked] = await ctx.execute<{ title: unknown }>(
            `SELECT title FROM ${TABLE} WHERE id = 'row' FOR UPDATE`
          );
          const [plain] = await ctx.execute<{ title: unknown }>(
            `SELECT title FROM ${TABLE} WHERE id = 'row'`
          );
          return { locked: locked?.title, plain: plain?.title };
        });
      }

      it("sees what another connection committed before the lock", async () => {
        expect(await readAroundACommit(adapter)).toEqual({
          locked: "B's",
          plain: "B's",
        });
      });

      it("CONTROL: answers from the snapshot on an adapter kept at REPEATABLE READ", async () => {
        const kept = createMySqlAdapter({
          url: TEST_DB_URL,
          pool: { max: 1 },
          transactionIsolation: "repeatable read",
        });
        await kept.connect();
        try {
          expect(kept.getCapabilities().transactionIsolation).toEqual({
            level: "repeatable read",
          });
          expect(
            await kept.transaction(ctx => levelIn(viaContext(ctx)))
          ).toEqual({ level: "REPEATABLE READ", state: "ACTIVE" });
          // The lock reads the commit, and the plain read after it does not:
          // the steps reach the snapshot, so the case above is evidence.
          expect(await readAroundACommit(kept)).toEqual({
            locked: "B's",
            plain: "committed",
          });
        } finally {
          await kept.disconnect();
        }
      });
    });

    describe("on a server whose sessions start with autocommit off", () => {
      /**
       * An adapter whose every pooled connection starts as such a server
       * starts it, set as the connection opens and before any caller has it,
       * as the adapter's own time-zone pin is (mysql2's `connection` event).
       */
      async function autocommitOffAdapter(
        configured: "repeatable read" | undefined
      ): Promise<MySqlAdapter> {
        const createPool = mysql.createPool.bind(mysql);
        const opened = vi.spyOn(mysql, "createPool").mockImplementation(((
          config: never
        ) => {
          const pool = createPool(config);
          (
            pool.pool as unknown as {
              on(
                event: "connection",
                listener: (connection: {
                  query(text: string, done: () => void): void;
                }) => void
              ): void;
            }
          ).on("connection", connection => {
            connection.query("SET SESSION autocommit = 0", () => {});
          });
          return pool;
        }) as never);
        try {
          const off = createMySqlAdapter({
            url: TEST_DB_URL,
            pool: { max: 1 },
            ...(configured === undefined
              ? {}
              : { transactionIsolation: configured }),
          });
          await off.connect();
          expect(opened).toHaveBeenCalled();
          return off;
        } finally {
          opened.mockRestore();
        }
      }

      /** Stores a row in a transaction opened each way the adapter opens one. */
      const insertInTransaction = {
        "the adapter's transaction": (off: MySqlAdapter, text: string) =>
          off.transaction(ctx => ctx.execute(text)),
        "the Drizzle handle's transaction": (off: MySqlAdapter, text: string) =>
          off
            .getDrizzle<DrizzleHandle>()
            .transaction(tx => tx.execute(sql.raw(text))),
      };

      it.each([
        ["the adapter's transaction", undefined],
        ["the adapter's transaction", "repeatable read"],
        ["the Drizzle handle's transaction", undefined],
        ["the Drizzle handle's transaction", "repeatable read"],
      ] as const)(
        "keeps a write a pooled statement left open, and runs %s after it, sending no level, with %s configured",
        async (through, configured) => {
          const off = await autocommitOffAdapter(configured);
          try {
            // The case runs on a connection set up this way, not on the server's own default.
            expect(
              (
                await off.executeQuery<{ on: unknown }>(
                  "SELECT @@SESSION.autocommit AS `on`"
                )
              )[0]?.on
            ).toBe(0);
            // An ordinary write, left in the transaction the session opened for it.
            await off.executeQuery(
              `INSERT INTO ${TABLE} (id, title) VALUES ('pending', 'left open')`
            );
            // A SET TRANSACTION here would be refused (error 1568) and the write
            // above lost with the connection; none is sent, so START TRANSACTION
            // commits it, as it did before the adapter set a level.
            await insertInTransaction[through](
              off,
              `INSERT INTO ${TABLE} (id, title) VALUES ('tx', 'in the transaction')`
            );
            // Read on another connection, which sees only what was committed.
            const rows = await adapter.executeQuery<{ id: string }>(
              `SELECT id FROM ${TABLE} ORDER BY id`
            );
            expect(rows.map(row => row.id)).toEqual(["pending", "row", "tx"]);
            expect(off.getCapabilities().transactionIsolation).toEqual({
              warning: expect.stringContaining("autocommit"),
            });
          } finally {
            await off.executeQuery("ROLLBACK").catch(() => undefined);
            await off.disconnect();
          }
        }
      );
    });
  }
);
