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
 * constraint, a deadlock to run again, a statement that timed out. Undefined for any other failure,
 * and for an error already typed. The one question a service asks of a raw failure whose answer it
 * builds itself; an entry's save asks the same mapping (`errorToServiceResult`).
 */
export function refusedByDatabase(
  error: unknown,
  dialect: SupportedDialect
): NextlyError | undefined {
  if (NextlyError.is(error)) return undefined;
  const mapped = NextlyError.fromDatabaseError(toDbError(dialect, error));
  return mapped.code === "INTERNAL_ERROR" ? undefined : mapped;
}
