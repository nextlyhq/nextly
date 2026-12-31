/**
 * Reading rows and their companion rows in one joined query.
 */

import { and, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";

import {
  lockedForRead,
  type ReadingAdapter,
} from "../../../shared/lib/read-transaction-scope";
import { DOCUMENT_REVISION_COLUMN } from "../../versions/document-revision";

import { inLocaleChain } from "./refs";
import type { CompanionTable } from "./refs";

/** One result of a left join: a row, one of its translations or none, and that translation's counter. */
interface JoinedResult {
  entry: Record<string, unknown> | null;
  translation: Record<string, unknown> | null;
  revision?: unknown;
}

/** A Drizzle-select surface with a left join, as a read takes its rows' companion rows with them. */
interface JoinableQuery extends PromiseLike<JoinedResult[]> {
  orderBy: (...columns: unknown[]) => PromiseLike<JoinedResult[]>;
}

interface JoinableDb {
  select: (projection: Record<string, unknown>) => {
    from: (table: unknown) => {
      leftJoin: (
        table: unknown,
        on: SQL
      ) => {
        where: (where: SQL | SQLWrapper | undefined) => JoinableQuery;
      };
    };
  };
}

/**
 * Rows and their companion rows for `localeChain`, in one statement: each row left-joined to its
 * translations in the chain's languages, so a read that took them after the rows makes one round
 * trip instead of two. The join gives one result per language a row has a translation in, or one
 * with none; the rows come back once each, in the order the statement returned them first.
 *
 * `projection` is what is selected of the main table: the table itself, or its columns with any
 * computed ones the caller needs beside them.
 */
export async function selectRowsWithCompanion(args: {
  db: unknown;
  mainTable: unknown;
  projection?: Record<string, unknown>;
  where: SQL | SQLWrapper | undefined;
  orderBy?: unknown[];
  companionTable: unknown;
  localeChain: string[];
  idKey?: string;
  /**
   * Also take each translation row's version counter, for a read whose version comes out of this
   * statement: the translation table's runtime model does not declare it, so it is named here.
   */
  withRevisions?: boolean;
  /**
   * The adapter the read is made through, when it may run inside a read
   * routed to a transaction: the rows are then read with a shared lock
   * (`lockedForRead`). Absent, nothing is locked.
   */
  lockingOn?: ReadingAdapter;
}): Promise<{
  rows: Record<string, unknown>[];
  companionRows: Record<string, unknown>[];
}> {
  const idKey = args.idKey ?? "id";
  const main = args.mainTable as Record<string, unknown>;
  const companion = args.companionTable as CompanionTable;
  const query = (args.db as JoinableDb)
    .select({
      entry: args.projection ?? args.mainTable,
      translation: args.companionTable,
      ...(args.withRevisions
        ? {
            revision: sql`${args.companionTable}.${sql.identifier(DOCUMENT_REVISION_COLUMN)}`,
          }
        : {}),
    })
    .from(args.mainTable)
    .leftJoin(
      args.companionTable,
      and(
        eq(companion._parent as never, main[idKey] as never),
        inLocaleChain(args.companionTable, args.localeChain)
      ) as SQL
    )
    .where(args.where);
  const ordered =
    args.orderBy && args.orderBy.length > 0
      ? query.orderBy(...args.orderBy)
      : query;
  // Locked last, after any order: the lock clause closes the statement.
  const joined = await (args.lockingOn
    ? lockedForRead(ordered, args.lockingOn, args.mainTable)
    : ordered);

  const rows: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const companionRows: Record<string, unknown>[] = [];
  for (const result of joined) {
    const entry = result.entry;
    if (entry && !seen.has(entry[idKey])) {
      seen.add(entry[idKey]);
      rows.push(entry);
    }
    if (result.translation) {
      companionRows.push(
        args.withRevisions
          ? {
              ...result.translation,
              [DOCUMENT_REVISION_COLUMN]: result.revision,
            }
          : result.translation
      );
    }
  }
  return { rows, companionRows };
}

/**
 * One entry and its companion rows for `localeChain`, in one statement, as
 * {@link selectRowsWithCompanion} reads any number of rows. `where` selects at most one entry.
 */
export async function selectEntryWithCompanion(args: {
  db: unknown;
  mainTable: unknown;
  /** What is selected of the main table; the whole table when absent. */
  projection?: Record<string, unknown>;
  where: SQL | SQLWrapper | undefined;
  companionTable: unknown;
  localeChain: string[];
  idKey?: string;
  /**
   * The adapter the read is made through, when it may run inside a read
   * routed to a transaction: the entry's row is then read with a shared lock
   * (`lockedForRead`). Absent, nothing is locked.
   */
  lockingOn?: ReadingAdapter;
}): Promise<{
  entry: Record<string, unknown> | undefined;
  companionRows: Record<string, unknown>[];
}> {
  const { rows, companionRows } = await selectRowsWithCompanion({
    ...args,
    withRevisions: true,
  });
  return { entry: rows[0], companionRows };
}
