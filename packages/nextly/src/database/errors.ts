import type { SupportedDialect } from "../types/database";

import { POOL_WAIT_TIMEOUT_CODE } from "./pool-wait-code";

// 🌟 Big Picture
// This file is a translator for database errors.
// Databases throw scary codes like "23505" or "SQLITE_BUSY".
// Your code takes those scary codes and says: “Oh, this means duplicate row” or “This means timeout.”
// It wraps them inside a friendly DbError class, with kind, dialect, and message.
// Think of it as a dictionary that turns alien DB codes into human-friendly words ✅.

// 👉 A list of labels that errors can be.
// Example: "deadlock" = “two kids fighting over the same toy, neither lets go.”
// "unique-violation" = “trying to add two kids with the same ID number.”
// "timeout" = “the kid took too long to answer.”
// ✅ This makes your error system easy to understand.
export type DbErrorKind =
  | "deadlock"
  | "serialization-failure"
  // A request waited its bound for a connection and was given none, or for a
  // SQLite database file another process holds. The statement or transaction
  // that waited never ran; work committed before it stays committed.
  | "busy"
  // The database ended a transaction left idle past its bound
  // (`idle_in_transaction_session_timeout`, PostgreSQL's 25P03): the work
  // holding it stopped going on, so nothing of the transaction was kept.
  | "transaction-ended"
  | "timeout"
  | "connection-lost"
  | "unique-violation"
  | "fk-violation"
  | "not-null-violation"
  | "syntax"
  | "constraint"
  | "internal";

//   👉 It’s like a special error wrapper:
// It remembers what kind of DB error it is (unique-violation, timeout, etc).
// Which database it came from (postgresql, mysql, sqlite).
// Any extra info (code, meta, cause).
// ⚠️ Small improvement: this as any).cause = args.cause; is a hack because older TypeScript doesn’t support cause. Maybe in newer TS you can safely use the built-in ErrorOptions.
export class DbError extends Error {
  public readonly kind: DbErrorKind;
  public readonly dialect: SupportedDialect;
  public readonly code?: string | undefined;
  public readonly meta?: Record<string, unknown> | undefined;
  public override readonly cause?: unknown;

  constructor(args: {
    message: string;
    kind: DbErrorKind;
    dialect: SupportedDialect;
    code?: string | undefined;
    meta?: Record<string, unknown> | undefined;
    cause?: unknown;
  }) {
    super(args.message);
    this.name = "DbError";
    this.kind = args.kind;
    this.dialect = args.dialect;
    this.code = args.code;
    this.meta = args.meta;
    // Bypass readonly to assign cause after super(); class fields with
    // useDefineForClassFields (ES2022 default) reset values set by super().
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this as any).cause = args.cause;
  }
}

// 👉 This just checks if something is really a DbError.
// ✅ Helpful for type narrowing.
// ⚠️ But it only checks name and kind. Someone could fake it. If you want stronger safety, you could check instanceof DbError.
export function isDbError(err: unknown): err is DbError {
  // Type-narrow the unknown error to safely access .name and .kind
  // without casting to any.
  if (!err || typeof err !== "object") return false;
  const obj = err as Record<string, unknown>;
  return obj.name === "DbError" && typeof obj.kind === "string";
}

// 👉 This is the main translator:
// If the error is already a DbError, just return it.
// Otherwise:
// Pull out the error code (safeCode).
// Translate that code to a kind (using mapPostgresCodeToKind, etc).
// If code is missing, use heuristics (like checking the message text).
// Handle common Node.js error codes (ECONNRESET, ETIMEDOUT).
// Wrap everything nicely inside a new DbError.
// ✅ Very powerful — now every DB driver’s messy errors become one unified shape.
// ⚠️ Improvement: If code/message is missing, maybe log the raw error for debugging, not just return "internal".
export function toDbError(
  dialect: SupportedDialect,
  error: unknown,
  meta?: Record<string, unknown>
): DbError {
  if (isDbError(error)) return error;
  const code = safeCode(error);
  // Safely extract message from unknown error via type narrowing
  const rawMsg =
    error != null && typeof error === "object" && "message" in error
      ? (error as Record<string, unknown>).message
      : undefined;
  const message = typeof rawMsg === "string" ? rawMsg : "Database error";

  let kind: DbErrorKind = "internal";
  if (isBusyCode(code)) {
    return new DbError({
      message,
      kind: "busy",
      dialect,
      code,
      meta,
      cause: error,
    });
  }
  switch (dialect) {
    case "postgresql":
      kind = mapPostgresCodeToKind(code);
      break;
    case "mysql":
      kind = mapMySqlCodeToKind(code);
      break;
    case "sqlite":
      kind = mapSqliteCodeToKind(code);
      break;
  }

  // Heuristic override: some drivers surface only generic constraint codes but
  // include a discriminative message indicating UNIQUE violations.
  if (
    (dialect === "mysql" || dialect === "sqlite") &&
    (kind === "constraint" || kind === "internal") &&
    isLikelyUniqueViolationMessage(dialect, message)
  ) {
    kind = "unique-violation";
  }

  // SQLite enforces a key's RESTRICT action like a trigger, so a delete it refuses reports
  // SQLITE_CONSTRAINT_TRIGGER, not SQLITE_CONSTRAINT_FOREIGNKEY; its message still names the key.
  if (
    dialect === "sqlite" &&
    kind === "constraint" &&
    message.toLowerCase().includes("foreign key constraint failed")
  ) {
    kind = "fk-violation";
  }

  // Fallbacks based on common Node errors when code is not a DB symbol
  if (kind === "internal" && code) {
    const c = code.toUpperCase();
    if (c === "ECONNRESET" || c.includes("PROTOCOL_CONNECTION_LOST"))
      kind = "connection-lost";
    else if (c === "ETIMEDOUT") kind = "timeout";
  }

  return new DbError({ message, kind, dialect, code, meta, cause: error });
}

