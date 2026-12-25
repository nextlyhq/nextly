/**
 * What a live column carries beside its type and default: its comment, character set and
 * collation, and the character set and collation a column added to a table takes when it names
 * none. `live-table-facts` re-exports every reader here, so each module holds one area of the
 * live reads and no caller's import changes.
 *
 * @module domains/schema/pipeline/live-column-charsets
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import {
  mysqlRows,
  type PgMysqlExecute,
  type SqliteAll,
} from "./live-driver-rows";
import { pgRelationOf, type StoredTableName } from "./pg-visible-relation";

/**
 * MySQL: by lower-cased table name, the lower-cased columns whose character set is not their
 * table's default. A `MODIFY` or `CHANGE` that names no character set gives the column the
 * table's default, converting every stored value, so only a column absent here keeps its values
 * through a type change that widens it. A table read with no such column maps to an empty set.
 */
export async function readMysqlOtherCharsets(
  db: unknown,
  tableNames: readonly string[]
): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>(
    tableNames.map(name => [name.toLowerCase(), new Set<string>()])
  );
  if (tableNames.length === 0) return found;
  const rows = mysqlRows<{ TABLE_NAME: string; COLUMN_NAME: string }>(
    await (db as PgMysqlExecute).execute(
      sql`SELECT c.TABLE_NAME, c.COLUMN_NAME
          FROM information_schema.COLUMNS c
          JOIN information_schema.TABLES t
            ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
          JOIN information_schema.COLLATIONS co
            ON co.COLLATION_NAME = t.TABLE_COLLATION
          WHERE c.TABLE_SCHEMA = DATABASE()
            AND c.TABLE_NAME IN (${sql.join(
              tableNames.map(name => sql`${name}`),
              sql`, `
            )})
            AND c.CHARACTER_SET_NAME IS NOT NULL
            AND c.CHARACTER_SET_NAME <> co.CHARACTER_SET_NAME`
    )
  );
  for (const row of rows) {
    found.get(row.TABLE_NAME.toLowerCase())?.add(row.COLUMN_NAME.toLowerCase());
  }
  return found;
}

/** A PostgreSQL collation, with the schema that holds it. */
export interface PgCollation {
  schema: string;
  name: string;
}

/**
 * The columns of a PostgreSQL table that carry a collation other than their type's default, by
 * name. `ALTER COLUMN ... TYPE` sets the new type's default collation unless the statement names
 * one, so a statement that changes a column's type restates what this reads. Each collation comes
 * with its schema: one outside the search path does not resolve by its name alone, and a
 * same-named one elsewhere on it would be taken instead. Read through `to_regclass`, so the table
 * resolves on the search path as every other read here does.
 */
export async function readPgColumnCollations(
  db: unknown,
  tableName: StoredTableName
): Promise<Map<string, PgCollation>> {
  const result = (await (db as PgMysqlExecute).execute(
    sql`SELECT a.attname AS column_name, n.nspname AS collation_schema,
               co.collname AS collation_name
        FROM pg_attribute a
        JOIN pg_collation co ON co.oid = a.attcollation
        JOIN pg_namespace n ON n.oid = co.collnamespace
        JOIN pg_type t ON t.oid = a.atttypid
        WHERE a.attrelid = ${pgRelationOf(tableName)} AND a.attnum > 0
          AND NOT a.attisdropped AND a.attcollation <> t.typcollation`
  )) as {
    rows: {
      column_name: string;
      collation_schema: string;
      collation_name: string;
    }[];
  };
  return new Map(
    result.rows.map(row => [
      row.column_name,
      { schema: row.collation_schema, name: row.collation_name },
    ])
  );
}

/** What a column carries beside its type and default, as its database reports it. */
export interface ColumnExtras {
  comment: string | null;
  /** MySQL: the column's character set. Null elsewhere, where a column has none of its own. */
  charset: string | null;
  /**
   * The column's collation where it is not what a column of its type takes unnamed: PostgreSQL's
   * non-default collation (schema-qualified), MySQL's collation, and on SQLite `declared` when the
   * table's statement names any collation, which SQLite keeps only in that text.
   */
  collation: string | null;
}

/** The character set and collation a column added to a table without naming them takes. */
export interface ReceivingDefaults {
  charset: string | null;
  collation: string | null;
}

/**
 * The comment, character set and collation of each of `columns` on `table`, by column. A column
 * the table does not have, or a table that does not exist, has no entry.
 */
