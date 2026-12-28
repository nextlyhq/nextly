/**
 * CRUD operation type definitions.
 *
 * @packageDocumentation
 */

import type { WhereClause, OrderBySpec, JoinSpec } from "./query";

/**
 * Options for SELECT queries.
 *
 * @remarks
 * Provides a database-agnostic way to build SELECT queries with filtering,
 * sorting, pagination, and joins.
 *
 * @public
 */
/**
 * What a COUNT asks for.
 *
 * 🔴 `distinctOn` is a column LIST rather than a boolean, and the difference is
 * the whole reason this option exists: counting rows and counting the things
 * those rows are about are different questions whenever a thing can own more
 * than one row. A document holding a pending edit in three languages is one
 * document and three version rows.
 */
export interface CountOptions {
  /** Filter conditions, the same vocabulary `select` takes. */
  where?: WhereClause;
  /**
   * Count DISTINCT combinations of these columns instead of rows.
   *
   * Compiled as `COUNT(*)` over a `SELECT DISTINCT` subquery rather than as
   * `COUNT(DISTINCT a, b)`, because the latter is not portable: MySQL accepts
   * it, PostgreSQL requires a row constructor, and SQLite rejects it outright
   * with "wrong number of arguments to function count()". The subquery is the
   * one form all three engines agree on, and it is what this compiles to on
   * every dialect so the number cannot differ by engine.
   */
  distinctOn?: string[];
}

export interface SelectOptions {
  /** Specific columns to select (default: all columns) */
  columns?: string[];

  /** Filter conditions */
  where?: WhereClause;

  /** Sort order */
  orderBy?: OrderBySpec[];

  /** Maximum number of rows to return */
  limit?: number;

  /** Number of rows to skip */
  offset?: number;

  /** Table joins */
  joins?: JoinSpec[];

  /** GROUP BY columns */
  groupBy?: string[];

  /** HAVING clause (for aggregated results) */
  having?: WhereClause;

  /** Return distinct rows only */
  distinct?: boolean;

  /**
   * Take a `FOR UPDATE` row lock on the selected rows for the rest of the
   * transaction, and read the latest committed values rather than the
   * transaction's snapshot. Use for read-modify-write sequences that must not
   * interleave (e.g. re-reading a status under the lock the write will take).
   *
   * Requires a transaction executor. No-ops on SQLite, which has no `FOR UPDATE`
   * and needs none — its transactions open with `BEGIN IMMEDIATE`, already
   * serializing writers.
   */
  forUpdate?: boolean;

  /**
   * Take a shared row lock on the selected rows for the rest of the
   * transaction: a locking read, so it sees the latest committed values
   * rather than the transaction's snapshot (MySQL's REPEATABLE READ), and no
   * other transaction can change those rows until this one ends. Unlike
   * `forUpdate` it lets other readers take the same lock.
   *
   * The lock is `FOR SHARE` on PostgreSQL, MySQL 8, Aurora MySQL and Vitess,
   * and `LOCK IN SHARE MODE` on MariaDB, which is the same lock. TiDB has no
   * shared lock by default: there, and on a MySQL-compatible server whose
   * version is not read yet, it is `FOR UPDATE`, so other readers that ask for
   * a lock on the rows wait too.
   *
   * Requires a transaction executor, as `forUpdate` does, and no-ops on
   * SQLite for the same reason. Ignored when `forUpdate` is set: the stronger
   * lock already holds the rows.
   */
  forShare?: boolean;
}

/**
 * Options for INSERT operations.
 *
 * @remarks
 * Controls the behavior of INSERT operations including conflict handling
 * and returning inserted data.
 *
 * @public
 */
export interface InsertOptions {
  /** Columns to return after insert (use "*" for all columns) */
  returning?: string[] | "*";

  /** Handle conflicts (unique constraint violations) */
  onConflict?: {
    /** Columns that define the conflict (unique constraint) */
    columns: string[];

    /** Action to take on conflict */
    action: "ignore" | "update";

    /** Columns to update on conflict (required if action is "update") */
    updateColumns?: string[];
  };
}

/**
 * Options for UPDATE operations.
 *
 * @remarks
 * Controls what data is returned after an update operation.
 *
 * @public
 */
export interface UpdateOptions {
  /** Columns to return after update (use "*" for all columns) */
  returning?: string[] | "*";
}

/**
 * Options for DELETE operations.
 *
 * @remarks
 * Controls what data is returned after a delete operation.
 *
 * @public
 */
export interface DeleteOptions {
  /** Columns to return after delete (use "*" for all columns) */
  returning?: string[] | "*";
}

/**
 * Options for UPSERT operations (INSERT or UPDATE).
 *
 * @remarks
 * Combines INSERT and UPDATE behavior. If a row with the specified
 * conflict columns exists, it will be updated; otherwise, a new row
 * will be inserted.
 *
 * @public
 */
export interface UpsertOptions {
  /** Columns that define uniqueness for conflict detection */
  conflictColumns: string[];

  /**
   * Columns to update if conflict occurs (default: all provided columns).
   *
   * Empty means "insert, or keep the row that stands". The kept row is read
   * back after the statement, so on PostgreSQL and SQLite a row another
   * writer deletes between the two cannot be returned, and the call resolves
   * to `null`. Whether THIS call created the row is told by the id it
   * returns: send a fresh id, and only a call whose own insert ran gets it
   * back — a read-back can only return another writer's row.
   */
  updateColumns?: string[];

  /** Columns to return after upsert (use "*" for all columns) */
  returning?: string[] | "*";
}
