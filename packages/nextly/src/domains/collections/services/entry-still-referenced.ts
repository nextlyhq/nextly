/**
 * Why an entry's delete was refused by the database, said plainly.
 *
 * A relationship made in the Schema Builder keeps a foreign key to its target. A required one
 * refuses the delete of an entry it still points at (an optional one empties itself instead), and
 * the database's own refusal names a constraint, if anything. Read after the delete's transaction
 * has rolled back, so nothing about the entry has changed: which keys still point at the entry's
 * table and refuse a delete, how many rows of each point at this entry, and the collection and
 * field each row belongs to. The message names them, so an editor knows what to change first.
 *
 * Every read goes through the Drizzle handle the caller passes. A caller inside a transaction
 * passes that transaction's handle, so the reads see its own uncommitted writes (a referring row
 * it already deleted is gone) and, on PostgreSQL and MySQL, run on its connection rather than
 * taking a second one from the pool.
 *
 * @module domains/collections/services/entry-still-referenced
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import { NextlyError } from "../../../errors/nextly-error";
import { querySqlRows } from "../../schema/pipeline/classifier/count-helpers";
import { readReferencingKeys } from "../../schema/pipeline/live-table-facts";
import { toSnakeCase } from "../../schema/services/field-column-descriptor";

/** What still points at an entry through one key: whose field, and how many of its entries. */
export interface EntryReferrer {
  /** The referring collection's name, singular or plural as `count` reads. */
  collection: string;
  /** The referring field's label, else its name. */
  field: string;
  count: number;
}

/** A single-column key referencing a table: its referencing table and column, and its action. */
interface ReferencingColumn {
  table: string;
  column: string;
  /** What deleting the referenced row does to the referencing rows. */
  onDelete: "cascade" | "set null" | "set default" | "refuse";
}

/**
 * `table` as PostgreSQL's catalogue lookup (`to_regclass`) reads a relation name: quoted, so a name
 * with capitals is found as written rather than folded to lower case, and one with a hyphen is
 * read whole.
 */
function quotedRelation(table: string): string {
  return `"${table.replaceAll('"', '""')}"`;
}

/** A SQLite `on_delete` spelling as a key's action. */
function sqliteAction(action: string): ReferencingColumn["onDelete"] {
  const upper = action.toUpperCase();
  if (upper === "CASCADE") return "cascade";
  if (upper === "SET NULL") return "set null";
  if (upper === "SET DEFAULT") return "set default";
  return "refuse";
}

/**
 * Every single-column key referencing `table`, with what deleting a row of it does: one read of
 * the catalogue, which the keys that refuse a delete and the keys that delete with it are both
 * taken from. A key of several columns is left out.
 */
async function referencingColumns(
  db: unknown,
  dialect: SupportedDialect,
  table: string
): Promise<ReferencingColumn[]> {
  if (dialect === "sqlite") {
    // One join over `sqlite_master` reads every table's outgoing keys (as `readReferencingTables`
    // does); a key of several columns has a row per column, so only one-column keys are kept.
    const rows = await querySqlRows<{
      child: string;
      key_id: number;
      column_name: string;
      on_delete: string;
    }>(
      db,
      dialect,
      sql`SELECT m.name AS child, fk.id AS key_id, fk."from" AS column_name,
                 fk.on_delete AS on_delete
          FROM sqlite_master AS m
          JOIN pragma_foreign_key_list(m.name) AS fk
          WHERE m.type = 'table' AND fk."table" = ${table}`
    );
    const byKey = new Map<string, typeof rows>();
    for (const row of rows) {
      const id = `${row.child}\u0000${row.key_id}`;
      byKey.set(id, [...(byKey.get(id) ?? []), row]);
    }
    return [...byKey.values()].flatMap(parts =>
      parts.length === 1
        ? [
            {
              table: parts[0].child,
              column: parts[0].column_name,
              onDelete: sqliteAction(parts[0].on_delete),
            },
          ]
        : []
    );
  }
  const keys = await readReferencingKeys(db, dialect, {
    table: dialect === "postgresql" ? quotedRelation(table) : table,
  });
  return keys.flatMap(key =>
    key.columns.length === 1
      ? [
          {
            // The table's own name, unquoted, as the registry keeps it and a statement quotes
            // it: `child` is the SQL spelling, which on PostgreSQL quotes a name such as
            // `dc_book-items`, so neither the registry nor a count would match it.
            table: key.childTable,
            column: key.columns[0],
            onDelete: key.onDelete === "none" ? "refuse" : key.onDelete,
          },
        ]
      : []
  );
}

