/**
 * SQLite's table rebuild (`__new_t` created, rows copied, `t` dropped,
 * `__new_t` renamed to `t`), found in a list and judged by what it does to `t`.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { cursorOf, StatementCursor } from "../statement-cursor";

import { declaredType } from "./column-types";
import { tokensOf } from "./steps";
import type { Token } from "./steps";

/** Words that open a table constraint in a CREATE TABLE body, not a column. */
const TABLE_CONSTRAINT_WORDS = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "FOREIGN",
  "UNIQUE",
  "CHECK",
]);

/** A SQLite rebuild's twin name for a table. */
const REBUILD_PREFIX = "__new_";

/** A rebuild twin's column: its declared type spelled for comparison, or undefined when unreadable. */
export interface TwinColumn {
  name: string;
  type: string | undefined;
}

/**
 * A SQLite rebuild of one table: the statements that make it, by index, and
 * the twin's declared columns.
 */
export interface Rebuild {
  table: string;
  twin: string;
  createAt: number;
  dropAt: number;
  renameAt: number;
  copies: number[];
  columns: TwinColumn[];
}

/**
 * `CREATE TABLE [IF NOT EXISTS] __new_t (...)`: the twin, the table it stands
 * in for and its columns, or undefined when the statement is not one.
 */
function twinCreatedBy(
  statement: string
): { twin: string; table: string; columns: TwinColumn[] } | undefined {
  const cursor = cursorOf(statement, "sqlite");
  if (!cursor.accept("CREATE", "TABLE")) return undefined;
  cursor.acceptCondition();
  const twin = cursor.name();
  if (twin === undefined || !twin.startsWith(REBUILD_PREFIX)) return undefined;
  if (!cursor.isWord("(")) return undefined;
  const columns: TwinColumn[] = [];
  for (const item of bodyItems(cursor.rest())) {
    const first = item[0];
    if (typeof first === "string" && TABLE_CONSTRAINT_WORDS.has(first))
      continue;
    const name = new StatementCursor(item).name();
    if (name === undefined) return undefined;
    columns.push({ name, type: declaredType(item.slice(1)) });
  }
  return { twin, table: twin.slice(REBUILD_PREFIX.length), columns };
}

/** The items of a parenthesised body opening the tokens, split at its own commas. */
function bodyItems(tokens: readonly Token[]): Token[][] {
  const items: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token === ")") depth -= 1;
    if (depth === 0 && token === ")") break;
    if (depth === 1 && token === ",") items.push([]);
    else if (depth >= 1) items[items.length - 1].push(token);
    if (token === "(") depth += 1;
  }
  return items.filter(item => item.length > 0);
}

/** `ALTER TABLE __new_t RENAME TO t`, exactly. */
function renamesBack(statement: string, twin: string, table: string): boolean {
  const cursor = cursorOf(statement, "sqlite");
  return (
    cursor.accept("ALTER", "TABLE") &&
    cursor.name() === twin &&
    cursor.accept("RENAME", "TO") &&
    cursor.name() === table &&
    cursor.done()
  );
}

/** `DROP TABLE [IF EXISTS] t`, exactly, naming t alone. */
function dropsOnly(statement: string, table: string): boolean {
  const cursor = cursorOf(statement, "sqlite");
  if (!cursor.accept("DROP", "TABLE")) return false;
  cursor.acceptCondition();
  return cursor.name() === table && cursor.done();
}

/** `INSERT [OR x] INTO <twin> ...`: a statement writing into the twin. */
function insertsInto(statement: string, twin: string): boolean {
  const tokens = tokensOf(statement, "sqlite");
  const into = tokens.indexOf("INTO");
  return (
    tokens[0] === "INSERT" &&
    into !== -1 &&
    new StatementCursor(tokens.slice(into + 1)).name() === twin
  );
}

/**
 * Every SQLite rebuild in the list: a twin created, then the table dropped,
 * then the twin renamed back, with the copies into the twin between its
 * creation and the drop. Only SQLite rebuilds a table to change it; on the
 * other dialects the same statements are the drop they read as.
 */
export function rebuildsIn(
  statements: readonly string[],
  dialect: SupportedDialect
): Rebuild[] {
  if (dialect !== "sqlite") return [];
  const rebuilds: Rebuild[] = [];
  for (let createAt = 0; createAt < statements.length; createAt += 1) {
    const created = twinCreatedBy(statements[createAt]);
    if (created === undefined) continue;
    const { twin, table } = created;
    const renameAt = statements.findIndex(
      (statement, at) => at > createAt && renamesBack(statement, twin, table)
    );
    if (renameAt === -1) continue;
    const dropAt = statements.findIndex(
      (statement, at) =>
        at > createAt && at < renameAt && dropsOnly(statement, table)
    );
    if (dropAt === -1) continue;
    const copies: number[] = [];
    for (let at = createAt + 1; at < dropAt; at += 1) {
      if (insertsInto(statements[at], twin)) copies.push(at);
    }
    rebuilds.push({ ...created, createAt, dropAt, renameAt, copies });
  }
  return rebuilds;
}

