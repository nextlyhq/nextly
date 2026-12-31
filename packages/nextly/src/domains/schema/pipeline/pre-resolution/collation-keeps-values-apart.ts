/**
 * Refuses a MySQL collation change that would make two stored values one.
 *
 * A column's unique index is rebuilt under its new collation, and refuses the
 * change where two stored values compare equal there. Moving to an exact
 * collation that is NO PAD (`utf8mb4_0900_bin`, `utf8mb4_nopad_bin`) never
 * does: values a unique index kept apart under any collation are different
 * characters. Moving to one that pads trailing spaces (`utf8mb4_bin`, all
 * MySQL 8.0.0 to 8.0.16 has) does, where `tail` and `tail ` are both stored:
 * MySQL would refuse half way with `Duplicate entry`, after the apply's
 * earlier statements had committed.
 *
 * So before any statement runs, each unique index over a column changing
 * collation is asked what it will be asked: which of its keys repeat under
 * the new collation. Any that do refuse the apply, naming the table, the
 * column and the stored values, and nothing is changed. No value is cut or
 * rewritten to make room; which address keeps its spelling is a person's
 * decision.
 *
 * @module domains/schema/pipeline/pre-resolution/collation-keeps-values-apart
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { NextlyError } from "../../../../errors";
import { mysqlResultRows } from "../diff/introspect-live";
import type { ChangeColumnCollationOp, Operation } from "../diff/types";

interface AsyncExecuteHandle {
  execute(query: unknown): Promise<unknown>;
}

/** A collation name as MySQL spells one: letters, digits and underscores. */
const COLLATION_NAME = /^[A-Za-z0-9_]+$/;

/** How many repeated keys a refusal names; the count says how many there are. */
const NAMED = 5;

/** One key a unique index would hold twice, as the stored values of the column changing. */
interface Repeat {
  /** How many rows share the key. */
  rows: number;
  /** The lowest and highest stored spellings among them, as hex. */
  first: string;
  last: string;
}

/**
 * Refuses the apply when a collation change in `ordered` would make a unique
 * index over its column hold two stored rows as one. Asked before the first
 * statement runs, under the names the tables and columns have then. MySQL
 * only: no other dialect plans a collation change.
 */
export async function assertCollationsKeepValuesApart(
  txOrDb: unknown,
  ordered: readonly Operation[],
  dialect: SupportedDialect
): Promise<void> {
  if (dialect !== "mysql") return;
  const changes = ordered.filter(
    (op): op is ChangeColumnCollationOp => op.type === "change_column_collation"
  );
  if (changes.length === 0) return;
  const live = liveNames(ordered);
  const db = txOrDb as AsyncExecuteHandle;
  for (const op of changes) {
    const table = live.table(op.tableName);
    const column = live.column(op.tableName, op.columnName);
    const collation =
      op.toCollation === ""
        ? await tableDefaultCollation(db, table)
        : op.toCollation;
    if (collation === undefined || !COLLATION_NAME.test(collation)) continue;
    for (const key of await uniqueKeysOver(db, table, column)) {
      const repeats = await repeatedKeys(db, table, column, key, collation);
      if (repeats.total > 0) {
        throw collationRefusal({
          table,
          column,
          collation,
          repeats: repeats.named,
          total: repeats.total,
        });
      }
    }
  }
}

/**
 * The names a table and column have before the apply's renames run: a
 * collation change names them as every rename has left them.
 */
function liveNames(ordered: readonly Operation[]): {
  table(name: string): string;
  column(table: string, name: string): string;
} {
  const tables = new Map<string, string>();
  const columns = new Map<string, string>();
  for (const op of ordered) {
    if (op.type === "rename_table") tables.set(op.toName, op.fromName);
    if (op.type === "rename_column") {
      columns.set(`${op.tableName}\u0000${op.toColumn}`, op.fromColumn);
    }
  }
  return {
    table: name => tables.get(name) ?? name,
    column: (table, name) => columns.get(`${table}\u0000${name}`) ?? name,
  };
}

