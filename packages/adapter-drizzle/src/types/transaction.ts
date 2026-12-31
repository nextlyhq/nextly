/**
 * Transaction type definitions for database operations.
 *
 * @packageDocumentation
 */

import type { AnyRelations, SQL } from "drizzle-orm";

import type { SqlParam } from "./core";
import type {
  SelectOptions,
  InsertOptions,
  UpdateOptions,
  DeleteOptions,
  UpsertOptions,
} from "./crud";
import type { WhereClause } from "./query";

/**
 * Transaction isolation levels.
 *
 * @remarks
 * Controls the visibility of changes between concurrent transactions.
 * Not all levels are supported by all databases:
 * - PostgreSQL: All levels supported
 * - MySQL: All levels supported
 * - SQLite: Serializable only (default)
 *
 * @public
 */
export type TransactionIsolationLevel =
  | "read uncommitted"
  | "read committed"
  | "repeatable read"
  | "serializable";

/**
 * Options for transaction execution.
 *
 * @remarks
 * Configures transaction behavior including isolation level, read-only mode,
 * timeouts, and retry logic.
 *
 * @public
 */
export interface TransactionOptions {
  /** Transaction isolation level */
  isolationLevel?: TransactionIsolationLevel;

  /** Read-only transaction (optimization hint) */
  readOnly?: boolean;

  /** Per-transaction statement timeout in milliseconds */
  timeoutMs?: number;

  /** Number of retry attempts on serialization failures (default: 0) */
  retryCount?: number;

  /** Delay between retry attempts in milliseconds (default: 100) */
  retryDelayMs?: number;

  /**
   * Whether the error that ended an attempt is worth another attempt, within
   * `retryCount`. Asked first, of every error, application errors included,
   * so a caller can retry a conflict of its own, such as a version conflict,
   * that would otherwise reach it unretried. When it answers false, a
   * dialect still retries its own serialization failures and deadlocks.
   * Asked of an outermost transaction only: a call joined to an open
   * transaction is never retried itself.
   *
   * @experimental
   */
  retryWhen?: (error: unknown) => boolean;

  /**
   * MySQL only: run the transaction in strict mode, so a statement that would
   * cut a string to its column's length or clamp a number to its range fails
   * rather than applying with a warning. The session's own mode is restored
   * before the connection returns to the pool. PostgreSQL and SQLite ignore
   * it: PostgreSQL refuses such values already, and SQLite enforces no
   * declared length.
   */
  strictSqlMode?: boolean;
}

/**
 * Server-side bounds on the transactions opened inside
 * `withTransactionBounds`, for work that may run on after the process stops
 * running it: a serverless platform freezes a function once its response is
 * sent, and a transaction background work had open then would otherwise stay
 * open, idle, holding its locks, until the function runs again.
 *
 * PostgreSQL applies both to each outermost transaction it opens in the
 * scope (`SET LOCAL lock_timeout` and `idle_in_transaction_session_timeout`).
 * MySQL applies `lockWaitMs` (`innodb_lock_wait_timeout`, in whole seconds,
 * put back when the transaction ends). SQLite runs the transactions as before.
 *
 * Each is a whole number of milliseconds; 0 turns that bound off for the
 * scope. PostgreSQL then sets it to 0 for the transaction, which also lifts a
 * timeout the database role sets; MySQL leaves the session's own setting.
 *
 * @experimental
 */
export interface TransactionBounds {
  /**
   * How long a statement waits for a lock another transaction holds before
   * it fails, in milliseconds.
   */
  lockWaitMs?: number;
  /**
   * How long the transaction may stay open with no statement running before
   * the server ends its session, rolling it back and releasing its locks, in
   * milliseconds. The transaction's next statement then fails.
   */
  idleMs?: number;
}

/**
 * Options for a session run outside a transaction (`withSession`).
 *
 * @public
 */
export interface SessionOptions {
  /**
   * MySQL only: run the session in strict mode, as `TransactionOptions`'s
   * option of the same name does for a transaction, and restore the
   * session's own mode before the connection returns to the pool.
   * PostgreSQL and SQLite ignore it.
   */
  strictSqlMode?: boolean;
}

