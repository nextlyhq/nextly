/**
 * One consistent read of the database, for a check that must judge several tables as they stood
 * at one moment: the schema lock and the migration ledger, read together, so a run that takes the
 * lock and writes part of its record while the check reads is either seen holding the lock or not
 * seen at all, never half-seen.
 *
 * Each dialect's own read-only snapshot, as `pg_dump` and `mysqldump --single-transaction` read. No
 * writer of rows waits for it. On PostgreSQL and MySQL it holds the light lock any read takes on
 * each table it has read, so a statement that changes one of those tables' own definition waits
 * until the snapshot ends:
 *
 * - PostgreSQL: `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, the adapter's transaction with
 *   those options. Every statement in it sees the database as of its first.
 * - MySQL: the adapter's transaction, `REPEATABLE READ` and `READ ONLY`. InnoDB takes the snapshot
 *   at the transaction's first read rather than at `START TRANSACTION`, so the reads see the
 *   database as of that first read, as `WITH CONSISTENT SNAPSHOT` would have them see it as of the
 *   start. A table whose definition changes after the snapshot began cannot be read in it (MySQL
 *   error 1412), and the read fails rather than answer from a table the snapshot does not match.
 * - SQLite: a plain (deferred) `BEGIN` on the adapter's one connection, held by a session. The
 *   adapter's own transaction begins `IMMEDIATE`, which takes the write lock, and fails on a
 *   database opened read-only; a deferred one takes only a read lock, at its first read, and every
 *   read after it sees the same database. In WAL mode no writer waits for it; in rollback-journal
 *   mode a writer's commit waits while the read lasts, as it waits for any reader.
 *
 * Nothing is written in it: PostgreSQL and MySQL refuse a write in a read-only transaction, and the
 * check opens SQLite read-only.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import type { SQL } from "drizzle-orm";

/**
 * What a read inside the snapshot is handed: the adapter's reading methods, each answering from the
 * snapshot's connection. A read made through the adapter itself would go to the pool, outside the
 * snapshot, on PostgreSQL and MySQL.
 */
export interface SnapshotReads {
  queryStatement<R = Record<string, unknown>>(statement: SQL): Promise<R[]>;
  /**
   * `queryStatement`, for a statement its caller catches the failure of and reads on from, such as
   * one on a table that may not exist yet. PostgreSQL refuses every statement after a failed one in
   * the same transaction (25P02), so there it runs in a savepoint, undone if it fails. SQLite and
   * MySQL undo a failed statement alone.
   */
  queryThatMayFail<R = Record<string, unknown>>(statement: SQL): Promise<R[]>;
  getDrizzle<D = unknown>(): D;
  tableExists(name: string): Promise<boolean>;
}

/** Runs `read` inside one read-only snapshot of the database `adapter` opens, and ends it. */
export async function inReadSnapshot<T>(
  adapter: DrizzleAdapter,
  read: (reads: SnapshotReads) => Promise<T>
): Promise<T> {
  if (adapter.getCapabilities().dialect === "sqlite") {
    return inSqliteReadTransaction(adapter, read);
  }
  return adapter.transaction(tx => read(readsOn(adapter, tx)), {
    isolationLevel: "repeatable read",
    readOnly: true,
  });
}

/** The snapshot's reads on PostgreSQL and MySQL: each on the transaction's own connection. */
function readsOn(
  adapter: DrizzleAdapter,
  tx: TransactionContext
): SnapshotReads {
  return {
    queryStatement: <R>(statement: SQL) => tx.queryStatement<R>(statement),
    queryThatMayFail: <R>(statement: SQL) =>
      adapter.getCapabilities().dialect === "postgresql"
        ? inSavepoint(tx, () => tx.queryStatement<R>(statement))
        : tx.queryStatement<R>(statement),
    getDrizzle: <D>() => tx.getDrizzle<D>(),
    // The catalogue asked on the transaction's connection: asked of the pool, it would be another
    // connection's answer, and on a pool of one it would wait for the connection this holds.
    tableExists: name => adapter.tableExistsThrough(tx, name),
  };
}

/** The savepoint a statement that may fail runs in; one at a time, so one name serves. */
const MAY_FAIL_SAVEPOINT = "nextly_read_that_may_fail";

/** Runs `read` in a savepoint of `tx`, undone where it fails, so the transaction can be read on. */
async function inSavepoint<T>(
  tx: TransactionContext,
  read: () => Promise<T>
): Promise<T> {
  await tx.savepoint?.(MAY_FAIL_SAVEPOINT);
  let result: T;
  try {
    result = await read();
  } catch (error) {
    await tx.rollbackToSavepoint?.(MAY_FAIL_SAVEPOINT);
    throw error;
  }
  await tx.releaseSavepoint?.(MAY_FAIL_SAVEPOINT);
  return result;
}

/**
 * SQLite's snapshot: a deferred transaction on the adapter's one connection, which every read the
 * adapter makes goes through, so the adapter's own methods read inside it. The session holds the
 * connection, so no other transaction of this process begins on it while the read lasts.
 */
function inSqliteReadTransaction<T>(
  adapter: DrizzleAdapter,
  read: (reads: SnapshotReads) => Promise<T>
): Promise<T> {
  return adapter.withSession(async session => {
    await session.execute("BEGIN");
    let result: T;
    try {
      result = await read({
        queryStatement: <R>(statement: SQL) =>
          adapter.queryStatement<R>(statement),
        queryThatMayFail: <R>(statement: SQL) =>
          adapter.queryStatement<R>(statement),
        getDrizzle: <D>() => adapter.getDrizzle<D>(),
        tableExists: name => adapter.tableExists(name),
      });
    } catch (error) {
      // Nothing was written, so ending the transaction undoes nothing; it only lets the read lock go
      // before the failure is reported.
      await session.execute("ROLLBACK");
      throw error;
    }
    await session.execute("COMMIT");
    return result;
  });
}
