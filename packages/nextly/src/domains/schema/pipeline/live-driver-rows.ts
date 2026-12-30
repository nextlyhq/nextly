/**
 * The shapes a live database answers in, shared by the modules that read live table facts:
 * PostgreSQL's and MySQL's `execute`, SQLite's `all`, and MySQL's rows taken out of its driver's
 * tuple.
 *
 * @module domains/schema/pipeline/live-driver-rows
 */

/** A PostgreSQL or MySQL connection, as the live readers call it. */
export interface PgMysqlExecute {
  execute(query: unknown): Promise<unknown>;
}

/** A SQLite connection, as the live readers call it. */
export interface SqliteAll {
  all(query: unknown): unknown[] | Promise<unknown[]>;
}

/**
 * MySQL's driver returns `[rows, fieldPackets]`; some wrappers flatten it to the rows alone.
 * Reading the tuple shape without checking iterates the field packets as if they were rows.
 */
export function mysqlRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) return [];
  if (result.length > 0 && Array.isArray(result[0])) {
    return (result as [T[], unknown])[0];
  }
  return result as T[];
}