// 🔹 safeCode
// 👉 This function digs around the error object and tries every possible place (error.code, error.sqlState, error.errno, etc) to find the DB error code.
// ✅ Good defensive coding.
// ⚠️ Could get messy with weird drivers, but you covered most cases. Nice.
/**
 * The driver's own code for an error, wherever that driver puts it.
 *
 * Exported so callers that must distinguish one failure from another classify
 * by the SAME extraction this module's mapping uses. A second reader would go
 * looking in a different set of properties and disagree on exactly the drivers
 * whose codes are hardest to find.
 */
/**
 * Whether an error is a duplicate-key rejection.
 *
 * Exposed because a plugin inserting into a table with a unique index has to
 * tell "this row already exists" from "the database is broken", and the two
 * arrive as the same thrown object. Derived from the existing SQLSTATE
 * classification rather than by matching driver messages: those differ per
 * driver and per version, and a plugin re-deriving it would be a second
 * implementation of a question this module already answers.
 */
/**
 * The codes a statement fails with when it waited for another transaction's
 * lock past its lock-wait bound and never ran: PostgreSQL's
 * lock_not_available (55P03, `lock_timeout`), and MySQL's
 * ER_LOCK_WAIT_TIMEOUT by number and by name (`innodb_lock_wait_timeout`).
 * No dialect uses any of them for something else, so they are read without
 * one. Busy, as a request that waited for a connection is: the holder was
 * working, and trying again shortly is the remedy.
 */
const LOCK_WAIT_CODES: ReadonlySet<string> = new Set([
  "55P03",
  "1205",
  "ER_LOCK_WAIT_TIMEOUT",
]);

/**
 * Whether a driver code says the database was busy: the adapters' own code
 * for a request that waited out `pool.connectionTimeoutMs`, the same on
 * every dialect; SQLITE_BUSY and its extended codes, another process
 * holding the SQLite file past `busyTimeout`; or a lock wait past its bound
 * (`LOCK_WAIT_CODES`). None depends on the dialect, which is what lets
 * {@link isDatabaseBusy} answer without one, on every path a raw driver
 * error reaches (a Single's write included).
 */
function isBusyCode(code: string | undefined): boolean {
  if (code === undefined) return false;
  const upper = code.toUpperCase();
  return (
    code === POOL_WAIT_TIMEOUT_CODE ||
    upper.startsWith("SQLITE_BUSY") ||
    LOCK_WAIT_CODES.has(upper)
  );
}

/**
 * PostgreSQL's idle_in_transaction_session_timeout (25P03): the database
 * ended a transaction no statement had run on past its idle bound, and
 * rolled it back. Only PostgreSQL has the bound, and no dialect uses the code
 * for something else.
 */
const TRANSACTION_ENDED_CODE = "25P03";

/**
 * Whether an error is the database ending a transaction left idle past its
 * bound, however it arrives: a DbError of kind "transaction-ended", or the
 * raw error an adapter, driver or Drizzle threw. For the boundaries that
 * answer with whatever the work threw, as {@link isDatabaseBusy} is.
 */
export function isTransactionEndedByDatabase(error: unknown): boolean {
  if (isDbError(error)) return error.kind === "transaction-ended";
  return safeCode(error)?.toUpperCase() === TRANSACTION_ENDED_CODE;
}

/**
 * Whether an error is the database being busy, however it arrives: a DbError
 * of kind "busy", or the raw error an adapter or driver threw.
 *
 * For the boundaries that answer a request with whatever its work threw.
 * `withDbErrors` converts only DbErrors, so a raw driver error reaches them
 * unconverted, and without this it would read as an internal fault rather
 * than a request worth retrying.
 */
