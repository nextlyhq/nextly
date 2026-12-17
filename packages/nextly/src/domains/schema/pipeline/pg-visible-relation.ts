/**
 * Which PostgreSQL relation a read is about, decided the way the WRITES decide.
 *
 * Every statement this package emits is unqualified — the DDL that created a
 * table and the DDL a diff generates — so PostgreSQL resolves it across the
 * whole `search_path`. A read that filters on a schema NAME asks a different
 * question, and the two answers separate exactly where it matters: a deployment
 * whose search path is `tenant, public`.
 *
 * 🔴 `current_schema()` is not the answer either. It is only the FIRST entry of
 * the search path, so a table in `public` reached from `tenant, public` is
 * written by the ALTER and missed by the read. `live-table-facts.ts` settled
 * this for the same reason and resolves through `to_regclass`; this is that rule
 * for the reads that go through `information_schema` rather than through an OID.
 *
 * The failures it prevents are silent and point the wrong way. Columns that
 * exist read as absent, so a diff offers to add what is already there. And where
 * a same-named table exists in another schema on the path, ITS shape answers for
 * the real one — so the diff compares against a table nothing writes to.
 *
 * ## Why the name is quoted before it is resolved
 *
 * 🔴 `to_regclass` takes TEXT and reparses it as an identifier reference, so an
 * unquoted catalog name is folded and split exactly as if it had been typed:
 * `dc_LegacyPosts` resolves as `dc_legacyposts`, and a name containing a dot
 * resolves as `schema.table`. Both are reachable — `resolveCollectionTableName`
 * passes an author's `dbName` through verbatim, prefixing `dc_` and nothing
 * else — and both would make an existing table read as ABSENT, which is the
 * worst answer this module can give: a diff that proposes to create a table that
 * is already there.
 *
 * `quote_ident` is the inverse of that parse, so the text goes back in as the
 * one identifier the catalog says it is.
 *
 * ## Two kinds of name, never interchangeable
 *
 * A read is handed one of two kinds of name, and each must reach `to_regclass`
 * its own way (`pgRelationOf`):
 *
 * - a STORED name (a plain string): the table's own name as the catalog keeps
 *   it and a statement quotes it, unquoted and unqualified (`dc_TrashCase_Notes`).
 *   It is quoted before it is resolved, for the reason above.
 * - REGCLASS text (`{ regclass }`): the relation as `oid::regclass::text` writes
 *   it, already quoted where its name needs quotes and qualified by its schema
 *   where its bare name would not reach it (`"S".posts`, `public."Posts"`). It
 *   is resolved as written: quoted again, the whole text becomes one identifier
 *   (`"public.posts"`) that names nothing.
 *
 * Neither may be tried as the other on a miss: a stored `Posts` read unquoted
 * would answer for a lower-case `posts` table.
 *
 * @module domains/schema/pipeline/pg-visible-relation
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { NextlyError } from "../../../errors/nextly-error";

/**
 * A table's own name as the catalog stores it: unquoted, unqualified, exact in
 * case (`dc_TrashCase_Notes`). What every dialect's catalog reads take.
 */
export type StoredTableName = string;

/**
 * A PostgreSQL relation named by its `regclass` text, as `oid::regclass::text`
 * writes it: quoted where needed, schema-qualified where its bare name would not
 * reach it. Read as written, never quoted again.
 */
export interface PgRegclassText {
  readonly regclass: string;
}

/** How a PostgreSQL catalog read names its relation: a stored name, or regclass text. */
export type PgRelationName = StoredTableName | PgRegclassText;

/**
 * The relation `name` resolves to (`regclass`), or NULL where none does: a
 * stored name quoted first, regclass text as written.
 */
export function pgRelationOf(name: PgRelationName): SQL {
  return typeof name === "string"
    ? pgRelationOfStored(sql`${name}`)
    : sql`to_regclass(${name.regclass})`;
}

/**
 * The relation an unqualified statement reaches for a stored name, given as
 * SQL: a bound value, or a catalog column read row by row (`t.relname`). The one
 * place a stored name becomes a relation, so every read resolves it alike.
 */
export function pgRelationOfStored(name: SQL): SQL {
  return sql`to_regclass(quote_ident(${name}))`;
}

/**
 * Refuses regclass text on MySQL or SQLite: it names a PostgreSQL relation only, so it is never
 * read there as a table name it is not.
 */
export function refuseRegclassOn(
  dialect: SupportedDialect,
  name: PgRegclassText
): never {
  throw NextlyError.internal({
    logContext: {
      reason: "regclass text names a PostgreSQL relation only",
      dialect,
      relation: name.regclass,
    },
  });
}

/** `name` as the stored name the MySQL and SQLite reads take (`refuseRegclassOn`). */
export function storedNameOn(
  dialect: SupportedDialect,
  name: PgRelationName
): StoredTableName {
  return typeof name === "string" ? name : refuseRegclassOn(dialect, name);
}

/**
 * True for the one `information_schema.columns` row set whose relation an
 * unqualified statement would reach.
 *
 * 🔴 Written against the alias `c`, because a predicate over
 * `information_schema` has to name that view's own columns and they cannot be
 * passed as parameters. Every caller aliases the view `c`; there are two, both
 * in this directory, and a caller that aliases it otherwise gets a SQL error
 * rather than a wrong answer — which is the safe direction for a mistake that
 * would otherwise change WHICH TABLE is reported.
 *
 * Compared by identity rather than by spelling: `format('%I.%I', …)::regclass`
 * is this row's relation, `to_regclass(…)` is the one the search path resolves,
 * and the equality asks whether they are the same relation. The same device the
 * sequence-ownership check in `introspect-live.ts` already uses.
 */
export const PG_RELATION_THE_WRITES_HIT: SQL = sql`format('%I.%I', c.table_schema, c.table_name)::regclass = ${pgRelationOfStored(sql`c.table_name`)}`;

/**
 * The same question asked of a `pg_class` row, which carries the OID directly.
 *
 * Spelled here rather than inline at the index query so the two reads cannot
 * drift: they must agree about which relation they are describing, or the
 * columns come from one table and the indexes from another.
 */
export const PG_CLASS_IS_THE_RELATION_THE_WRITES_HIT: SQL = sql`t.oid = ${pgRelationOfStored(sql`t.relname`)}`;
