/**
 * Reading a core table's rows as an archive carries them: by the column names
 * the database gives them, with every value in its JSON form.
 *
 * The adapter answers a core table's rows by the property names its drizzle
 * table declares (`originalFilename`), while labels, the outgoing filter and
 * the archive name columns as the database does (`original_filename`), so
 * each row is renamed through the same drizzle table, never by a guessed
 * spelling. A value the drivers answer differently (a `Date` here, a string
 * there) is written as JSON writes it, so the same row reads alike from every
 * database.
 *
 * @module domains/data/archive/site/core-rows
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";
import { getColumns, getTableName, isTable, type Table } from "drizzle-orm";

import { loadedDialect } from "../../../../database/dialect-tables";
import { NextlyError } from "../../../../errors/nextly-error";
import type { OutgoingFilter } from "../../secrets/outgoing-filter";

/** What the archive reads the site's database through. */
export interface ArchiveDb {
  select<T = Row>(
    table: string,
    options?: {
      columns?: string[];
      where?: WhereClause;
      orderBy?: Array<{ column: string; direction?: "asc" | "desc" }>;
      limit?: number;
    }
  ): Promise<T[]>;
  update(
    table: string,
    data: Record<string, unknown>,
    where: WhereClause
  ): Promise<unknown>;
}

/** A row as the adapter or the archive holds it. */
export type Row = Record<string, unknown>;

/** The drizzle table of a core table, by its name in the database. */
export function coreTable(dialect: string, name: string): Table {
  for (const value of Object.values(loadedDialect(dialect).tables)) {
    if (isTable(value) && getTableName(value) === name) return value;
  }
  throw NextlyError.internal({
    logContext: { reason: "archive-core-table-unknown", table: name },
  });
}

/** Each property of a drizzle table, by the column name it stands for. */
export function propertiesByColumn(table: Table): Map<string, string> {
  return new Map(
    Object.entries(getColumns(table)).map(([property, column]) => [
      column.name,
      property,
    ])
  );
}

/** A value as JSON writes it: a date as its ISO text, nothing undefined. */
export function jsonOf(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

/** An instant in ISO text, or `null`; refuses a value that is no instant. */
export function instantOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw NextlyError.internal({
      logContext: { reason: "archive-instant-unreadable" },
    });
  }
  return date.toISOString();
}

/**
 * A row the adapter answered, by the database's column names, each value in
 * its JSON form. Only the table's own columns are kept, since those are the
 * ones its labels name.
 */
export function byColumnName(table: Table, row: Row): Row {
  const out: Row = {};
  for (const [property, column] of Object.entries(getColumns(table))) {
    if (Object.hasOwn(row, property)) out[column.name] = jsonOf(row[property]);
  }
  return out;
}

/** The properties to select: every column of the table. */
export function everyProperty(table: Table): string[] {
  return Object.keys(getColumns(table));
}

/**
 * Every row of a core table matching `where`, `pageSize` at a time in id
 * order, by property name as the adapter answers them. Read after the last id
 * each time rather than by offset, so a row added or removed while the
 * archive is made moves no other row in or out of a page.
 */
async function* coreRowsInIdOrder(args: {
  readonly db: ArchiveDb;
  readonly table: string;
  readonly columns: string[];
  readonly where?: WhereClause;
  readonly pageSize: number;
}): AsyncGenerator<Row[]> {
  let after: string | undefined;
  for (;;) {
    const conditions: WhereClause[] = [];
    if (args.where) conditions.push(args.where);
    if (after !== undefined) {
      conditions.push({ and: [{ column: "id", op: ">", value: after }] });
    }
    const rows = await args.db.select<Row>(args.table, {
      columns: args.columns,
      ...(conditions.length > 0 ? { where: { and: conditions } } : {}),
      orderBy: [{ column: "id", direction: "asc" }],
      limit: args.pageSize,
    });
    if (rows.length > 0) yield rows;
    if (rows.length < args.pageSize) return;
    after = String(rows[rows.length - 1].id);
  }
}

/** One row as the adapter answered it, and what of it may leave. */
export interface KeptRow {
  /** By property name, as the adapter answered it. */
  readonly row: Row;
  /** By column name, with only what the outgoing filter lets go. */
  readonly kept: Row;
}

/**
 * Every row of a core table matching `where` that may leave, each with what
 * of it may: read a page at a time in id order, or whole for a table keyed by
 * something else (those are small), and handed through the outgoing filter
 * one row at a time.
 */
export async function* keptRows(args: {
  readonly db: ArchiveDb;
  readonly dialect: string;
  readonly filter: OutgoingFilter;
  readonly table: string;
  readonly where?: WhereClause;
  readonly pageSize: number;
}): AsyncGenerator<KeptRow> {
  const table = coreTable(args.dialect, args.table);
  const columns = everyProperty(table);
  const pages = columns.includes("id")
    ? coreRowsInIdOrder({ ...args, columns })
    : wholeTable(args.db, args.table, columns, args.where);
  for await (const page of pages) {
    for (const row of page) {
      const kept = args.filter.row(args.table, byColumnName(table, row));
      if (kept !== null) yield { row, kept };
    }
  }
}

/** A table's rows in one read. */
async function* wholeTable(
  db: ArchiveDb,
  table: string,
  columns: string[],
  where: WhereClause | undefined
): AsyncGenerator<Row[]> {
  yield await db.select<Row>(table, { columns, ...(where ? { where } : {}) });
}
