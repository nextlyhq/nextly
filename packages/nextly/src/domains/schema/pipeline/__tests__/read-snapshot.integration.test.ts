/**
 * `inReadSnapshot`: one read-only snapshot of the database, on each dialect, that a check reads the
 * schema lock and the migration ledger in together.
 *
 * What separates a snapshot from reads that only share a function: a row another connection
 * commits between two reads inside it is not seen by the second (on PostgreSQL, a read committed
 * transaction would see it; on SQLite, reads outside a transaction would). On PostgreSQL and MySQL
 * the transaction is repeatable read and read only, so a write in it is refused; on MySQL a table
 * rebuilt after the snapshot began cannot be read in it (error 1412), and the read fails rather than
 * answer from a table the snapshot does not match. The reading connection's pool holds one
 * connection, so a read that went to the pool instead of the snapshot's connection would wait for
 * it, not pass.
 */
import { randomBytes } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inReadSnapshot, type SnapshotReads } from "../read-snapshot";

import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "./helpers/schema-lock-world";

describe.each(LOCK_DIALECTS)("inReadSnapshot on %s", dialect => {
  const T = `rs_${randomBytes(3).toString("hex")}`;
  let world: LockWorld;
  let reader: DrizzleAdapter;
  let writer: DrizzleAdapter;

  beforeEach(async () => {
    world = await lockWorld(dialect, { fresh: true });
    reader = await world.connect({ poolMax: 1 });
    writer = await world.connect();
    await writer.executeQuery(
      `CREATE TABLE ${T}_rows (id INTEGER PRIMARY KEY)`
    );
    await writer.executeQuery(
      `CREATE TABLE ${T}_other (id INTEGER PRIMARY KEY)`
    );
  }, 120_000);

  afterEach(async () => {
    await reader.disconnect();
    await writer.disconnect();
    await world.dispose();
  }, 60_000);

  /** The rows in `table`, counted through `reads`. */
  async function count(
    reads: Pick<SnapshotReads, "queryStatement">,
    table: string
  ) {
    const [row] = await reads.queryStatement<{ n: unknown }>(
      sql`SELECT COUNT(*) AS ${sql.identifier("n")} FROM ${sql.identifier(table)}`
    );
    return Number(row?.n);
  }

  it("a row another connection commits while the snapshot is open is not seen in it", async () => {
    const counts = await inReadSnapshot(reader, async reads => {
      const first = await count(reads, `${T}_rows`);
      await writer.executeQuery(`INSERT INTO ${T}_rows (id) VALUES (1)`);
      const second = await count(reads, `${T}_rows`);
      // Asked on the snapshot's connection: a pool of one would wait here for the connection the
      // snapshot holds, were it asked of the pool.
      const exists = await reads.tableExists(`${T}_rows`);
      return { first, second, exists };
    });

    expect(counts).toEqual({ first: 0, second: 0, exists: true });
    // The control: the row was committed, and a read after the snapshot sees it.
    expect(await count(reader, `${T}_rows`)).toBe(1);
  });

  it("a read that may fail, failing, leaves the same snapshot readable", async () => {
    const counts = await inReadSnapshot(reader, async reads => {
      const first = await count(reads, `${T}_rows`);
      await writer.executeQuery(`INSERT INTO ${T}_rows (id) VALUES (1)`);
      const failed = await reads
        .queryThatMayFail(
          sql`SELECT * FROM ${sql.identifier(`${T}_never_made`)}`
        )
        .then(
          () => false,
          () => true
        );
      const second = await count(reads, `${T}_rows`);
      return { first, failed, second };
    });

    expect(counts).toEqual({ first: 0, failed: true, second: 0 });
    // The control: the row was committed, so a new snapshot would have seen it.
    expect(await count(reader, `${T}_rows`)).toBe(1);
  });

  it.skipIf(dialect === "sqlite")(
    "is repeatable read and read only, and a write in it is refused",
    async () => {
      // The open transaction's own isolation and access mode. MySQL's `@@transaction_*` variables
      // are the session's, which `SET TRANSACTION` for the next transaction leaves as they were, so
      // there InnoDB's record of the running transaction is asked, once a read has started it.
      const [mode] = await inReadSnapshot(reader, async reads => {
        if (dialect === "postgresql") {
          return reads.queryStatement<{ level: string; ro: string }>(
            sql`SELECT current_setting('transaction_isolation') AS ${sql.identifier("level")}, current_setting('transaction_read_only') AS ${sql.identifier("ro")}`
          );
        }
        await count(reads, `${T}_rows`);
        return reads.queryStatement<{ level: string; ro: unknown }>(
          sql`SELECT trx_isolation_level AS ${sql.identifier("level")}, trx_is_read_only AS ${sql.identifier("ro")} FROM information_schema.innodb_trx WHERE trx_mysql_thread_id = CONNECTION_ID()`
        );
      });
      // The write in a snapshot of its own: PostgreSQL ends a transaction a statement failed in
      // with a rollback, so the snapshot itself then fails too, carrying the write's refusal.
      let refused: unknown;
      try {
        await inReadSnapshot(reader, reads =>
          reads.queryStatement(
            sql`INSERT INTO ${sql.identifier(`${T}_rows`)} (id) VALUES (2)`
          )
        );
      } catch (error) {
        refused = error;
      }

      expect(String(mode?.level).toLowerCase().replace("-", " ")).toBe(
        "repeatable read"
      );
      expect(["on", "1"]).toContain(String(mode?.ro).toLowerCase());
      // PostgreSQL's read_only_sql_transaction; MySQL's ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION.
      expect(codesOf(refused)).toContain(
        dialect === "postgresql" ? "25006" : "1792"
      );
      // The control: nothing was written.
      expect(await count(writer, `${T}_rows`)).toBe(0);
    }
  );

  it.runIf(dialect === "mysql")(
    "a table rebuilt after the snapshot began cannot be read in it: error 1412",
    async () => {
      let failed: unknown;
      try {
        await inReadSnapshot(reader, async reads => {
          // The snapshot begins at this first read, of a table the rebuild does not touch: one it
          // had read would hold that table's metadata lock, and the rebuild would wait for it.
          await count(reads, `${T}_other`);
          await writer.executeQuery(`ALTER TABLE ${T}_rows ENGINE=InnoDB`);
          return count(reads, `${T}_rows`);
        });
      } catch (error) {
        failed = error;
      }

      expect(codesOf(failed)).toContain("1412");
    }
  );
});

/** Every `code` and `errno` on `error` and its causes, as text. */
function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    const shaped = current as {
      code?: unknown;
      errno?: unknown;
      cause?: unknown;
    };
    for (const value of [shaped.code, shaped.errno]) {
      if (value !== undefined) codes.push(String(value));
    }
    current = shaped.cause;
  }
  return codes;
}
