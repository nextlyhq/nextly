/**
 * What stands, on the live database, under the name a drop of an index gives: everything the
 * statement could reach, by its kind, since a name alone does not say what it is.
 *
 * - PostgreSQL drops a unique index as a constraint of that name on the table, and as an index of
 *   that name wherever the search path finds one. The first also takes a CHECK, a foreign key or a
 *   primary key of the name; the second an index on another table.
 * - MySQL drops an index of that name on the table, whatever it covers.
 * - SQLite names an index once for the whole database, and drops it wherever it is.
 *
 * Each index is read with the foreign keys that need it (`neededBy`). PostgreSQL and MySQL refuse to
 * drop such an index only when the statement runs, after the ones before it; SQLite drops it, and
 * every later write to the referencing table fails.
 *
 * @module domains/schema/pipeline/standing-objects
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import {
  mysqlRows,
  type PgMysqlExecute,
  type SqliteAll,
} from "./live-driver-rows";
import { readTableIndexes, type LiveIndex } from "./live-table-facts";
import { pgRelationOf } from "./pg-visible-relation";

/** An index of the name a drop gives. */
export interface StandingIndex {
  kind: "index";
  /** The table it is on. */
  table: string;
  /** Its name, as the database spells it. */
  name: string;
  /**
   * The columns it stands on, where it stands on their whole values for every row; undefined where
   * it reads more (an expression, a prefix, only the rows a condition picks).
   */
  columns: readonly string[] | undefined;
  unique: boolean;
  /** Each foreign key that needs it to stay: "the foreign key c_code_fkey of comments". */
  neededBy: readonly string[];
}

/** Anything else of that name the drop would reach: "a CHECK constraint on posts". */
export interface StandingOther {
  kind: "other";
  what: string;
}

export type StandingObject = StandingIndex | StandingOther;

/** Everything a drop of the index `name` from `table` would reach on this database. */
export function readStandingObjects(
  db: unknown,
  dialect: SupportedDialect,
  table: string,
  name: string
): Promise<StandingObject[]> {
  if (dialect === "postgresql") return onPostgres(db, table, name);
  if (dialect === "mysql") return onMysql(db, table, name);
  return onSqlite(db, name);
}

const PG_CONSTRAINTS: Record<string, string> = {
  c: "a CHECK constraint",
  f: "a foreign key",
  p: "the primary key",
  x: "an exclusion constraint",
};

const standing = (
  table: string,
  index: LiveIndex,
  neededBy: readonly string[]
): StandingIndex => ({
  kind: "index",
  table,
  name: index.name,
  columns: index.wholeColumns ? index.columns : undefined,
  unique: index.unique,
  neededBy,
});

async function onPostgres(
  db: unknown,
  table: string,
  name: string
): Promise<StandingObject[]> {
  const rowsOf = async <T>(query: unknown) =>
    ((await (db as PgMysqlExecute).execute(query)) as { rows: T[] }).rows;
  const found: StandingObject[] = [];
  // A unique constraint is the index it owns, which has its name and is read below.
  const constraints = await rowsOf<{ type: string }>(
    sql`SELECT contype::text AS type FROM pg_constraint
        WHERE conrelid = ${pgRelationOf(table)} AND conname = ${name} AND contype <> 'u'`
  );
  for (const { type } of constraints) {
    found.push({
      kind: "other",
      what: `${PG_CONSTRAINTS[type] ?? "a constraint"} on ${table}`,
    });
  }
  // The relation an unqualified DROP INDEX of the name reaches, and the table it is an index of.
  const [relation] = await rowsOf<{ kind: string; on: string | null }>(
    sql`SELECT c.relkind::text AS kind, t.relname AS "on"
        FROM pg_class c
        LEFT JOIN pg_index i ON i.indexrelid = c.oid
        LEFT JOIN pg_class t ON t.oid = i.indrelid
        WHERE c.oid = ${pgRelationOf(name)}`
  );
  if (relation === undefined) return found;
  const index =
    relation.on === null
      ? undefined
      : (await readTableIndexes(db, "postgresql", relation.on)).find(
          each => each.name === name
        );
  if (index === undefined || relation.on === null) {
    // Not an index, or one on a table the search path does not show.
    found.push({
      kind: "other",
      what:
        relation.on === null
          ? "a table, view or sequence"
          : `an index on ${relation.on}, in another schema`,
    });
    return found;
  }
  const keys = await rowsOf<{ key: string; child: string }>(
    sql`SELECT conname AS key, conrelid::regclass::text AS child FROM pg_constraint
        WHERE contype = 'f' AND conindid = ${pgRelationOf(name)}`
  );
  found.push(standing(relation.on, index, keys.map(keyOf)));
  return found;
}

