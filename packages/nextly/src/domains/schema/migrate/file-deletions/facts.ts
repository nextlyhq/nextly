/**
 * What the live database says about deletions (`DeletionFacts`), and the
 * source of facts a walk reads them through.
 */

import type { LiveColumns } from "../../ownership/drop-guard";
import type { HiddenCode } from "../../pipeline/live-table-facts";

/** The live database facts a file's deletions are judged against, read once before the file runs. */
export interface DeletionFacts {
  /**
   * Every table (lower-cased) whose rows a row removal in `table` also removes through
   * ON DELETE CASCADE foreign keys, followed transitively, `table` itself excluded. Undefined when
   * the foreign keys could not be read. On SQLite: always empty, since the runner applies a
   * migration with foreign-key enforcement off and no cascade fires.
   */
  cascadeFrom(table: string): readonly string[] | undefined;
  /**
   * PostgreSQL only: every table `TRUNCATE <table> CASCADE` also empties (every table with a
   * foreign key referencing it, whatever its ON DELETE action, transitively). Undefined when unreadable.
   */
  truncateCascadeFrom(table: string): readonly string[] | undefined;
  /**
   * Every column (lower-cased) a row removal in `table` blanks through ON DELETE SET NULL or SET
   * DEFAULT foreign keys, in `table` and in every table its cascades reach, read with
   * `cascadeFrom` from the same reading. Undefined when unreadable; always empty on SQLite.
   */
  nulledBy(table: string): readonly NulledColumn[] | undefined;
  /**
   * Whether `table` carries code a change to it runs, which the statement does not show and which
   * may delete other data (`HiddenCode`): `rows` for a row removed, written or blanked, `rewrite`
   * for PostgreSQL's conversion of a column. Undefined when unreadable.
   */
  hiddenCode(table: string, on: keyof HiddenCode): boolean | undefined;
  /**
   * PostgreSQL: every table inheriting from `table` or partitioning it, transitively, which a
   * DELETE or TRUNCATE without ONLY also empties. Empty elsewhere; undefined when unreadable.
   */
  descendantsOf(table: string): readonly string[] | undefined;
  /**
   * Whether `table` exists before the run: a file that creates a table already there may be
   * adopted rather than run, so the table is not the run's own. Undefined when unreadable.
   * Also asked of a table the run makes first (`madeBeforeTheFiles`) that a statement writes to.
   * It answers for ordinary tables only: a view, or any other relation, of the name reads false.
   */
  liveTable(table: string): boolean | undefined;
  /**
   * The tables (lower-cased) the run itself makes, where the database lacks them, before any
   * statement of the list runs: Nextly's own tables, which `nextly migrate` and a start's
   * migrations create in their first phase. Such a table is a plain one when a file writes to
   * it: the phase fails, and no file runs, where the name is taken by anything else. A
   * statement of the list could still move the name (a rename, a table made to inherit from
   * it), so the walk spares a write only until a statement other than a plain write names the
   * table. Left out by a caller whose run makes nothing first, which is then spared nothing.
   */
  madeBeforeTheFiles?: ReadonlySet<string>;
  /**
   * Whether no relation of any kind has `name` before the run: not a table, a view or anything
   * else a `CREATE TABLE` of the name would meet (`readTakenRelationNames`). Only then is a
   * table created only if absent sure to be created. Undefined when unreadable; left out by a
   * reader with no catalog (a snapshot says which tables it records, not which names are
   * free), which the walk takes as not knowing.
   */
  nameFree?(name: string): boolean | undefined;
  /**
   * Each column of `table` that carries a foreign key, with the tables (lower-cased) its keys
   * reference. Undefined when unreadable; a fact source without it reads every table so.
   */
  keyTargets?(
    table: string
  ): ReadonlyMap<string, readonly string[]> | undefined;
  /**
   * The functions a SELECT may call that run code the statement does not show: lower-cased names
   * of the user-defined functions (outside the system catalogs). Undefined when unreadable, when
   * a SELECT calling anything is judged as one that may delete.
   */
  userFunctions?: ReadonlySet<string>;
  /**
   * How a SQLite rebuild of a table whose live columns are unknown is judged: `"drop"` (the
   * default) as the drop of the table, `"deferred"` (`migrate:check`, which reads no database)
   * as a deletion the run itself judges, or nothing when the copy carries every column the twin
   * declares and every row.
   */
  unseenRebuild?: "drop" | "deferred";
  /** The live columns of the tables a SQLite rebuild in the file rebuilds (drop-guard's `readLiveColumns`). */
  liveColumns: LiveColumns;
  /**
   * The declared type of each of those columns as SQLite reports it, lower-cased, by lower-cased
   * table and column. A rebuild column whose type is absent here counts as converted, so facts
   * without it judge every carried column a possible deletion rather than none.
   */
  liveColumnTypes?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * MySQL: by lower-cased table, the columns whose character set is not their table's default,
   * read for the tables whose column types are read. A `MODIFY` or `CHANGE` naming none gives the
   * column the table's default, converting its values. A table absent here was not read, and a
   * widening of its columns is judged as any type change.
   */
  otherCharsets?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * By lower-cased table, its columns that are NOT NULL, read with the column types. A MySQL
   * restatement that makes a nullable column NOT NULL turns its NULLs into a type's empty value on
   * a server not in strict mode, so it is no widening; a table absent here was not read, and such
   * a restatement of its columns is judged as any type change.
   */
  liveNotNull?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * MySQL: by lower-cased table, each text column's collation as the database has it,
   * lower-cased, read with the column types. Its name begins with its character set's
   * (`utf8mb4_0900_ai_ci`), which is how a restatement naming a collation is shown to keep the
   * column's character set. A column absent here has no collation known.
   */
  liveCollations?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * How a MySQL restatement that moves a column whose collation is not known to a binary one is
   * judged: `"column"` (the default) as the column's deletion, `"deferred"` (`migrate:create` and
   * `migrate:check`, which read no database) as no deletion, its character set left to the run,
   * which reads it (`readDeletionFacts`) before any statement applies. Every other part of the
   * restatement is judged as ever.
   */
  unseenCollation?: "column" | "deferred";
}