export function isDatabaseBusy(error: unknown): boolean {
  if (isDbError(error)) return error.kind === "busy";
  return isBusyCode(safeCode(error));
}

/**
 * The kinds a database that could not be reached, or did not answer in time,
 * is given here: as opposed to one that answered with a refusal.
 */
const UNREACHED_KINDS: ReadonlySet<DbErrorKind> = new Set([
  "busy",
  "connection-lost",
  "timeout",
]);

/** Whether a `DbError`'s kind is a database not reached or not answering in time. */
export function isUnreachedDbErrorKind(kind: DbErrorKind): boolean {
  return UNREACHED_KINDS.has(kind);
}

/**
 * A refused connection: the host is up and nothing listens, as a database
 * being restarted or moved answers. No dialect's mapping names it, since it
 * is the network's code rather than the database's.
 */
const CONNECTION_REFUSED = "ECONNREFUSED";

/**
 * Whether a driver's own code says the database could not be reached or did
 * not answer in time: busy, a lost or refused connection, a timeout.
 *
 * For an error that reaches its reader as the driver threw it, with no
 * dialect at hand, such as a read through Drizzle directly. Read through each
 * dialect's mapping above rather than a list of its own, so it never
 * disagrees with what `toDbError` would call the same code; the dialects'
 * codes do not overlap (PostgreSQL's five-character SQLSTATEs, MySQL's
 * numbers and `ER_` names, SQLite's `SQLITE_` names), so reading all three
 * cannot take one dialect's code for another's.
 */
export function isUnreachedDatabaseCode(code: string | undefined): boolean {
  if (code === undefined) return false;
  if (isBusyCode(code) || code.toUpperCase() === CONNECTION_REFUSED) {
    return true;
  }
  return [
    mapPostgresCodeToKind(code),
    mapMySqlCodeToKind(code),
    mapSqliteCodeToKind(code),
  ].some(isUnreachedDbErrorKind);
}

export function isUniqueViolation(
  dialect: SupportedDialect,
  error: unknown
): boolean {
  return toDbError(dialect, error).kind === "unique-violation";
}

export function safeCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  // Cast to Record to defensively probe common DB driver error properties.
  // DB drivers expose non-standard properties (code, sqlState, errno, etc.)
  // so we must use a loose record type to access them safely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = error as Record<string, any>;
  // Prefer string codes; fall back to numeric errno where present
  let c: unknown = e.code ?? e.sqlState ?? e.state ?? e.errno ?? undefined;
  // For Postgres drivers, SQLSTATE can also be at error.constraint / detail; prefer code property if present
  if (!c && typeof e.originalError?.code === "string") c = e.originalError.code;
  if (!c && typeof e.cause?.code === "string") c = e.cause.code;
  if (!c && typeof e.severity === "string" && typeof e.code === "string")
    c = e.code;
  if (typeof c === "number") return String(c);
  if (typeof c === "string" && c.length > 0) return c;
  return undefined;
}

/**
 * PostgreSQL codes outside class 08 that mean the database was not reached,
 * as a lost connection does: admin_shutdown (57P01); too_many_connections
 * (53300), the server had no connection to give; idle_session_timeout
 * (57P05), the server closed a connection held idle past its limit.
 */
const PG_CONNECTION_LOST: ReadonlySet<string> = new Set([
  "57P01",
  "53300",
  "57P05",
]);

function mapPostgresCodeToKind(code?: string): DbErrorKind {
  if (!code) return "internal";
  const c = code.toUpperCase();
  if (c === "40P01") return "deadlock";
  if (c === "40001") return "serialization-failure";
  if (c === "57014") return "timeout"; // query_canceled (often statement_timeout)
  // lock_not_available (55P03) is read before this, as busy (`isBusyCode`).
  // idle_in_transaction_session_timeout ended the session.
  if (c === TRANSACTION_ENDED_CODE) return "transaction-ended";
  if (c === "23505") return "unique-violation";
  if (c === "23503") return "fk-violation";
  if (c === "23502") return "not-null-violation";
  if (c === "42601") return "syntax";
  if (c.startsWith("08") || PG_CONNECTION_LOST.has(c)) return "connection-lost"; // connection exceptions, and the codes above
  if (c.startsWith("23")) return "constraint"; // integrity constraint violation (generic)
  return "internal";
}

/**
 * MySQL's too-many-connections error, by number and by name: the server had
 * no connection to give, so the database was not reached, as PostgreSQL's
 * 53300 is read above.
 */
