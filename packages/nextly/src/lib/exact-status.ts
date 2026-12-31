/**
 * A lifecycle status compared in SQL character for character, on every
 * database, as `===` compares it in code.
 *
 * MySQL and MariaDB are asked for the bytes.
 *
 * @module lib/exact-status
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";

const bytesOf = (value: unknown): SQL =>
  sql`CAST(CONVERT(${value} USING utf8mb4) AS BINARY)`;

/**
 * The condition that `column` holds exactly one of `states`. No states match
 * no row: written out, since two dialects refuse an empty `IN ()`. The plain
 * comparison stands beside the bytes, since it is the one an index on the
 * column serves: the bytes only judge the rows it finds.
 */
export function statusIs(
  column: SQLWrapper,
  states: readonly string[],
  dialect: SupportedDialect
): SQL {
  if (states.length === 0) return sql`1 = 0`;
  const [only] = states;
  const compared =
    states.length === 1 ? eq(column, only) : inArray(column, [...states]);
  if (dialect !== "mysql") return compared;
  const bytes =
    states.length === 1
      ? sql`${bytesOf(column)} = ${bytesOf(only)}`
      : sql`${bytesOf(column)} IN (${sql.join(states.map(bytesOf), sql`, `)})`;
  return sql`(${compared} AND ${bytes})`;
}

/** The condition that two status columns hold different words. */
export function statusesDiffer(
  one: SQLWrapper,
  other: SQLWrapper,
  dialect: SupportedDialect
): SQL {
  return dialect === "mysql"
    ? sql`${bytesOf(one)} <> ${bytesOf(other)}`
    : sql`${one} <> ${other}`;
}
