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
 * Also the one path a strict row takes into its change's transaction, a
 * security row (`audit-log-writer`) and a person's activity row
 * (`recordSettingsActivityIn`) alike: the savepoint it is written under
 * (`writeInContextSavepoint`), and the rule that decides whether its failure
 * refuses the change (`strictRowRefusesChange`). Kept here, in a module both
 * writers already import, so the activity recorders a great many writers
 * import load nothing more for it.
 *
 * @module shared/lib/under-savepoint
 */

import { isMissingColumnError } from "../../database/missing-column";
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

/**
 * Whether a strict row's failure refuses the change it records: every
 * failure but a log behind the code (`isMissingColumnError`), which loses the
 * row and keeps the change. The one rule for every strict row, security and
 * activity alike (`recordSettingsActivityIn`).
 */
export function strictRowRefusesChange(err: unknown): boolean {
  return !isMissingColumnError(err);
}

/**
 * MySQL errors after which a transaction with no savepoint may be gone: a
 * deadlock (1213), and a lock wait that timed out (1205), which undoes the
 * whole transaction where the server is set to.
 */
const LOCK_ENDING_ERRNOS: ReadonlySet<number> = new Set([1205, 1213]);

/**
 * Whether `error`, or an error it was caused by, carries one of `errnos`, or
 * names a lost connection where `codes` are asked about too. Drizzle wraps
 * the driver's error, and the driver's carries the number.
 */
export function mysqlErrorIn(
  error: unknown,
  errnos: ReadonlySet<number>,
  codes: ReadonlySet<string> = new Set()
): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const { errno, code, cause } = current as {
      errno?: unknown;
      code?: unknown;
      cause?: unknown;
    };
    if (typeof errno === "number" && errnos.has(errno)) return true;
    if (typeof code === "string" && codes.has(code)) return true;
    current = cause;
  }
  return false;
}

/**
 * Run `write` under a savepoint of the transaction context `context`, or
 * plainly where it takes none. Without one, a deadlock or a lock wait the
 * server gave up on may have ended the whole transaction, which no savepoint
 * can tell: such a failure is marked one the change cannot be kept through,
 * so nothing commits what is left of it.
 *
 * The one way a strict row joins its change's transaction context, under a
 * savepoint named by `prefix`.
 */
export async function writeInContextSavepoint<R>(
  context: SavepointHolder,
  write: () => Promise<R>,
  prefix = "nextly_audit_row"
): Promise<R> {
  try {
    return await underSavepoint(context, write, prefix);
  } catch (error) {
    if (!takesSavepoints(context) && mysqlErrorIn(error, LOCK_ENDING_ERRNOS)) {
      throw markWriteIntegrityFailure(error);
    }
    throw error;
  }
}