/**
 * Statements run one after another outside a transaction, each committing as
 * it runs, on the connection `withSession` holds for them.
 *
 * @public
 */
export interface StatementSession {
  /** Runs one statement and returns its rows. */
  execute<T = unknown>(sql: string, params?: SqlParam[]): Promise<T[]>;
}

/**
 * The open transaction a call is made inside, as
 * `DrizzleAdapter.transactionInFlow` answers it: something to key what the
 * transaction alone may reuse, and whether what the call's part of it did
 * has since been undone.
 *
 * @experimental
 */
export interface TransactionInFlow {
  /**
   * Stands for the transaction: the same object for every call made inside
   * it, from any part joined to it, and a new one for each attempt and each
   * transaction. Held by nothing once the transaction has ended, so a
   * `WeakMap` keyed by it lets go of what it holds.
   */
  readonly transaction: object;
  /**
   * Whether any part of the transaction has rolled back to its savepoint
   * since this was asked: what was read before may describe a write the
   * rollback took away, whichever part wrote it and whichever read it.
   */
  undone(): boolean;
  /**
   * Whether a write made where this was asked has since been undone: the
   * part of the transaction it was made in, or a part that part runs
   * inside, rolled back to its savepoint, or the transaction's context
   * rolled back to a savepoint it set before this was asked
   * (`rollbackToSavepoint`). A rollback of a part the write was not in, or
   * to a savepoint set after it, leaves it standing, unlike {@link undone}.
   * Where that cannot be told, it answers true: asked from a part that has
   * closed (its context's writes land in whatever part is open then), asked
   * while a part it does not run in is open on the connection (its writes land
   * inside that part), or after a rollback to a savepoint the transaction has
   * no record of. A
   * caller relying on it errs toward a write undone, never toward one kept.
   * Take this `transactionInFlow()` once the write is made: a savepoint set
   * before that call counts as holding the write. Retry attempts are told apart by `transaction`
   * already.
   */
  madeHereUndone(): boolean;
  /**
   * Whether `executor` runs on this transaction's connection: a Drizzle
   * handle a context of this transaction built. A handle on the pool, or on
   * another transaction, answers false.
   */
  runsOn(executor: unknown): boolean;
}

/**
 * Transaction context for executing operations within a transaction.
 *
 * @remarks
 * All operations executed through this context are part of the same
 * database transaction. The transaction is automatically committed on
 * success or rolled back on error.
 *
 * Savepoint methods are optional and only available on databases that
 * support them (PostgreSQL, SQLite).
 *
 * @public
 */
export interface TransactionContext {
  /**
   * Execute raw SQL within the transaction.
   *
   * @param sql - SQL statement to execute
   * @param params - Optional parameters for the statement
   * @returns Array of result rows
   */
  execute<T = unknown>(sql: string, params?: SqlParam[]): Promise<T[]>;

  /**
   * An instance bound to the SAME transaction client with the relational
   * query API (`db.query.*`) enabled — the transaction's counterpart of
   * `getDrizzle(relations)`.
   *
   * The `getDrizzle()` instance has an empty `query` namespace, so a
   * relational read inside the transaction needs this one; the pooled
   * `getDrizzle(relations)` would read on a different connection and miss the
   * transaction's uncommitted writes. Memoized per relations object, as
   * `getDrizzle` is, so repeated calls with an unchanged config share one
   * instance.
   *
   * @param relations - drizzle v1 relations config (defineRelations output)
   */
  drizzleWithRelations<T = unknown>(relations: AnyRelations): T;

  /**
   * Run a Drizzle-built statement within the transaction, for its effect.
   *
   * @remarks
   * The typed CRUD methods below resolve their table through the schema
   * registry and reject any name it does not declare. That leaves no way to
   * write to a table addressed under a name the ORM does not know — a table
   * mid-rename, most of all — other than assembling SQL by hand, which also
   * means hand-picking each driver's placeholder syntax.
   *
   * This accepts Drizzle's `sql` template instead, so identifier quoting and
   * parameter binding are generated for the dialect in use. Implemented per
   * adapter because the underlying call is not uniform: node-postgres and
   * mysql2 expose `execute`, while better-sqlite3 needs `run` and throws on a
   * statement that returns no rows.
   *
   * Returns nothing: this is for statements run to change data, not to read it.
   *
   * @param statement - Drizzle `sql` template to run
   */
  runStatement(statement: SQL): Promise<void>;

