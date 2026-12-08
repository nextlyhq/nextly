/**
 * How a strict row joins its change's transaction, and when its failure
 * refuses the change: the one path every strict row takes, a security row
 * (`audit-log-writer`) and a person's activity row
 * (`recordSettingsActivityIn`) alike.
 *
 * In a module of its own, importing nothing heavy, so the activity
 * recorders a great many writers import do not pull the security writer in
 * behind these two functions.
 *
 * @module domains/audit/strict-row
 */

import { isMissingColumnError } from "../../database/missing-column";
import {
  takesSavepoints,
  underSavepoint,
  type SavepointHolder,
} from "../../shared/lib/under-savepoint";
import { markWriteIntegrityFailure } from "../../shared/write-integrity";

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