export async function readColumnExtras(
  db: unknown,
  dialect: SupportedDialect,
  table: StoredTableName,
  columns: readonly string[]
): Promise<Map<string, ColumnExtras>> {
  const found = new Map<string, ColumnExtras>();
  if (columns.length === 0) return found;
  const names = sql.join(
    columns.map(name => sql`${name}`),
    sql`, `
  );
  if (dialect === "postgresql") {
    const result = (await (db as PgMysqlExecute).execute(
      sql`SELECT a.attname AS column_name,
                 col_description(a.attrelid, a.attnum) AS comment,
                 CASE WHEN a.attcollation <> t.typcollation
                      THEN n.nspname || '.' || co.collname END AS collation
          FROM pg_attribute a
          JOIN pg_type t ON t.oid = a.atttypid
          LEFT JOIN pg_collation co ON co.oid = a.attcollation
          LEFT JOIN pg_namespace n ON n.oid = co.collnamespace
          WHERE a.attrelid = ${pgRelationOf(table)} AND a.attnum > 0
            AND NOT a.attisdropped AND a.attname IN (${names})`
    )) as {
      rows: {
        column_name: string;
        comment: string | null;
        collation: string | null;
      }[];
    };
    for (const row of result.rows) {
      found.set(row.column_name, {
        comment: row.comment,
        charset: null,
        collation: row.collation,
      });
    }
    return found;
  }
  if (dialect === "mysql") {
    const rows = mysqlRows<{
      COLUMN_NAME: string;
      COLUMN_COMMENT: string | null;
      CHARACTER_SET_NAME: string | null;
      COLLATION_NAME: string | null;
    }>(
      await (db as PgMysqlExecute).execute(
        sql`SELECT COLUMN_NAME, COLUMN_COMMENT, CHARACTER_SET_NAME, COLLATION_NAME
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table}
              AND COLUMN_NAME IN (${names})`
      )
    );
    for (const row of rows) {
      found.set(row.COLUMN_NAME, {
        // MySQL reports a column with no comment as an empty one.
        comment: row.COLUMN_COMMENT ? row.COLUMN_COMMENT : null,
        charset: row.CHARACTER_SET_NAME,
        collation: row.COLLATION_NAME,
      });
    }
    return found;
  }
  // SQLite keeps a column's collation only in its table's statement, so any collation the
  // statement names counts for every column judged: telling which column it belongs to would take
  // a parser of that statement, and no table Nextly creates names one.
  const rows = (await Promise.resolve(
    (db as SqliteAll).all(
      sql`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ${table}`
    )
  )) as { sql: string | null }[];
  const statement = rows[0]?.sql;
  if (statement === undefined) return found;
  const live = (await Promise.resolve(
    (db as SqliteAll).all(
      sql`SELECT name FROM pragma_table_info(${table}) WHERE name IN (${names})`
    )
  )) as { name: string }[];
  // Quoted text is left out first: a column named "collate", or a default literal holding the
  // word, names no collation.
  const unquoted = (statement ?? "").replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g,
    " "
  );
  const declared = /\bcollate\b/i.test(unquoted) ? "declared" : null;
  for (const { name } of live) {
    found.set(name, { comment: null, charset: null, collation: declared });
  }
  return found;
}

/**
 * The character set and collation a column added to `table` without naming them takes: on MySQL
 * the table's own defaults, or the database's where the table does not exist yet and will be
 * created naming none. PostgreSQL gives such a column its type's collation and SQLite none, so
 * both report none.
 */
export async function readReceivingDefaults(
  db: unknown,
  dialect: SupportedDialect,
  table: string
): Promise<ReceivingDefaults> {
  if (dialect !== "mysql") return { charset: null, collation: null };
  const [own] = mysqlRows<{ charset: string; collation: string }>(
    await (db as PgMysqlExecute).execute(
      sql`SELECT co.CHARACTER_SET_NAME AS charset, t.TABLE_COLLATION AS collation
          FROM information_schema.TABLES t
          JOIN information_schema.COLLATIONS co ON co.COLLATION_NAME = t.TABLE_COLLATION
          WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = ${table}`
    )
  );
  if (own !== undefined) return own;
  const [database] = mysqlRows<{ charset: string; collation: string }>(
    await (db as PgMysqlExecute).execute(
      sql`SELECT @@character_set_database AS charset, @@collation_database AS collation`
    )
  );
  return database ?? { charset: null, collation: null };
}
