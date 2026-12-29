/**
 * "Was this failure a duplicate key?" — asked once, for every caller.
 *
 * A unique violation reaches application code in several different shapes
 * depending on where it is caught, and each layer respells it:
 *
 * | where it is caught | what it looks like |
 * | --- | --- |
 * | inside a transaction callback | the RAW driver error, with the driver's own code |
 * | after the adapter wraps it | `DatabaseError`, `kind: "unique_violation"` (underscore) |
 * | at the nextly service boundary | `DbError`, `kind: "unique-violation"` (hyphen) |
 *
 * The two `kind` spellings are different enums, not a typo.
 *
 * It also arrives NESTED. A failed query is an adapter `DatabaseError` wrapping
 * a `DrizzleQueryError` wrapping the driver's error, so the only object
 * carrying `SQLITE_CONSTRAINT_UNIQUE` sits at depth TWO. A one-level check
 * answers `false` for an ordinary duplicate key — measured, and the reason this
 * walk is depth-bounded rather than shallow.
 *
 * ## Why this lives in `shared/lib` rather than in a domain
 *
 * It began in `domains/versions/version-conflict`, which is where its first
 * caller was. The job queue is the second, and `domains/jobs` has nothing to do
 * with versions — importing one from the other would add a dependency edge that
 * describes history rather than meaning. `canonicalJson` moved here for exactly
 * this reason when it gained a second consumer. `version-conflict` re-exports
 * it, so its own callers are unchanged.
 *
 * @module shared/lib/unique-violation
 */

import { isDbError, isUniqueViolationCode } from "../../database/errors";
import { NextlyError } from "../../errors/nextly-error";

/** One error object, in any of the three shapes described above. */
function isUniqueViolationShape(err: unknown): boolean {
  // Fully-normalized nextly DbError (service-layer boundary).
  if (isDbError(err) && err.kind === "unique-violation") return true;
  if (typeof err !== "object" || err === null) return false;
  const { code, errno, kind } = err as Record<
    "code" | "errno" | "kind",
    unknown
  >;
  // Adapter-layer DatabaseError: distinct name, underscore kind.
  if (kind === "unique_violation") return true;
  // The driver's own code, by name or, as MySQL also gives it, by number.
  return [code, errno].some(
    each =>
      (typeof each === "string" || typeof each === "number") &&
      isUniqueViolationCode(String(each))
  );
}

/**
 * True when `err`, or anything in its `cause` chain, is a unique-constraint
 * violation.
 *
 * The depth bound also guards a cyclic chain: an error whose `cause` points
 * back at itself would otherwise hang the check.
 */
export function isUniqueViolation(err: unknown): boolean {
  let cursor: unknown = err;
  for (let depth = 0; depth < 10 && cursor != null; depth++) {
    if (isUniqueViolationShape(cursor)) return true;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Whether `error` itself says the thing is there already: core's own
 * `DUPLICATE` refusal, or the database's refusal of the write. Read from the
 * codes, never from the words, which change with the server's language and
 * version.
 *
 * Unlike {@link isUniqueViolation} it does not look through another failure:
 * an error that merely wraps a duplicate is a fault of its own, and a caller
 * that goes on as if the thing were there would hide it. Drizzle's query
 * error is looked through, since it only carries the driver's.
 */
export function isDuplicate(error: unknown): boolean {
  if (NextlyError.is(error)) return error.code === "DUPLICATE";
  return isUniqueViolationShape(
    error instanceof Error && error.name === "DrizzleQueryError"
      ? error.cause
      : error
  );
}
