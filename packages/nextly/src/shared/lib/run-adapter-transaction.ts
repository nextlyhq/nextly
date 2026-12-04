/**
 * Running async work in the database adapter's own transaction.
 *
 * On SQLite every async transaction has to go through the adapter: Drizzle's
 * better-sqlite3 transaction refuses a callback that returns a promise. The
 * adapter classifies whatever escapes its transaction that is not already an
 * application error, so a caller's own error — a plugin's refusal class, a
 * driver error from its own query — arrived as a generic `DatabaseError`,
 * while on PostgreSQL and MySQL Drizzle's transaction hands back exactly what
 * the work threw.
 *
 * @module shared/lib/run-adapter-transaction
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { getNextlyLogger } from "../../observability/logger";

/**
 * The owner of the in-transaction handler running in this flow, if any, as
 * the development warning for an outbound call from one reads it
 * (`hooks/in-transaction-outbound`, which sets it around each handler).
 *
 * Kept here, beside the after-commit seam that leaves it behind, rather than
 * with the warning: every service already loads this module, and the warning
 * is loaded only with the in-transaction phase.
 *
 * @internal
 */
export const runningHandler = new AsyncLocalStorage<string>();

/**
 * Run `work` as no in-transaction handler: for an effect a handler held until
 * its transaction commits, which runs once, after the commit, and so is not
 * the handler's call to warn about.
 */
export function outsideHandler<T>(work: () => T): T {
  return runningHandler.exit(work);
}

/**
 * The adapter's transaction runner, bound to its adapter. `Tx` is the handle
 * it hands the work, where it hands one.
 */
export type AdapterTransactionRunner<Tx = void> = <R>(
  work: (tx: Tx) => Promise<R>
) => Promise<R>;

/**
 * Run `work` in `transaction`, and reject with the work's own error when it
 * throws.
 *
 * The transaction still rolls back on that error. A failure that is the
 * transaction's own — a `COMMIT` that fails after the work resolved — is the
 * adapter's to report, and rethrown as the adapter raised it.
 */
export async function runAdapterTransaction<T, Tx = void>(
  transaction: AdapterTransactionRunner<Tx>,
  work: (tx: Tx) => Promise<T>
): Promise<T> {
  let failure: { error: unknown } | undefined;
  try {
    return await transaction(async tx => {
      try {
        return await work(tx);
      } catch (error) {
        failure = { error };
        throw error;
      }
    });
  } catch (error) {
    throw failure ? failure.error : error;
  }
}

/** The adapter surface {@link serializeOnSqlite} needs. */
export interface SerializingAdapter {
  getCapabilities(): { dialect: string };
  transaction<R>(work: () => Promise<R>): Promise<R>;
}

/**
 * Run a write that must not be undone by another request's rollback.
 *
 * On SQLite every request shares the one connection, so a plain statement
 * issued while another request's transaction is open runs inside that
 * transaction, and its rollback undoes it: a deleted refresh row comes back,
 * a failed-attempt count returns to zero. Run through the adapter's own
 * transaction, the write queues behind the open one instead, and commits on
 * its own. A call already inside a transaction this request opened nests in
 * it as a savepoint, and stands or falls with it, as it should.
 *
 * PostgreSQL and MySQL give each statement a pooled connection of its own,
 * where another transaction cannot reach it, so there `work` runs directly.
 */
export function serializeOnSqlite<T>(
  adapter: SerializingAdapter,
  work: () => Promise<T>
): Promise<T> {
  if (adapter.getCapabilities().dialect !== "sqlite") return work();
  return runAdapterTransaction(run => adapter.transaction(() => run()), work);
}

/** The adapter surface {@link afterCommit} needs. */
export interface AfterCommitAdapter {
  afterCommit(
    effect: () => unknown,
    onDeferredFailure?: (error: unknown) => void
  ): Promise<void>;
}

/**
 * Run what a write does outside the database — an event, an after-hook, a
 * cache flush, a webhook drain — once that write is durable.
 *
 * Call it after the service's own transaction has resolved. Outside any other
 * transaction that one has committed, so `effect` runs now and its failure
 * reaches the caller as before. Called inside an enclosing transaction (a
 * plugin's `ctx.db.transaction`, another service's), on any dialect, the
 * service's transaction joined it, and the enclosing transaction can still
 * roll the change back: `effect` then waits for the outermost commit, never
 * runs for a change that was rolled back, and a failure after that commit is
 * logged rather than thrown, since the caller has long had its answer.
 */
export function afterCommit(
  adapter: AfterCommitAdapter,
  effect: () => unknown
): Promise<void> {
  return adapterAfterCommit(adapter, effect, error => {
    getNextlyLogger().error({
      kind: "after-commit-effect-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Hold `effect` with the adapter's own `afterCommit`, as it is, failures
 * included: the one way core hands the adapter an effect, for a caller that
 * reports a failure its own way (or leaves it to the adapter's log).
 *
 * The adapter runs a held effect in the async context it was registered
 * from, so it keeps who is asking and a request's scope. An effect registered
 * from an in-transaction handler (an after hook of a write the handler made,
 * an event it emitted) would also keep that handler as the owner of any
 * outbound call it makes, and the development warning would name the
 * handler's plugin for a call made once, after the commit. So the effect runs
 * outside the handler's scope, and that store alone is left behind.
 */
export function adapterAfterCommit(
  adapter: AfterCommitAdapter,
  effect: () => unknown,
  onDeferredFailure?: (error: unknown) => void
): Promise<void> {
  return adapter.afterCommit(() => outsideHandler(effect), onDeferredFailure);
}