/** A key that refuses a delete of the rows it points at: its referencing table and column. */
type RefusingKey = Pick<ReferencingColumn, "table" | "column">;

/** The single-column keys referencing `table` whose delete action refuses the delete. */
async function refusingKeys(
  db: unknown,
  dialect: SupportedDialect,
  table: string
): Promise<RefusingKey[]> {
  return (await referencingColumns(db, dialect, table))
    .filter(key => key.onDelete === "refuse")
    .map(({ table: child, column }) => ({ table: child, column }));
}

/**
 * The single-column keys referencing `table` that delete their rows with the row they point at
 * (`cascade`): what a delete of one of its rows takes with it, which the trash keeps.
 *
 * @experimental
 */
export async function cascadingKeys(
  db: unknown,
  dialect: SupportedDialect,
  table: string
): Promise<RefusingKey[]> {
  return (await referencingColumns(db, dialect, table))
    .filter(key => key.onDelete === "cascade")
    .map(({ table: child, column }) => ({ table: child, column }));
}

/** How many rows of `key`'s table point at `entryId`. */
async function countPointing(
  db: unknown,
  dialect: SupportedDialect,
  key: RefusingKey,
  entryId: string
): Promise<number> {
  const [row] = await querySqlRows<{ n: number | string }>(
    db,
    dialect,
    sql`SELECT COUNT(*) AS n FROM ${sql.identifier(key.table)}
        WHERE ${sql.identifier(key.column)} = ${entryId}`
  );
  return Number(row?.n ?? 0);
}

/** A stored JSON column, read whichever way the dialect hands it back. */
function parsed<T>(value: unknown): T | undefined {
  if (typeof value !== "string") return (value ?? undefined) as T | undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    return undefined;
  }
}

/** A collection's registry row, as the messages below name it. */
interface RegisteredCollection {
  table_name: string;
  labels: unknown;
  fields: unknown;
  slug: string;
}

/**
 * Every collection by its table, read from the registry through `db` like the keys and counts,
 * so all of an answer comes from one connection and one view of the data. JSON columns arrive
 * parsed or as text by dialect; `parsed` reads either.
 */
async function collectionsByTable(
  db: unknown,
  dialect: SupportedDialect
): Promise<Map<string, RegisteredCollection>> {
  const collections = await querySqlRows<RegisteredCollection>(
    db,
    dialect,
    sql`SELECT ${sql.identifier("slug")}, ${sql.identifier("table_name")},
               ${sql.identifier("labels")}, ${sql.identifier("fields")}
        FROM ${sql.identifier("dynamic_collections")}`
  );
  return new Map(collections.map(c => [c.table_name, c]));
}

/**
 * What still points at `entryId` in `table` and refuses its delete: each referring collection's
 * field, with how many of its entries hold this one. A key on a table that is not a collection is
 * left out, since its rows are nobody's to change by hand.
 *
 * @param db - The Drizzle handle every read goes through: a transaction's, inside one
 */
export async function referrersHolding(
  db: unknown,
  dialect: SupportedDialect,
  table: string,
  entryId: string
): Promise<EntryReferrer[]> {
  const keys = await refusingKeys(db, dialect, table);
  if (keys.length === 0) return [];
  const byTable = await collectionsByTable(db, dialect);
  const referrers: EntryReferrer[] = [];
  for (const key of keys) {
    const collection = byTable.get(key.table);
    if (collection === undefined) continue;
    const count = await countPointing(db, dialect, key, entryId);
    if (count === 0) continue;
    const labels = parsed<{ singular?: string; plural?: string }>(
      collection.labels
    );
    const fields =
      parsed<Array<{ name: string; label?: string }>>(collection.fields) ?? [];
    const field = fields.find(f => toSnakeCase(f.name) === key.column);
    referrers.push({
      collection:
        (count === 1 ? labels?.singular : labels?.plural) ?? collection.slug,
      field: field?.label ?? field?.name ?? key.column,
      count,
    });
  }
  return referrers;
}

