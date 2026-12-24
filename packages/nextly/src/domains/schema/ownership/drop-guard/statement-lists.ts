/**
 * Statement-list helpers that need no walk of a statement: which statements are modelled,
 * what a CREATE or INSERT names, and the fates of tables across a list.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";

import type { TableRef } from "./drop-reader-types";
import { Lexer, UnparsableDropTarget, isPunct, isWord } from "./lexer";
import type { Token } from "./lexer";
import { TokenCursor } from "./token-cursor";
import { CREATE_TABLE_MODIFIERS, writtenName } from "./words";

/**
 * The tables one statement drops, by the unqualified names it writes them
 * with, lower-cased — a rebuild's `__new_` copy under its own name, as
 * `tableNamedByCreate` gives it, not the table it stands in for. Empty for a
 * statement that drops none or cannot be read, and for a name written
 * qualified: a caller asking whether a table is gone by some point then
 * hears that it is not. A rename is not a drop: the table, and what was
 * written into it, lives on under its new name.
 */
export function tablesDroppedIn(
  statement: string,
  dialect: SupportedDialect
): string[] {
  const tokens = soleStatementTokens(statement, dialect);
  if (tokens === undefined) return [];
  const cursor = new TokenCursor(tokens);
  if (!cursor.word("DROP")) return [];
  cursor.word("TEMPORARY");
  if (!cursor.word("TABLE")) return [];
  cursor.ifExists();
  return cursor.bareNameList() ?? [];
}

/**
 * What a statement may begin with for `tablesLeftInPlace` to follow it: the
 * statements a generated DOWN is made of. Schema statements on indexes, types
 * and sequences change no table's existence; the table statements are the
 * ones `TableFates` follows. Data statements are listed apart
 * (`DATA_STATEMENTS`).
 */
const MODELED_STATEMENTS: readonly (readonly string[])[] = [
  ["DROP", "TABLE"],
  ["DROP", "TABLES"],
  ["DROP", "INDEX"],
  ["DROP", "TYPE"],
  ["DROP", "SEQUENCE"],
  ["ALTER", "TABLE"],
  ["ALTER", "INDEX"],
  ["ALTER", "SEQUENCE"],
  ["CREATE", "TABLE"],
  ["CREATE", "INDEX"],
  ["CREATE", "UNIQUE", "INDEX"],
  ["CREATE", "TYPE"],
  ["CREATE", "SEQUENCE"],
  ["RENAME", "TABLE"],
  ["PRAGMA", "FOREIGN_KEYS"],
  ["PRAGMA", "FOREIGN_KEY_CHECK"],
];

/**
 * Data statements, which `tablesLeftInPlace` follows only where they cannot
 * change a table: on MySQL and SQLite, whose triggers and stored functions
 * cannot run DDL, and where a SQLite rebuild copies its rows with an INSERT.
 * On PostgreSQL a trigger on the target, or a function the statement calls,
 * can run any DDL — rename the plugin's table away, say, so a later drop of
 * the name reaches nothing — and the text shows none of it, so there a data
 * statement is unmodeled.
 */
const DATA_STATEMENTS: readonly (readonly string[])[] = [
  ["INSERT"],
  ["UPDATE"],
  ["DELETE"],
];

/**
 * Whether `tablesLeftInPlace` can follow a statement: a single statement that
 * begins as one of `MODELED_STATEMENTS` — or, outside PostgreSQL, of
 * `DATA_STATEMENTS` — and names no table through a qualifier. Anything else is unmodeled, and refused: a savepoint and its
 * rollback, a procedural block whose branches may not run, a view or virtual
 * table taking a dropped table's name, a temporary table shadowing one, and
 * a qualified name such as SQLite's `temp.t`, which can reach another table
 * than the one its last part names.
 */
export function modelsStatement(
  statement: string,
  dialect: SupportedDialect
): boolean {
  const tokens = soleStatementTokens(statement, dialect);
  if (tokens === undefined) return false;
  const words = tokens.map(token =>
    token.kind === "word" ? token.upper : undefined
  );
  const modeled =
    dialect === "postgresql"
      ? MODELED_STATEMENTS
      : [...MODELED_STATEMENTS, ...DATA_STATEMENTS];
  const begins = modeled.some(prefix =>
    prefix.every((word, at) => words[at] === word)
  );
  if (!begins) return false;
  // A SQLite rebuild's guard row is inserted into a table the same list
  // creates and drops (`sqliteTableRebuildStatements`), from a query over
  // the schema catalogue whose `il.name` and `ix.key` are column
  // references, not qualified tables. It writes nothing a followed table
  // holds, so a DOWN that rebuilds a table is followed like any other.
  if (dialect !== "postgresql" && insertsIntoRebuildGuard(tokens)) return true;
  return !tokens.some(
    (token, at) =>
      token.kind === "punct" &&
      token.char === "." &&
      isNameToken(tokens[at - 1]) &&
      isNameToken(tokens[at + 1])
  );
}

