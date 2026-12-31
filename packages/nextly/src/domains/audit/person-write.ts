/**
 * Running a record's write in the transaction its decision needs, for every
 * writer whose rows can name a plugin-defined person: the audit log and the
 * email delivery log.
 *
 * One routine for both, because the rule is one rule. A write that decides
 * from a lock is only worth anything inside a transaction; on SQLite the
 * adapter's transaction is what queues it behind another request's open one;
 * and a write naming a person made in a plugin transaction's flow joins that
 * transaction contained, taking turns with a deletion report made there, so
 * neither waits on the other's lock and neither writes beside the other.
 *
 * @module domains/audit/person-write
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { pluginTransactionInFlow } from "../../plugins/database/plugin-transaction-in-flow";
import { linkedTransaction } from "../../plugins/database/plugin-transaction-link";
import {
  serializeOnSqlite,
  type SerializingAdapter,
} from "../../shared/lib/run-adapter-transaction";

import { holdsDeletionLock } from "./principal-digest";

/** A database handle that can open a transaction over the same surface. */
interface TransactionalDb<Db> {
  transaction<T>(work: (tx: Db) => Promise<T>): Promise<T>;
}

/**
 * Run `write` in the transaction its decision needs.
 *
 * - **A write naming a person in a plugin transaction's flow**: contained in
 *   that transaction (`runContained`) on every dialect, whether or not it
 *   holds the deleted-people lock yet. A person's deletion report made there
 *   takes its turn on the same queue (`reportPrincipalDeleted`), so whichever
 *   starts first finishes before the other writes: a record that goes first
 *   is erased by the report, and one that goes second reads the person as
 *   deleted. Left to the adapter, the write would join the plugin's
 *   transaction on its connection untracked, and could read the list before
 *   the report and insert after it. Contained, a failure is rolled back to
 *   its own savepoint: both writers record fail-safe and carry on past one,
 *   and on PostgreSQL a failed statement left in the plugin's transaction
 *   would abort it under the report. A row joined to a caller's transaction
 *   is contained only once the plugin's transaction holds the lock, and
 *   stays in its caller's transaction otherwise (`flowTransactionFor`).
 * - **SQLite**: through the adapter's transaction, which queues it behind
 *   another request's open transaction rather than letting it run inside one,
 *   whose rollback would undo it, and whose `BEGIN IMMEDIATE` holds the write
 *   lock across the decision and the write. Inside the caller's own
 *   transaction it nests there.
 * - **A write naming a person, or one taking another lock**: in a transaction
 *   of its own, which holds the lock until it commits.
 * - Otherwise directly.
 *
 * @param needs.joinsCaller - `db` is a transaction the caller handed over,
 *   rather than the adapter's pool.
 * @param operation - What a refused linked transaction names.
 */
export async function runLockedWrite<Db, R>(
  adapter: SerializingAdapter,
  db: unknown,
  dialect: SupportedDialect,
  write: (executor: Db) => Promise<R>,
  needs: { namesPerson: boolean; needsLock: boolean; joinsCaller?: boolean },
  operation: string
): Promise<R> {
  const plugin = needs.namesPerson
    ? flowTransactionFor(dialect, needs.joinsCaller === true)
    : undefined;
  if (plugin) {
    return linkedTransaction(plugin, operation).runContained(tx =>
      write(tx.getDrizzle<Db>())
    );
  }
  if (dialect === "sqlite") {
    return serializeOnSqlite(adapter, () => write(db as Db));
  }
  if (needs.namesPerson || needs.needsLock) {
    return (db as TransactionalDb<Db>).transaction(tx => write(tx));
  }
  return write(db as Db);
}

/**
 * The plugin transaction a write naming a person runs contained in, if any:
 * the one the calling flow is inside. A write joined to a caller's own
 * transaction keeps the rule it had before every such write was contained:
 * in the plugin's transaction only once that holds the deleted-people lock,
 * never on SQLite, and a row whose transaction is not the plugin's is
 * refused first where the lock is held (`refuseRowLeavingItsTransaction`).
 * Nothing in Nextly joins a row naming a person to a caller's transaction,
 * and a plugin's audit rows are written unjoined.
 */
function flowTransactionFor(
  dialect: SupportedDialect,
  joinsCaller: boolean
): object | undefined {
  const handle = pluginTransactionInFlow();
  if (handle === undefined || !joinsCaller) return handle;
  if (dialect === "sqlite") return undefined;
  return holdsDeletionLock(handle) ? handle : undefined;
}