/** The collation a table's columns take by default, which a change back to `""` restores. */
async function tableDefaultCollation(
  db: AsyncExecuteHandle,
  table: string
): Promise<string | undefined> {
  const rows = mysqlResultRows<{ name: unknown }>(
    await db.execute(
      sql`SELECT TABLE_COLLATION AS name FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table}`
    )
  );
  const name = rows[0]?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * The column lists of every unique index on `table` that covers `column`.
 * An index with an expression key part names no column for it, and is left
 * out: its key cannot be restated here.
 */
async function uniqueKeysOver(
  db: AsyncExecuteHandle,
  table: string,
  column: string
): Promise<string[][]> {
  const rows = mysqlResultRows<{
    indexName: string;
    columnName: string | null;
  }>(
    await db.execute(
      sql`SELECT INDEX_NAME AS indexName, COLUMN_NAME AS columnName
          FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table} AND NON_UNIQUE = 0
          ORDER BY INDEX_NAME, SEQ_IN_INDEX`
    )
  );
  const byIndex = new Map<string, (string | null)[]>();
  for (const row of rows) {
    const parts = byIndex.get(row.indexName) ?? [];
    parts.push(row.columnName);
    byIndex.set(row.indexName, parts);
  }
  return [...byIndex.values()].filter(
    (parts): parts is string[] =>
      parts.every(part => part !== null) &&
      parts.some(part => part.toLowerCase() === column.toLowerCase())
  );
}

/**
 * The keys of one unique index that repeat once `column` compares by
 * `collation`: grouped as the rebuilt index will compare them. A NULL is
 * never equal to another in a unique index, so rows holding one are left out.
 */
async function repeatedKeys(
  db: AsyncExecuteHandle,
  table: string,
  column: string,
  key: readonly string[],
  collation: string
): Promise<{ total: number; named: Repeat[] }> {
  const isChanging = (part: string) =>
    part.toLowerCase() === column.toLowerCase();
  // The changing column as the rebuilt index reads it. Converted first, so a
  // column still in another character set is compared as the target's.
  const underTarget = sql`CONVERT(${sql.identifier(column)} USING utf8mb4) COLLATE ${sql.raw(collation)}`;
  const grouping = sql.join(
    key.map(part => (isChanging(part) ? underTarget : sql.identifier(part))),
    sql`, `
  );
  const present = sql.join(
    key.map(part => sql`${sql.identifier(part)} IS NOT NULL`),
    sql` AND `
  );
  const repeated: SQL = sql`SELECT COUNT(*) AS \`rows\`,
      MIN(HEX(${sql.identifier(column)})) AS \`first\`,
      MAX(HEX(${sql.identifier(column)})) AS \`last\`
    FROM ${sql.identifier(table)}
    WHERE ${present}
    GROUP BY ${grouping}
    HAVING COUNT(*) > 1`;
  // The first few, each row also counting every repeated key there is.
  const rows = mysqlResultRows<{
    total: unknown;
    rows: unknown;
    first: unknown;
    last: unknown;
  }>(
    await db.execute(
      sql`SELECT COUNT(*) OVER () AS total, r.* FROM (${repeated}) AS r LIMIT ${NAMED}`
    )
  );
  return {
    total: rows.length === 0 ? 0 : Number(rows[0]?.total),
    named: rows.map(row => ({
      rows: Number(row.rows),
      first: String(row.first),
      last: String(row.last),
    })),
  };
}

/** A stored value read back from its hex, quoted so a trailing space shows. */
function shown(hex: string): string {
  return JSON.stringify(Buffer.from(hex, "hex").toString("utf8"));
}

/** The refusal of a collation change that would make stored values one. */
function collationRefusal(args: {
  table: string;
  column: string;
  collation: string;
  repeats: readonly Repeat[];
  total: number;
}): NextlyError {
  const { table, column, collation, repeats, total } = args;
  const listed = repeats
    .map(
      repeat =>
        `${shown(repeat.first)} and ${shown(repeat.last)}` +
        (repeat.rows > 2 ? ` (${String(repeat.rows)} entries)` : "")
    )
    .join("; ");
  const more =
    total > repeats.length
      ? `, and ${String(total - repeats.length)} more`
      : "";
  return NextlyError.validation({
    errors: [
      {
        path: `schema.${table}.${column}`,
        code: "COLLATION_WOULD_MERGE_VALUES",
        message:
          `${table}.${column} cannot compare by ${collation} on this server: under it, ` +
          `these entries would share one ${column}, which its unique index refuses: ` +
          `${listed}${more}. Nothing has been changed. Edit the ${column} of one entry in ` +
          `each so the two differ by more than ${collation} ignores (trailing spaces, ` +
          `for utf8mb4_bin), then apply again.`,
      },
    ],
    logContext: {
      table,
      column,
      collation,
      repeated: total,
    },
  });
}