/** Parts of a sentence joined as one reads them: "a", "a and b", "a, b and c". */
function listed(parts: readonly string[]): string {
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Entries of one collection that a delete would take with it. */
export interface EntryTakenWith {
  /** The collection's plural label, else its name. */
  collection: string;
  count: number;
}

/**
 * The entries of other collections, and of this one, that deleting `entryId` in `table` would
 * delete with it: rows of a collection's table whose relationship to it deletes them with the
 * entry it points at (`onDelete: "cascade"`). A row is counted once however many of its fields
 * point at the entry, and the entry itself is not counted where it points at itself. A key on a
 * table that is not a collection (a translation, a join table, a field group's rows) is left out:
 * those rows are the entry's own, and the trash keeps them with it.
 *
 * Read on the delete's transaction once the entry's row is locked, so an entry linked to it while
 * the delete runs waits for the delete and is not missed. On MySQL the counts are locking reads,
 * which answer the rows as they stand rather than the transaction's first snapshot.
 *
 * @param db - The Drizzle handle every read goes through: the delete's transaction's
 */
export async function entriesDeletedWith(
  db: unknown,
  dialect: SupportedDialect,
  table: string,
  entryId: string
): Promise<EntryTakenWith[]> {
  const keys = await cascadingKeys(db, dialect, table);
  if (keys.length === 0) return [];
  const byTable = await collectionsByTable(db, dialect);
  const taken: EntryTakenWith[] = [];
  for (const [child, columns] of columnsByTable(keys)) {
    const collection = byTable.get(child);
    if (collection === undefined) continue;
    const count = await countTaken(db, dialect, {
      child,
      columns,
      table,
      entryId,
    });
    if (count === 0) continue;
    const labels = parsed<{ plural?: string }>(collection.labels);
    taken.push({ collection: labels?.plural ?? collection.slug, count });
  }
  return taken;
}

/** The keys' columns by the table that holds them, so a table is read once. */
function columnsByTable(keys: readonly RefusingKey[]): Map<string, string[]> {
  const columns = new Map<string, string[]>();
  for (const key of keys) {
    columns.set(key.table, [...(columns.get(key.table) ?? []), key.column]);
  }
  return columns;
}

/**
 * How many rows of `child` any of `columns` points at `entryId` with, each counted once, leaving
 * out the entry itself where `child` is its own table. A locking read on MySQL; see
 * `entriesDeletedWith`.
 */
async function countTaken(
  db: unknown,
  dialect: SupportedDialect,
  of: {
    child: string;
    columns: readonly string[];
    table: string;
    entryId: string;
  }
): Promise<number> {
  const pointing = sql.join(
    of.columns.map(column => sql`${sql.identifier(column)} = ${of.entryId}`),
    sql` OR `
  );
  const notItself =
    of.child === of.table
      ? sql` AND ${sql.identifier("id")} <> ${of.entryId}`
      : sql``;
  const lock = dialect === "mysql" ? sql` FOR SHARE` : sql``;
  const [row] = await querySqlRows<{ n: number | string }>(
    db,
    dialect,
    sql`SELECT COUNT(*) AS n FROM ${sql.identifier(of.child)}
        WHERE (${pointing})${notItself}${lock}`
  );
  return Number(row?.n ?? 0);
}

/**
 * The refusal of a delete that would take other entries with it, naming how many and where: for
 * example `This entry has 3 linked entries in Books that would be deleted with it. Delete or
 * unlink them first.` The trash keeps only the entry deleted, so a delete that also removes the
 * entries linked to it could not be undone whole; it is refused, and nothing is changed.
 */
export function entryDeletesOthers(
  taken: readonly EntryTakenWith[],
  logContext: Record<string, unknown>
): NextlyError {
  const each = taken.map(
    (t, index) =>
      `${t.count} ${index === 0 ? (t.count === 1 ? "linked entry " : "linked entries ") : ""}in ${t.collection}`
  );
  return NextlyError.conflict({
    reason: "state",
    message: `This entry has ${listed(each)} that would be deleted with it. Delete or unlink them first.`,
    logContext: { ...logContext, reason: "entry-deletes-others", taken },
  });
}

/**
 * The refusal of an entry's delete that relationships still point at, naming each: for example
 * `This entry is still used by 12 Posts in "Author". Change or delete those first.`
 */
export function entryStillReferenced(
  referrers: readonly EntryReferrer[],
  logContext: Record<string, unknown>,
  // What is being deleted, as the message names it: an entry, or a user account.
  thing: "entry" | "user" = "entry"
): NextlyError {
  const each = referrers.map(r => `${r.count} ${r.collection} in "${r.field}"`);
  const uses = listed(each);
  return NextlyError.conflict({
    reason: "state",
    message: `This ${thing} is still used by ${uses}. Change or delete those first.`,
    logContext: { ...logContext, reason: "entry-still-referenced" },
  });
}