/** The guard table a SQLite rebuild or swap creates for itself and drops. */
const REBUILD_GUARD_NAME = /^__nextly_(?:rebuild|swap)_.+_guard$/;

/**
 * Whether a statement is `INSERT INTO <guard> ...` for a rebuild's or a
 * swap's own guard table, named as the SQL templates name it.
 */
function insertsIntoRebuildGuard(tokens: readonly Token[]): boolean {
  const [insert, into, target] = tokens;
  return (
    isWord(insert, "INSERT") &&
    isWord(into, "INTO") &&
    REBUILD_GUARD_NAME.test(plainName(target) ?? "")
  );
}

/** A bare or quoted name's text, or undefined for any other token. */
function plainName(token: Token | undefined): string | undefined {
  if (token?.kind === "name") return token.name;
  return token?.kind === "word" ? token.text : undefined;
}

/**
 * A bare or quoted name: what can stand either side of a qualifier's dot. A
 * bare word starting with a digit is a number, whose decimal point is no
 * qualifier.
 */
function isNameToken(token: Token | undefined): boolean {
  if (token?.kind === "name") return true;
  return token?.kind === "word" && !/^\d/.test(token.text);
}

/** The holder of a name that a statement of the list created. */
export const MADE_BY_LIST = Symbol("made by the list");

/**
 * The name a statement physically acts on. The reader names a rebuild's
 * `__new_` twin by the table it stands in for, so a rebuild cannot slip a
 * drop past the ownership checks; a twin dropped on its own drops only the
 * twin, though, and its fate is the twin's.
 */
export function physicalName(table: TableRef): string {
  return "twin" in table && table.twin === true
    ? `${REBUILD_PREFIX}${table.name}`
    : table.name;
}

/**
 * The table a `CREATE [TEMPORARY] TABLE [IF NOT EXISTS]` statement names, as
 * written and lower-cased — a rebuild's `__new_` copy under its own name, not
 * the table it stands in for — or undefined when the statement creates no
 * table or cannot be read. A qualified name gives its last part.
 */
export function tableNamedByCreate(
  statement: string,
  dialect: SupportedDialect
): string | undefined {
  const head = createTableHead(statement, dialect);
  return head && lastNamePart(head.tokens, head.nameAt);
}

/**
 * Whether a statement is a `CREATE TABLE` read as creating its table EMPTY:
 * a body of columns and constraints followed by table options alone, a copy
 * of another table's definition (`LIKE`), a partition or a typed table
 * (`PARTITION OF`, `OF`), or PostgreSQL's query closed by `WITH NO DATA`.
 *
 * False for anything else, a statement it cannot read included, so a create
 * that fills its table is never taken for one that does not: a table built
 * from a query copies the query's rows, which no schema snapshot shows, and
 * the spellings are many — `AS SELECT`, `AS TABLE`, `AS VALUES` and `AS
 * EXECUTE` on PostgreSQL, `SELECT`, `TABLE` or `VALUES` after MySQL's body or
 * a parenthesised query in its place. An `AS` or `SELECT` inside the body is
 * a column's own clause (`GENERATED ALWAYS AS`), not a query.
 */
export function createsEmptyTable(
  statement: string,
  dialect: SupportedDialect
): boolean {
  const head = createTableHead(statement, dialect);
  if (head === undefined) return false;
  const { tokens, word } = head;
  const last = tokens.length - 1;
  if (
    word(last - 2) === "WITH" &&
    word(last - 1) === "NO" &&
    word(last) === "DATA"
  ) {
    return true;
  }
  const at = nameEnd(tokens, head.nameAt) + 1;
  // A copy of another table's definition, a typed table or a partition.
  const first = word(at);
  if (first === "LIKE" || first === "OF") return true;
  if (first === "PARTITION" && word(at + 1) === "OF") return true;
  return (
    isPunct(tokens[at], "(") &&
    !opensQuery(tokens, at + 1, word) &&
    !queryAfterBody(tokens, at, word)
  );
}

/**
 * Whether a query follows the body opening at `open`: past the body, rows can
 * only come from one — a word that starts it, or a parenthesised one.
 */
function queryAfterBody(
  tokens: readonly Token[],
  open: number,
  word: (at: number) => string | undefined
): boolean {
  for (const k of topLevelAfter(tokens, open)) {
    if (isPunct(tokens[k], "(") && opensQuery(tokens, k + 1, word)) {
      return true;
    }
    if (ROW_SOURCES.has(word(k) ?? "")) return true;
  }
  return false;
}

