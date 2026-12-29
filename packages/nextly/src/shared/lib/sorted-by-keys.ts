/**
 * A sorted read whose rows are joined to their keys, for a server that keeps
 * a whole JSON value in memory while it sorts (`sortsJsonInMemory`).
 *
 * The read names its table twice. Under its own name it is filtered, sorted
 * and paged, by the same conditions and the same `ORDER BY` as ever, and gives
 * only what those need. The rows come from it under a second name, each found
 * by its primary key, after the sort. One statement reads both, so each key
 * has its row and no other: what the filter leaves out is never joined, and
 * the order and its ties are the ones the `ORDER BY` decides.
 *
 * It is a LEFT JOIN because the server then always reads the first name first;
 * an inner join it may turn around, and sort the whole rows again.
 *
 * @module shared/lib/sorted-by-keys
 */
import {
  aliasedTable,
  eq,
  getColumns,
  type Column,
  type SQL,
  type Table,
} from "drizzle-orm";

import { readLocksRows, type ReadingAdapter } from "./read-transaction-scope";

/** The name a read's rows are joined under. */
const ROWS = "nx_sorted_rows";

/** A Drizzle handle, as far as a joined read needs one. */
interface JoiningDb {
  select(columns: Record<string, Column>): {
    from(table: Table): { leftJoin(table: Table, on: unknown): unknown };
  };
}

/** The rows of a table under a second name, and how each is found by its key. */
export interface RowsByKey {
  readonly rows: Table;
  /** The rows' columns, by property name, as a read of the table selects them. */
  readonly columns: Record<string, Column>;
  readonly on: SQL;
}

/**
 * `table` under the second name a sorted read takes its rows from, or
 * undefined where the read takes them from the table alone:
 *
 * - on a server that sorts JSON of any size, or isn't known yet;
 * - where the table holds no JSON;
 * - where the read takes a lock, which is on the rows the table alone gives it;
 * - where no one column is the table's key.
 */
export function rowsByKey(
  table: unknown,
  adapter: ReadingAdapter
): RowsByKey | undefined {
  if (adapter.getCapabilities().sortsJsonInMemory !== true) return undefined;
  if (readLocksRows(adapter)) return undefined;
  const sorted = table as Table;
  const own = Object.entries<Column>(getColumns(sorted));
  const [key, ...others] = own.filter(([, column]) => column.primary);
  if (
    key === undefined ||
    others.length > 0 ||
    !own.some(([, column]) => column.getSQLType() === "json")
  ) {
    return undefined;
  }
  const rows = aliasedTable(sorted, ROWS);
  const columns: Record<string, Column> = getColumns(rows);
  const [name, id] = key;
  return { rows, columns, on: eq(columns[name]!, id) };
}

/**
 * `plain`, a read of every column of `table` that is about to be sorted, or
 * the same read with its rows joined to their keys, where {@link rowsByKey}
 * gives them.
 *
 * Sort by something other than the key first: led by the key, the read has its
 * order from the key's index and sorts nothing.
 */
export function sortedByKeys<Q>(
  plain: Q,
  db: unknown,
  table: unknown,
  adapter: ReadingAdapter
): Q {
  const apart = rowsByKey(table, adapter);
  if (apart === undefined) return plain;
  return (db as JoiningDb)
    .select(apart.columns)
    .from(table as Table)
    .leftJoin(apart.rows, apart.on) as Q;
}
