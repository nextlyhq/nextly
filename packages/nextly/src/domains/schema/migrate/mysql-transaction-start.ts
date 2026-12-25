/**
 * Opening a MySQL transaction by a statement of one's own, at the level the adapter opens its own
 * transactions at.
 *
 * The adapter sends a one-shot `SET TRANSACTION ISOLATION LEVEL` before each transaction it opens
 * (READ COMMITTED, unless the site or the server keeps REPEATABLE READ), and that statement applies
 * to the next transaction alone. A transaction opened by a bare `START TRANSACTION` afterwards, as
 * a migration unit's is again after a schema statement's implicit commit, would run at the
 * session's own level instead, InnoDB's REPEATABLE READ, so its plain reads would answer from a
 * snapshot where the rest of the unit's read committed data.
 *
 * @module domains/schema/migrate/mysql-transaction-start
 */
import type { TransactionIsolationLevel } from "@nextlyhq/adapter-drizzle/types";

/**
 * Opens a MySQL transaction through `send`: the level the adapter reports
 * (`getCapabilities().transactionIsolation.level`) first, as a one-shot `SET TRANSACTION`, then
 * `START TRANSACTION`. With no level reported (an adapter that reports none, or one that sets none
 * because the server's sessions start with autocommit off), the bare `START TRANSACTION` alone.
 *
 * Only where no transaction is open on the connection, after a `COMMIT` or a statement's implicit
 * one: MySQL refuses `SET TRANSACTION` inside an open transaction (error 1568).
 *
 * @param level - The level the adapter reports, or undefined
 * @param send - Sends one statement on the connection the transaction is for
 */
export async function startMysqlTransaction(
  level: TransactionIsolationLevel | undefined,
  send: (statement: string) => Promise<unknown>
): Promise<void> {
  // MySQL spells each level as `TransactionIsolationLevel` does, in capitals.
  if (level !== undefined) {
    await send(`SET TRANSACTION ISOLATION LEVEL ${level.toUpperCase()}`);
  }
  await send("START TRANSACTION");
}
