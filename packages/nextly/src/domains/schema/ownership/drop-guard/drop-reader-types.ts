/**
 * What reading a statement finds: the tables it names, the columns and elements it takes,
 * and the changes and reach below a table it makes.
 */

/**
 * A table as one statement names it: the table's name, lower-cased, and
 * whether that name reaches the table an unqualified name reaches (`local`).
 *
 * Only a local name can be matched against what the same list created. A
 * name with a schema or database before it may reach a different table of
 * the same name: `CREATE TABLE scratch.users` creates nothing a later
 * `DROP TABLE users` drops, and `DROP TABLE public.users` after an
 * unqualified `CREATE TABLE users` may drop the table that create did not
 * make. SQLite's `temp.` is the one qualifier that stays local: a temporary
 * table shadows the main one, so an unqualified name reaches it first. Nor
 * is a name whose lower-cased form may not be the one the database stores
 * (`spelledAsStored`): `"Users"` may be another table than `users`.
 */
export interface TableRef {
  name: string;
  local: boolean;
}

/** A column a statement list drops or renames away, and its table. */
export interface TakenColumn {
  table: string;
  column: string;
  /** The order the change was read in, and whether its name is spelled as stored. */
  seq?: number;
  exact?: boolean;
}

/**
 * What kind of named table element a statement takes away. `constraint` is
 * PostgreSQL's and MySQL's `DROP CONSTRAINT` / `RENAME CONSTRAINT`, which
 * names a foreign key, a check or a unique constraint alike, and MySQL's
 * nameless `DROP PRIMARY KEY`.
 */
export type TakenElementKind = "index" | "fk" | "check" | "constraint";

/**
 * An index or constraint a statement list drops or renames away. `table` is
 * undefined when the statement names only the element — PostgreSQL's and
 * SQLite's `DROP INDEX`, PostgreSQL's `ALTER INDEX ... RENAME` — and the
 * table is then the one the live database has it on (`readLiveIndexTables`).
 */
export interface TakenElement {
  table: string | undefined;
  name: string;
  kind: TakenElementKind;
  /** The order the change was read in, and whether its name is spelled as stored. */
  seq?: number;
  exact?: boolean;
}

/**
 * What a statement does to a table it neither drops nor renames, as a refusal
 * names it: empties it (`TRUNCATE`, a partition's `DROP` or `TRUNCATE`),
 * changes which partitions it has, or makes it a partition of another table,
 * which a later drop of that table takes with it.
 */
export type TableChange =
  | "change the storage of"
  | "truncate"
  | "change the partitions of"
  | "attach as a partition"
  | "detach as a partition"
  | "exchange a partition with";

/**
 * What a PostgreSQL statement does to the descendants of a table it acts on
 * (`DropReader.reach`): an ALTER TABLE or TRUNCATE without `ONLY` alters or
 * empties every table inheriting from the one it names, and every partition
 * of it; a DROP TABLE drops its partitions, and with CASCADE its inheriting
 * tables.
 */
export type DescendantAct = "alter" | "truncate" | "drop";

/** A table a statement list empties or changes the partitions of. */
export interface ChangedTable {
  table: string;
  act: TableChange;
}
