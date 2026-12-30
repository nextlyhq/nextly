/**
 * What a database refused of its own accord, as the answer it deserves.
 *
 * @module errors/refused-by-database
 */
import { toDbError } from "../database/errors";
import type { SupportedDialect } from "../types/database";

import { NextlyError } from "./nextly-error";

/**
 * The typed error for a failure the database raised for a reason of its own: a value taken, a
 * constraint, a deadlock to run again, a statement that timed out. The one question a service asks
 * of a raw failure whose answer it builds itself.
 *
 * These answers say that nothing was stored, and some ask to send the change again, so they are
 * given only where that is certain. Undefined, for the caller's own internal error, where
 * - the write had committed (`written`): the refusal is of a statement after it;
 * - the connection was lost: the database may have committed before its answer went missing;
 * - the failure is no refusal of the database's, or is typed already.
 */
export function refusedByDatabase(
  error: unknown,
  dialect: SupportedDialect,
  { written = false }: { written?: boolean } = {}
): NextlyError | undefined {
  if (written || NextlyError.is(error)) return undefined;
  const failure = toDbError(dialect, error);
  if (failure.kind === "connection-lost" || failure.code === "ETIMEDOUT") {
    return undefined;
  }
  const mapped = NextlyError.fromDatabaseError(failure);
  return mapped.code === "INTERNAL_ERROR" ? undefined : mapped;
}