const keyOf = ({ key, child }: { key: string; child: string }) =>
  `the foreign key ${key} of ${child}`;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function onMysql(
  db: unknown,
  table: string,
  name: string
): Promise<StandingObject[]> {
  const indexes = await readTableIndexes(db, "mysql", table);
  const index = indexes.find(each => same(each.name, name));
  if (index === undefined) return [];
  const column = index.columns[0];
  // MySQL keeps an index a foreign key needs, on either side of the key, unless another index
  // starts with the column. A unique index on the column alone is not counted as that other one:
  // the file that drops this one drops Nextly's own with it.
  const served =
    index.columns.length !== 1 ||
    indexes.some(
      each =>
        !same(each.name, name) &&
        same(each.columns[0] ?? "", column) &&
        (each.wholeColumns || each.columns.length > 1) &&
        !(each.unique && each.droppableByName && each.columns.length === 1)
    );
  if (served) return [standing(table, index, [])];
  const keys = mysqlRows<{ key: string; child: string }>(
    await (db as PgMysqlExecute).execute(
      sql`SELECT CONSTRAINT_NAME AS \`key\`, TABLE_NAME AS child
          FROM information_schema.KEY_COLUMN_USAGE
          WHERE ORDINAL_POSITION = 1 AND (
            (REFERENCED_TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = ${table}
              AND REFERENCED_COLUMN_NAME = ${column})
            OR (TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${table}
              AND COLUMN_NAME = ${column} AND REFERENCED_TABLE_NAME IS NOT NULL))`
    )
  );
  return [standing(table, index, keys.map(keyOf))];
}

async function onSqlite(db: unknown, name: string): Promise<StandingObject[]> {
  const all = async <T>(query: unknown) =>
    (await (db as SqliteAll).all(query)) as T[];
  const [found] = await all<{ tbl: string }>(
    sql`SELECT tbl_name AS tbl FROM sqlite_master
        WHERE type = 'index' AND name = ${name} COLLATE NOCASE`
  );
  if (found === undefined) return [];
  const indexes = await readTableIndexes(db, "sqlite", found.tbl);
  const index = indexes.find(each => same(each.name, name));
  if (index === undefined) return [];
  const column = index.columns[0] ?? "";
  // A referenced column must stay unique: held by the table's own definition (its primary key, an
  // inline UNIQUE), the key still stands. Another unique index on it is not counted, as on MySQL.
  // A key to more columns than this one needs an index over all of them, never this one.
  const held = indexes.some(
    each =>
      !each.droppableByName &&
      each.unique &&
      each.columns.length === 1 &&
      same(each.columns[0] ?? "", column)
  );
  const keys =
    held || index.columns.length !== 1
      ? []
      : await all<{ child: string }>(
          sql`SELECT DISTINCT m.name AS child FROM sqlite_master AS m
              JOIN pragma_foreign_key_list(m.name) AS fk
              WHERE m.type = 'table' AND lower(fk."table") = lower(${found.tbl})
                AND lower(fk."to") = lower(${column})
                AND (SELECT count(*) FROM pragma_foreign_key_list(m.name) AS part
                     WHERE part.id = fk.id) = 1`
        );
  return [
    standing(
      found.tbl,
      index,
      keys.map(({ child }) => `a foreign key of ${child}`)
    ),
  ];
}