const MYSQL_TOO_MANY_CONNECTIONS: ReadonlySet<string> = new Set([
  "1040",
  "ER_CON_COUNT_ERROR",
]);

/**
 * MySQL's errors for a value a unique key already holds, by number and by
 * name: ER_DUP_ENTRY, the one a write meets, and the three beside it.
 */
const MYSQL_DUPLICATES: ReadonlySet<string> = new Set([
  "1022",
  "ER_DUP_KEY",
  "1062",
  "ER_DUP_ENTRY",
  "1169",
  "ER_DUP_UNIQUE",
  "1586",
  "ER_DUP_ENTRY_WITH_KEY_NAME",
]);

/**
 * Whether a driver's code says a unique key already holds the value, whatever
 * the dialect: their codes do not overlap (`isUnreachedDatabaseCode`). Read
 * from the mappings here, so it never disagrees with `toDbError`.
 */
export function isUniqueViolationCode(code: string | undefined): boolean {
  return [
    mapPostgresCodeToKind(code),
    mapMySqlCodeToKind(code),
    mapSqliteCodeToKind(code),
  ].includes("unique-violation");
}

function mapMySqlCodeToKind(code?: string): DbErrorKind {
  if (!code) return "internal";
  const c = code.toUpperCase();
  // Numeric variants sometimes come through as strings
  if (c === "1213" || c === "ER_LOCK_DEADLOCK") return "deadlock";
  // innodb_lock_wait_timeout running out (1205) is read before this, as
  // busy (`isBusyCode`).
  if (MYSQL_DUPLICATES.has(c)) return "unique-violation";
  if (c === "23000") return "constraint"; // Integrity constraint violation (generic SQLSTATE)
  if (c === "1064" || c === "ER_PARSE_ERROR") return "syntax";
  if (c === "1452" || c === "ER_NO_REFERENCED_ROW_2") return "fk-violation";
  if (c === "1451" || c === "ER_ROW_IS_REFERENCED_2") return "fk-violation";
  if (c === "ECONNRESET" || c.includes("PROTOCOL_CONNECTION_LOST"))
    return "connection-lost";
  if (MYSQL_TOO_MANY_CONNECTIONS.has(c)) return "connection-lost";
  if (c === "ETIMEDOUT") return "timeout";
  return "internal";
}

function mapSqliteCodeToKind(code?: string): DbErrorKind {
  if (!code) return "internal";
  const c = code.toUpperCase();
  // SQLITE_BUSY is "busy", read before this by `isBusyCode`. SQLITE_LOCKED is
  // a conflict inside this one connection rather than a wait for the file.
  if (c === "SQLITE_LOCKED") return "deadlock";
  if (c === "SQLITE_CONSTRAINT_UNIQUE") return "unique-violation";
  if (c === "SQLITE_CONSTRAINT_PRIMARYKEY") return "unique-violation";
  if (c === "SQLITE_CONSTRAINT_ROWID") return "unique-violation";
  if (c === "SQLITE_CONSTRAINT_FOREIGNKEY") return "fk-violation";
  if (c === "SQLITE_CONSTRAINT_NOTNULL") return "not-null-violation";
  if (c === "SQLITE_INTERRUPT") return "timeout";
  if (c === "SQLITE_ERROR") return "syntax";
  if (c.startsWith("SQLITE_CONSTRAINT")) return "constraint";
  return "internal";
}

function isLikelyUniqueViolationMessage(
  dialect: SupportedDialect,
  message: string
): boolean {
  const m = message.toLowerCase();
  if (dialect === "mysql") {
    // Typical mysql2 messages: "Duplicate entry '...' for key '...'")
    return m.includes("duplicate entry") || m.includes("duplicate key");
  }
  if (dialect === "sqlite") {
    // better-sqlite3: "UNIQUE constraint failed: table.column"
    return m.includes("unique constraint failed");
  }
  return false;
}

// 🎯 Final Kid-Friendly Summary
// Imagine you’re the teacher of three classrooms (Postgres, MySQL, SQLite).
// Sometimes kids yell weird codes like "23505" or "ER_LOCK_DEADLOCK".
// You, the teacher, have a translator book (this file) that says:
// "23505" = “unique violation”
// "1213" = “deadlock”
// "SQLITE_BUSY" = “database is locked”
// Then you write it in a nice report card (DbError) that says:
// Kind: What happened (timeout, deadlock, etc).
// Dialect: Which classroom it came from.
// Message: What the kid actually said.
// This way, no matter which class misbehaves, you always understand it in plain English ✅.
// ⚡ Overall review:
// Extremely good design. You unify 3 different DBs into one clean error shape.
// Defensive coding is strong (safeCode, heuristics).
// Logs would be useful when you fall back to "internal".
// Maybe truncate very large error messages.