/**
 * The positions of the tokens after the parenthesised group opening at
 * `open` that stand outside every parenthesis, an opening one included.
 */
function* topLevelAfter(
  tokens: readonly Token[],
  open: number
): Generator<number> {
  let depth = 0;
  for (let k = open; k < tokens.length; k += 1) {
    if (depth === 0 && k > open) yield k;
    if (isPunct(tokens[k], "(")) depth += 1;
    else if (isPunct(tokens[k], ")")) depth -= 1;
  }
}

/**
 * The words after a `CREATE TABLE`'s body that bring rows with them: the
 * query it is created from, however it is introduced.
 */
const ROW_SOURCES = new Set(["AS", "SELECT", "TABLE", "VALUES"]);

/**
 * Whether the tokens from `at` open a query, parenthesised or not. A
 * parenthesis opens one only if what it holds does: a parenthesised
 * expression, as an expression partition key is written, is no query.
 */
function opensQuery(
  tokens: readonly Token[],
  at: number,
  word: (at: number) => string | undefined
): boolean {
  if (isPunct(tokens[at], "(")) return opensQuery(tokens, at + 1, word);
  const first = word(at);
  return (
    first === "SELECT" ||
    first === "WITH" ||
    first === "VALUES" ||
    first === "TABLE"
  );
}

/**
 * A `CREATE [TEMPORARY] TABLE [IF NOT EXISTS]` statement's tokens and where
 * its table's name starts, or undefined when the statement creates no table
 * or cannot be read.
 */
function createTableHead(
  statement: string,
  dialect: SupportedDialect
):
  | {
      tokens: Token[];
      word: (at: number) => string | undefined;
      nameAt: number;
    }
  | undefined {
  const read = soleStatementWords(statement, dialect);
  if (read === undefined || read.word(0) !== "CREATE") return undefined;
  const { word } = read;
  let k = 1;
  while (CREATE_TABLE_MODIFIERS.has(word(k) ?? "")) k += 1;
  if (word(k) !== "TABLE") return undefined;
  k += 1;
  if (word(k) === "IF" && word(k + 1) === "NOT" && word(k + 2) === "EXISTS") {
    k += 3;
  }
  return { ...read, nameAt: k };
}

/**
 * One statement's tokens and an upper-cased reading of the word at each, or
 * undefined when it holds more than one statement or cannot be read.
 */
function soleStatementWords(
  statement: string,
  dialect: SupportedDialect
): { tokens: Token[]; word: (at: number) => string | undefined } | undefined {
  const tokens = soleStatementTokens(statement, dialect);
  if (tokens === undefined) return undefined;
  return {
    tokens,
    word: at => {
      const token = tokens[at];
      return token?.kind === "word" ? token.upper : undefined;
    },
  };
}

/** The last part of a possibly qualified name starting at `at`, lower-cased. */
function lastNamePart(
  tokens: readonly Token[],
  at: number
): string | undefined {
  return writtenName(tokens[nameEnd(tokens, at)])?.toLowerCase();
}

/** Where a possibly qualified name starting at `at` ends: its last part. */
function nameEnd(tokens: readonly Token[], at: number): number {
  let k = at;
  while (isPunct(tokens[k + 1], ".")) k += 2;
  return k;
}

/**
 * The table an `INSERT` or `REPLACE` statement writes into, lower-cased, or
 * undefined when the statement is not one, writes through no `INTO`, or
 * cannot be read. SQLite's `INSERT OR <conflict> INTO` and MySQL's `INSERT
 * IGNORE INTO` are read too; a qualified name gives its last part.
 */
export function tableInsertedInto(
  statement: string,
  dialect: SupportedDialect
): string | undefined {
  const read = soleStatementWords(statement, dialect);
  if (read === undefined) return undefined;
  const { tokens, word } = read;
  if (word(0) !== "INSERT" && word(0) !== "REPLACE") return undefined;
  let k = 1;
  if (word(k) === "OR") k += 2;
  if (word(k) === "IGNORE") k += 1;
  if (word(k) !== "INTO") return undefined;
  return lastNamePart(tokens, k + 1);
}

/**
 * A statement's tokens, or undefined when it holds more than one statement
 * or cannot be read — neither can be part of a rebuild block.
 */
export function soleStatementTokens(
  statement: string,
  dialect: SupportedDialect
): Token[] | undefined {
  let tokens: Token[];
  try {
    tokens = new Lexer(dialect, statement).tokens(statement);
  } catch (error) {
    if (error instanceof UnparsableDropTarget) return undefined;
    throw error;
  }
  while (tokens.at(-1)?.kind === "end") tokens.pop();
  return tokens.some(token => token.kind === "end") ? undefined : tokens;
}

/** A rebuild's twin name for `table`. */
export const REBUILD_PREFIX = "__new_";
