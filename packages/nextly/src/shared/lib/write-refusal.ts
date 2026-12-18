/**
 * "Did the database refuse this statement because this login may not write?"
 * — asked once, for every caller.
 *
 * Two kinds of refusal answer it:
 * - for the login's rights: PostgreSQL's `insufficient_privilege` (42501),
 *   and MySQL's table, database and global access refusals, by name and by
 *   number. A login granted only SELECT meets these on an insert, an update,
 *   a delete and a locking read (`SELECT ... FOR UPDATE`).
 * - for a database or transaction that only reads: PostgreSQL's
 *   `read_only_sql_transaction` (25006), MySQL's `--read-only` server
 *   (`ER_OPTION_PREVENTS_STATEMENT`, 1290) and read-only transaction
 *   (`ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION`, 1792), and SQLite's
 *   `SQLITE_READONLY`, a database file opened to read, with its extended
 *   codes (`SQLITE_READONLY_DIRECTORY` for a file in a folder it may not
 *   write, `SQLITE_READONLY_DBMOVED`, and the rest of the family).
 *
 * The error reaches a caller wrapped: the adapter's `DatabaseError` keeps the
 * driver's code, a `NextlyError` keeps it as `logContext.dbCode`, and either
 * may carry the driver's own error as its `cause`. So the whole cause chain is
 * read, to a bound that also guards a chain pointing back at itself.
 *
 * @module shared/lib/write-refusal
 */

/** The codes a database refuses a statement with for the login's rights. */
const RIGHTS_REFUSALS: ReadonlySet<string> = new Set([
  "42501",
  "ER_TABLEACCESS_DENIED_ERROR",
  "ER_DBACCESS_DENIED_ERROR",
  "ER_SPECIFIC_ACCESS_DENIED_ERROR",
  "1142",
  "1044",
  "1227",
]);

/** The codes a database refuses a write with because it, or the transaction, only reads. */
const READ_ONLY_REFUSALS: ReadonlySet<string> = new Set([
  "25006",
  "ER_OPTION_PREVENTS_STATEMENT",
  "1290",
  "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION",
  "1792",
  "SQLITE_READONLY",
]);

/**
 * SQLite's extended read-only codes all share this prefix, so a driver that
 * reports the extended code (better-sqlite3 does) is read as the base one.
 */
const SQLITE_READONLY_EXTENDED = "SQLITE_READONLY_";

/** Whether one error in a chain carries a code `codes` holds. */
function carriesCode(error: object, codes: ReadonlySet<string>): boolean {
  const { code, errno, logContext } = error as {
    code?: unknown;
    errno?: unknown;
    logContext?: { dbCode?: unknown };
  };
  return [code, errno, logContext?.dbCode].some(value => {
    if (typeof value !== "string" && typeof value !== "number") return false;
    const spelled = String(value);
    if (codes.has(spelled)) return true;
    // An extended SQLite read-only code counts wherever the base one does.
    return (
      spelled.startsWith(SQLITE_READONLY_EXTENDED) &&
      codes.has("SQLITE_READONLY")
    );
  });
}

/** Whether `error`, or an error it was raised from, carries a code `codes` holds. */
function chainCarries(error: unknown, codes: ReadonlySet<string>): boolean {
  let at: unknown = error;
  for (
    let depth = 0;
    depth < 8 && typeof at === "object" && at !== null;
    depth++
  ) {
    if (carriesCode(at, codes)) return true;
    at = (at as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Whether `error`, or an error it was raised from, is the database refusing
 * the login a statement for its rights. SQLite has no logins, so nothing it
 * raises is among them.
 */
export function refusedForRights(error: unknown): boolean {
  return chainCarries(error, RIGHTS_REFUSALS);
}

/**
 * Whether `error`, or an error it was raised from, is the database refusing a
 * write because this login may not write: for its rights, or because the
 * database or the transaction only reads.
 */
export function refusedWrite(error: unknown): boolean {
  return refusedForRights(error) || chainCarries(error, READ_ONLY_REFUSALS);
}