  /**
   * Run a Drizzle-built statement within the transaction and return its rows.
   *
   * @remarks
   * The reading half of `runStatement`, for the same reason: a table the schema
   * registry does not declare cannot be reached through the typed CRUD methods,
   * which reject the name outright. Implemented per adapter because the drivers
   * disagree about both the call and the result — node-postgres answers
   * `{ rows }`, mysql2 a `[rows, fields]` tuple, and better-sqlite3 needs `all`.
   *
   * @param statement - Drizzle `sql` template to run
   * @returns Rows the statement produced
   */
  queryStatement<T = Record<string, unknown>>(statement: SQL): Promise<T[]>;

  /**
   * Take an exclusive lock on a single row for the rest of this transaction.
   *
   * @remarks
   * For read-modify-write sequences that must not interleave: without a lock
   * another transaction can commit between the read and the write, leaving the
   * caller's view of the prior state inconsistent with what its own write
   * applied on top of.
   *
   * No-ops on dialects without row-level locking. SQLite is the case that
   * matters and needs nothing — its transactions open with `BEGIN IMMEDIATE`,
   * which already serializes writers.
   *
   * @param table - Table name
   * @param id - Primary-key value of the row to lock
   */
  lockRow(table: string, id: SqlParam): Promise<void>;

  /**
   * Insert a single record.
   *
   * @param table - Table name
   * @param data - Record data to insert
   * @param options - Insert options
   * @returns Inserted record (with RETURNING columns if specified)
   */
  insert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options?: InsertOptions
  ): Promise<T>;

  /**
   * Insert multiple records.
   *
   * @param table - Table name
   * @param data - Array of records to insert
   * @param options - Insert options
   * @returns Inserted records (with RETURNING columns if specified)
   */
  insertMany<T = unknown>(
    table: string,
    data: Record<string, unknown>[],
    options?: InsertOptions
  ): Promise<T[]>;

  /**
   * Select multiple records.
   *
   * @param table - Table name
   * @param options - Select options (filtering, sorting, etc.)
   * @returns Array of matching records
   */
  select<T = unknown>(table: string, options?: SelectOptions): Promise<T[]>;

  /**
   * Select a single record.
   *
   * @param table - Table name
   * @param options - Select options (filtering, sorting, etc.)
   * @returns First matching record or null
   */
  selectOne<T = unknown>(
    table: string,
    options?: SelectOptions
  ): Promise<T | null>;

  /**
   * Update records.
   *
   * @remarks
   * Built by the adapter rather than by the Drizzle query builder, as `insert`
   * is: the statement writes the columns the PHYSICAL table has, where the
   * pooled `update` writes the ones the runtime model declares. A column the
   * model declares binds through its own encoder, exactly as the query builder
   * binds it; one it does not declare binds the way this adapter's
   * transactional insert binds every value; a key naming no column on the
   * table is a database error rather than a silent drop. A key whose value is
   * `undefined` is not written, `null` is, and an update naming nothing to
   * write is refused.
   *
   * When `options.returning` asks for rows, they come from a read on this
   * transaction, decoded as every read is — the model's view of the row,
   * whatever columns were named. On PostgreSQL and SQLite that read is by the
   * identities the statement reported through RETURNING, so it is exactly the
   * rows this update changed. MySQL has no RETURNING, so there the read
   * re-runs `where`, as it always has on that dialect: an update whose own
   * write falsifies its `where` reads back nothing, and a row another
   * transaction adds under the predicate meanwhile is included. A fenced
   * compare-and-set wants `updateCount` on every dialect.
   *
   * @param table - Table name
   * @param data - Data to update, keyed by SQL column name; Drizzle property
   *   names are accepted as well
   * @param where - Conditions for records to update
   * @param options - Update options
   * @returns The updated rows when `returning` asked for them, else `[]`
   */
  update<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause,
    options?: UpdateOptions
  ): Promise<T[]>;

  /**
   * Update records and report how many rows the statement affected.
   *
   * @remarks
   * The transactional half of the adapter's `updateCount`, and the only way to
   * perform a fenced compare-and-set inside a transaction. `update` cannot
   * answer this: without `returning` it discards the driver's count, and WITH
   * `returning` on a dialect that lacks RETURNING it re-SELECTs using the same
   * WHERE — so a conditional update whose own write falsifies its predicate
   * reads back zero rows, and a write that landed reports as unmatched.
   *
   * 🔴 Inherits the adapter's MySQL caveat: MySQL counts CHANGED rows rather
   * than matched ones, so a caller using this as a compare-and-set must write
   * at least one column the update always moves — a state transition, a version
   * bump, a timestamp of sufficient resolution. Postgres (`rowCount`) and
   * SQLite (`changes`) count matched rows and do not need the precaution, which
   * is exactly why it cannot be dropped: the dialect where the distinction
   * exists is the one with no RETURNING to fall back on.
   *
   * @param table - Table name
   * @param data - Column values to write
   * @param where - Conditions the update must match
   * @returns Number of rows the statement affected
   */
  updateCount(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<number>;

  /**
   * Delete records.
   *
   * @param table - Table name
   * @param where - Conditions for records to delete
   * @param options - Delete options
   * @returns Number of deleted records
   */
  delete(
    table: string,
    where: WhereClause,
    options?: DeleteOptions
  ): Promise<number>;

  /**
   * Upsert a record (INSERT or UPDATE).
   *
   * @param table - Table name
   * @param data - Record data
   * @param options - Upsert options (must specify conflict columns)
   * @returns Upserted record (with RETURNING columns if specified)
   */
  upsert<T = unknown>(
    table: string,
    data: Record<string, unknown>,
    options: UpsertOptions
  ): Promise<T>;

  /**
   * Create a savepoint (PostgreSQL, SQLite, MySQL; undefined on TiDB).
   *
   * @remarks
   * Savepoints allow partial rollback within a transaction. Undefined where
   * the server may refuse them: TiDB refuses `SAVEPOINT` before 6.2, and in a
   * pessimistic transaction unless in-place constraint checks are on. On
   * MySQL a nested `transaction()` still joins flat, without one
   * (`DatabaseCapabilities.supportsSavepoints`).
   *
   * @param name - Savepoint name
   */
  savepoint?(name: string): Promise<void>;

  /**
   * Rollback to a savepoint (PostgreSQL, SQLite, MySQL; undefined on TiDB).
   *
   * @remarks
   * Discards all changes made after the savepoint was created, and drops the
   * adapter's `afterCommit` effects registered since then, as a rolled-back
   * nested transaction's are dropped. The `afterRollback` effects registered
   * since then run once the outermost transaction ends, committed or rolled
   * back: the changes they compensate for are undone either way. Each runs
   * once.
   *
   * @param name - Savepoint name
   */
  rollbackToSavepoint?(name: string): Promise<void>;

  /**
   * Release a savepoint (PostgreSQL, SQLite, MySQL; undefined on TiDB).
   *
   * @remarks
   * Commits the savepoint, making its changes permanent within the transaction.
   *
   * @param name - Savepoint name
   */
  releaseSavepoint?(name: string): Promise<void>;

  /**
   * Return the Drizzle ORM instance bound to THIS transaction's connection.
   *
   * @remarks
   * Runs Drizzle `sql` templates / fluent queries inside the caller's
   * transaction (same client the delegated CRUD methods use), so services
   * that drop to Drizzle raw SQL (e.g. junction-table writes) can participate
   * in the transaction instead of running on the pooled connection. Required
   * so callers never silently fall back to the pooled connection (which would
   * run a write outside the transaction); every adapter must implement it.
   * Generic return so callers narrow to the dialect Drizzle type they need
   * without an `any` cast.
   */
  getDrizzle<T = unknown>(): T;
}