/**
 * The facts a walk asks, one question each, so the reading of facts
 * (`readDeletionFacts`) can record exactly what `fileDeletions` will ask.
 */
export interface FactSource {
  cascadeFrom(table: string): readonly string[] | undefined;
  truncateCascadeFrom(table: string): readonly string[] | undefined;
  nulledBy(table: string): readonly NulledColumn[] | undefined;
  hiddenCode(table: string, on: keyof HiddenCode): boolean | undefined;
  descendantsOf(table: string): readonly string[] | undefined;
  liveTable(table: string): boolean | undefined;
  /** Whether the run makes `table` itself before the list runs (`DeletionFacts.madeBeforeTheFiles`). */
  madeFirst(table: string): boolean;
  /** Whether no relation has `name` before the run (`DeletionFacts.nameFree`); undefined when not known. */
  nameFree(name: string): boolean | undefined;
  /** Whether a SELECT calling `name` may run code that deletes. */
  mayDeleteThrough(name: string): boolean;
  unseenRebuild: "drop" | "deferred";
  liveColumns(table: string): ReadonlySet<string> | undefined;
  keyTargets(table: string): ReadonlyMap<string, readonly string[]> | undefined;
  liveType(table: string, column: string): string | undefined;
  /** MySQL: whether `column` has its table's default character set; undefined when unread. */
  keepsCharacterSet(table: string, column: string): boolean | undefined;
  /** Whether live `column` of `table` is NOT NULL; undefined when unread. */
  liveNotNull(table: string, column: string): boolean | undefined;
  /** MySQL: live `column`'s collation, lower-cased; undefined when unread or it has none. */
  liveCollation(table: string, column: string): string | undefined;
  unseenCollation: "column" | "deferred";
}

/** A column whose values a row removal elsewhere blanks. */
export interface NulledColumn {
  table: string;
  column: string;
}

/**
 * Whether a SELECT calling `name` may run code that deletes: a function the
 * database defines outside its system catalogs. A name qualified by another
 * schema, or any name when the functions could not be read, may.
 */
export function mayDeleteThrough(
  name: string,
  userFunctions: ReadonlySet<string> | undefined
): boolean {
  // Only a call the catalog proves to be the system's is harmless: a name
  // alone (setval, nextval) proves nothing, since a user function may have it.
  if (name.startsWith("pg_catalog.")) return false;
  if (userFunctions === undefined || name.includes(".")) return true;
  return userFunctions.has(name);
}

/** The questions a walk asks, answered from facts read once. */
export function factSource(facts: DeletionFacts): FactSource {
  return {
    cascadeFrom: table => facts.cascadeFrom(table),
    truncateCascadeFrom: table => facts.truncateCascadeFrom(table),
    nulledBy: table => facts.nulledBy(table),
    hiddenCode: (table, on) => facts.hiddenCode(table, on),
    descendantsOf: table => facts.descendantsOf(table),
    liveTable: table => facts.liveTable(table),
    madeFirst: table => facts.madeBeforeTheFiles?.has(table) === true,
    nameFree: name => facts.nameFree?.(name),
    mayDeleteThrough: name => mayDeleteThrough(name, facts.userFunctions),
    unseenRebuild: facts.unseenRebuild ?? "drop",
    liveColumns: table => facts.liveColumns.get(table),
    keyTargets: table => facts.keyTargets?.(table),
    liveType: (table, column) => facts.liveColumnTypes?.get(table)?.get(column),
    keepsCharacterSet: (table, column) => {
      const other = facts.otherCharsets?.get(table);
      return other === undefined ? undefined : !other.has(column);
    },
    liveNotNull: (table, column) => facts.liveNotNull?.get(table)?.has(column),
    liveCollation: (table, column) =>
      facts.liveCollations?.get(table)?.get(column),
    unseenCollation: facts.unseenCollation ?? "column",
  };
}
