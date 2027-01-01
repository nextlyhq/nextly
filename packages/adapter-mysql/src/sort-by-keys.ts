/**
 * An ordered read of rows that hold JSON, made so that MySQL sorts their keys
 * and not the rows.
 *
 * MySQL carries a JSON column through a sort inside the sort buffer, 256 KB
 * unless the server is set otherwise, and fails the whole statement
 * (`ER_OUT_OF_SORTMEMORY`) for one row larger than that, however few rows a
 * `LIMIT` asks for. A TEXT or BLOB column of any size is fetched after the
 * sort and has no such bound.
 *
 * So the read names its table twice: once to filter, sort and page by, of
 * which the statement reads the columns it needs for that, and once, joined by
 * the primary key, for the rows. It is a LEFT JOIN because MySQL then always
 * reads the first name first: an inner join it may turn around, and sort the
 * whole rows again. Every key has its row, so the rows are the same, in the
 * order of the same `ORDER BY`, and one statement reads both from one snapshot.
 *
 * @module sort-by-keys
 */
import type {
  SelectOptions,
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";
import { eq, getColumns, type SQL } from "drizzle-orm";
import {
  alias,
  type MySqlColumn,
  type MySqlTable,
} from "drizzle-orm/mysql-core";

/** The name the table is filtered, sorted and paged under. */
const SORTED = "sorted_rows";

/** A read split in two: what is sorted, and how each of its rows is found. */
export interface SortedKeys {
  /** The table under the name the `WHERE`, the `ORDER BY` and the page are for. */
  readonly keys: MySqlTable;
  /** What joins the table's rows to them. */
  readonly on: SQL;
}

const holdsJson = (column: MySqlColumn | undefined): boolean =>
  column?.getSQLType() === "json";

/** The names of the columns a filter is about, at any depth. */
function columnsOf(where: WhereClause | WhereCondition | undefined): string[] {
  if (where === undefined) return [];
  if ("column" in where) return [where.column];
  const { and = [], or = [], not } = where;
  return [...and, ...or, not].flatMap(columnsOf);
}

/**
 * The split of an ordered read of `selected` from `table`, or undefined where
 * the read stays one of the table alone:
 *
 * - it sorts nothing, or by the primary key first, whose index is the order;
 * - it takes no JSON column;
 * - it filters or sorts by one, which the sort would then carry all the same;
 * - it takes a lock, which is on the rows the table alone gives it;
 * - it asks for distinct rows, groups or joins;
 * - the table has no primary key of one column to find a row by.
 */
export function sortedKeysOf(
  table: MySqlTable,
  selected: readonly MySqlColumn[],
  options: SelectOptions
): SortedKeys | undefined {
  if (
    options.distinct ||
    options.forUpdate ||
    options.forShare ||
    options.joins?.length ||
    options.groupBy?.length ||
    options.having !== undefined ||
    !selected.some(holdsJson)
  ) {
    return undefined;
  }
  const columns: Record<string, MySqlColumn> = getColumns(table);
  // A name the table doesn't have orders nothing, as the read itself skips it.
  const sortedBy = (options.orderBy ?? []).flatMap(
    ({ column }) => columns[column] ?? []
  );
  const [first] = sortedBy;
  const filteredBy = columnsOf(options.where).map(name => columns[name]);
  if ([...sortedBy, ...filteredBy].some(holdsJson)) return undefined;
  const primary = Object.entries(columns).filter(([, { primary: is }]) => is);
  const [name, id] = primary[0] ?? [];
  if (
    primary.length !== 1 ||
    name === undefined ||
    id === undefined ||
    first === undefined ||
    first === id
  ) {
    return undefined;
  }
  const keys = alias(table, SORTED);
  const key = (getColumns(keys) as Record<string, MySqlColumn>)[name];
  return key === undefined
    ? undefined
    : { keys: keys as unknown as MySqlTable, on: eq(id, key) };
}