/**
 * A rebuild's copy, read: the table it copies from, whether it takes every
 * row (no conflict clause, no DISTINCT, nothing after `FROM t`), and which
 * source column fills each twin column, by twin column. Undefined when the
 * copy is not `INSERT [OR x] INTO twin [(cols)] SELECT ... FROM src ...`.
 */
function readCopy(
  statement: string,
  twin: string,
  columns: readonly TwinColumn[]
):
  | { from: string | undefined; allRows: boolean; filled: Map<string, string> }
  | undefined {
  const cursor = cursorOf(statement, "sqlite");
  if (!cursor.accept("INSERT")) return undefined;
  // `OR IGNORE` and `OR REPLACE` drop the rows a conflict meets.
  const conflict = cursor.accept("OR");
  if (conflict) cursor.name();
  if (!cursor.accept("INTO") || cursor.name() !== twin) return undefined;
  const into = readCopyColumns(cursor, columns);
  if (into === undefined) return undefined;
  return readCopySelect(cursor, into, conflict);
}

/** The twin columns a copy fills, in order: its list, or every twin column without one. */
function readCopyColumns(
  cursor: StatementCursor,
  columns: readonly TwinColumn[]
): string[] | undefined {
  if (!cursor.accept("(")) return columns.map(column => column.name);
  const names = cursor.names();
  return names !== undefined && cursor.accept(")") ? names : undefined;
}

/** A copy's `SELECT … FROM source`: where it reads, whether it takes every row, and the columns it fills. */
function readCopySelect(
  cursor: StatementCursor,
  into: readonly string[],
  conflict: boolean
):
  | { from: string | undefined; allRows: boolean; filled: Map<string, string> }
  | undefined {
  if (!cursor.accept("SELECT")) return undefined;
  const distinct = cursor.accept("DISTINCT");
  cursor.accept("ALL");
  const rest = cursor.rest();
  const fromAt = topLevelIndex(rest, "FROM");
  if (fromAt === -1) return undefined;
  const items = splitTopLevel(rest.slice(0, fromAt));
  const source = new StatementCursor(rest.slice(fromAt + 1));
  const from = source.name();
  return {
    from,
    allRows: !conflict && !distinct && from !== undefined && source.done(),
    filled: filledColumns(items, into),
  };
}

/**
 * Each twin column a copy fills straight from a source column, by the
 * source column's name: a select item that is a plain name, at the place of
 * the column it fills. Empty when the items and the columns do not line up.
 */
function filledColumns(
  items: readonly (readonly Token[])[],
  into: readonly string[]
): Map<string, string> {
  const filled = new Map<string, string>();
  if (items.length !== into.length) return filled;
  items.forEach((item, at) => {
    const reading = new StatementCursor(item);
    const name = reading.name();
    if (name !== undefined && reading.done()) filled.set(into[at], name);
  });
  return filled;
}

/** Where `word` stands outside every parenthesis, or -1. */
function topLevelIndex(tokens: readonly Token[], word: string): number {
  let depth = 0;
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    if (token === "(") depth += 1;
    if (token === ")") depth -= 1;
    if (depth === 0 && token === word) return at;
  }
  return -1;
}

/** Tokens split at the commas outside every parenthesis. */
function splitTopLevel(tokens: readonly Token[]): Token[][] {
  return new StatementCursor(tokens).clauses();
}

/** Whether a rebuild's one copy takes every row, and fills every twin column from a column of its name. */
export function carriesEverything(
  rebuild: Rebuild,
  statements: readonly string[]
): boolean {
  if (rebuild.copies.length !== 1) return false;
  const copy = readCopy(
    statements[rebuild.copies[0]],
    rebuild.twin,
    rebuild.columns
  );
  if (copy?.from !== rebuild.table || !copy.allRows) return false;
  return rebuild.columns.every(
    column => copy.filled.get(column.name) === column.name
  );
}

/**
 * What a rebuild copies from its table: with one copy from the table, the
 * twin columns it fills from which columns, and whether it takes every row.
 * Without one, nothing is filled and the rows are gone, and a column the twin
 * declares counts as carried.
 */
export function readRebuildCopy(
  rebuild: Rebuild,
  statements: readonly string[]
): { filled: Map<string, string> | undefined; allRows: boolean } {
  const copy =
    rebuild.copies.length === 1
      ? readCopy(statements[rebuild.copies[0]], rebuild.twin, rebuild.columns)
      : undefined;
  if (copy === undefined || copy.from !== rebuild.table) {
    return { filled: undefined, allRows: false };
  }
  return { filled: copy.filled, allRows: copy.allRows };
}

/**
 * The twin column a rebuild carries the column now named `current` into:
 * the one the copy fills from it, or, without a copy to read, the twin's
 * column of the same name.
 */
export function carriedAs(
  current: string,
  declared: ReadonlyMap<string, TwinColumn>,
  filled: ReadonlyMap<string, string> | undefined
): string | undefined {
  if (filled === undefined) return declared.has(current) ? current : undefined;
  return [...filled].find(([, source]) => source === current)?.[0];
}
