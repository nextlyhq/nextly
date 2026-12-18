/**
 * Sorting and searching by a localized field in SQL: the order expression
 * and the EXISTS condition.
 */

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * Build an ORDER BY expression for a localized field: a `COALESCE` of correlated subqueries,
 * one per fallback-chain locale, each pulling the companion value for that locale
 * (`NULLIF(...,'')` so a blank translation falls back in sort too). Used in-query so ORDER BY +
 * LIMIT/OFFSET paginate correctly (a post-query populate cannot sort across pages).
 */
export function buildLocalizedOrderExpr(args: {
  companionTableName: string;
  mainIdColumn: unknown;
  /** The companion column name (snake_case). */
  column: string;
  localeChain: string[];
  /**
   * Per-locale status filter. When set, each subquery also requires `_status` to be one of
   * these, so a public read never orders by a draft translation's value (an ordering-only leak
   * otherwise).
   */
  statusValues?: readonly string[];
  /**
   * The column does not store text (`LocalizedFieldRef.nonText`): never blank,
   * and never compared with an empty string.
   */
  nonText?: boolean;
  /**
   * The entity is not translated: its values are kept per language for
   * storage alone, so an empty string is a value rather than a translation
   * left blank, and sorts as the value it was when it was kept on the
   * entity's own row. A language holding text is still read first, as the
   * read shows it; the empty string is ordered by where none does.
   */
  blankIsValue?: boolean;
}): SQL {
  const {
    companionTableName,
    mainIdColumn,
    column: columnName,
    localeChain,
    statusValues,
  } = args;
  const t = sql.identifier(companionTableName);
  const col = sql.identifier(columnName);
  const statusPredicate = statusMembership(t, statusValues);
  const valueIn = (code: string) =>
    sql`(SELECT ${t}.${col} FROM ${t} WHERE ${t}.${sql.identifier("_parent")} = ${mainIdColumn} AND ${t}.${sql.identifier("_locale")} = ${code}${statusPredicate})`;
  if (args.nonText === true) {
    const values = localeChain.map(valueIn);
    return values.length === 1
      ? values[0]
      : sql`COALESCE(${sql.join(values, sql`, `)})`;
  }
  const perLocale = [
    ...localeChain.map(code => sql`NULLIF(${valueIn(code)}, '')`),
    // Where no language holds text, the first empty string, as a value.
    ...(args.blankIsValue === true ? localeChain.map(valueIn) : []),
  ];
  // One language, as a read with fallback off asks: its value alone. SQLite
  // refuses COALESCE with a single argument.
  if (perLocale.length === 1) return perLocale[0];
  return sql`COALESCE(${sql.join(perLocale, sql`, `)})`;
}

/**
 * Build an EXISTS subquery against the companion table for a localized field filter/search
 * (mirrors the component-field EXISTS pattern). Matches when a companion row for the given
 * `locale` and parent satisfies `valueCondition` (a SQL fragment referencing the companion column).
 */
export function buildCompanionExists(args: {
  companionTableName: string;
  mainIdColumn: unknown;
  locale: string;
  valueCondition: SQL;
  /**
   * Per-locale status filter (i18n M6). When set (e.g. `"published"`), the EXISTS only matches a
   * companion row whose `_status` equals it, so a where/search filter can't match a draft
   * translation on a published read. Undefined = no status constraint (admin / no per-locale status).
   */
  statusValues?: readonly string[];
}): SQL {
  const {
    companionTableName,
    mainIdColumn,
    locale,
    valueCondition,
    statusValues,
  } = args;
  const t = sql.identifier(companionTableName);
  const statusCond = statusMembership(t, statusValues);
  return sql`EXISTS (
    SELECT 1 FROM ${t}
    WHERE ${t}.${sql.identifier("_parent")} = ${mainIdColumn}
    AND ${t}.${sql.identifier("_locale")} = ${locale}
    AND ${valueCondition}${statusCond}
  )`;
}

function statusMembership(
  table: SQLWrapper,
  statusValues: readonly string[] | undefined
): SQL {
  if (statusValues === undefined) return sql``;
  const column = sql`${table}.${sql.identifier("_status")}`;
  /*
   * An EMPTY set is a read bounded to nothing, and it has to say so in SQL.
   * Rendered as written it becomes `_status IN ()`, which PostgreSQL and MySQL
   * reject as a syntax error — the whole query fails rather than returning the
   * no rows the caller asked for. It is reachable: a workflow whose every state
   * is public leaves the non-public set empty, and an explicit draft read of
   * that collection resolves to it.
   */
  if (statusValues.length === 0) return sql` AND 1 = 0`;
  if (statusValues.length === 1)
    return sql` AND ${column} = ${statusValues[0]}`;
  const list = sql.join(
    statusValues.map(value => sql`${value}`),
    sql`, `
  );
  return sql` AND ${column} IN (${list})`;
}
