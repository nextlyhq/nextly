/**
 * A part of a transaction that can be undone alone: a savepoint, where the
 * transaction takes them.
 *
 * The one way a write here is wrapped so its failure rolls back only itself
 * and the transaction carries on. It is the transaction context's own
 * `savepoint`, never a nested `transaction()` of the adapter, which on
 * PostgreSQL and MySQL takes another connection; and the context records each
 * rollback to one, so what was written under it reads as undone
 * (`transactionInFlow().madeHereUndone()`).
 *
 * @module shared/lib/under-savepoint
 */

import { markWriteIntegrityFailure } from "../write-integrity";

/** The savepoint methods of a transaction context, where it has them. */
export interface SavepointHolder {
  savepoint?(name: string): Promise<void>;
  rollbackToSavepoint?(name: string): Promise<void>;
  releaseSavepoint?(name: string): Promise<void>;
}

let savepointSequence = 0;

/** A savepoint name no other part of this process uses, under `prefix`. */
export function nextSavepointName(prefix: string): string {
  savepointSequence += 1;
  return `${prefix}_${savepointSequence}`;
}

/**
 * Whether `db` takes savepoints, so {@link underSavepoint} can undo its work
 * alone. Where it does not (TiDB), nothing but the whole transaction undoes a
 * part of it.
 */
export function takesSavepoints<D extends SavepointHolder>(
  db: D
): db is D & Required<SavepointHolder> {
  return !(!db.savepoint || !db.rollbackToSavepoint || !db.releaseSavepoint);
}

/**
 * Run `work` inside a savepoint where the transaction has them, so a failure
 * rolls back only `work` and the transaction carries on; without them, run it
 * plainly. A failure of `work` is rethrown as it was; one the savepoint could
 * not be rolled back from is marked a write-integrity failure, since the
 * transaction it was in is gone and must abort.
 */
export async function underSavepoint<T>(
  db: SavepointHolder,
  work: () => Promise<T>,
  prefix = "nextly_version_insert"
): Promise<T> {
  if (!takesSavepoints(db)) return work();
  const name = nextSavepointName(prefix);
  await db.savepoint(name);
  try {
    const result = await work();
    await db.releaseSavepoint(name);
    return result;
  } catch (err) {
    try {
      await db.rollbackToSavepoint(name);
      await db.releaseSavepoint(name);
    } catch {
      // The savepoint is gone with the transaction it was in (MySQL rolls the whole transaction
      // back on a deadlock), so nothing of it can be kept: the failure aborts the transaction.
      throw markWriteIntegrityFailure(err);
    }
    throw err;
  }
}
