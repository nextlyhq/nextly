/**
 * Reading the parts of a statement every area needs: the table a `CREATE`,
 * `ALTER`, `DROP` or rename names, a created table's body and its column
 * definitions, the columns an `ALTER TABLE` adds, and the token helpers they
 * share.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import {
  cursorOf,
  StatementCursor,
  type StatementToken,
} from "../statement-cursor";

/** The tokens of a definition outside any parentheses: what it declares, not what it names. */
export function outsideParentheses(
  tokens: readonly StatementToken[]
): StatementToken[] {
  let depth = 0;
  return tokens.filter(token => {
    if (token === "(") depth += 1;
    const outside = depth === 0;
    if (token === ")") depth = Math.max(0, depth - 1);
    return outside;
  });
}

/** Whether `words` come next to each other, in order, somewhere in `tokens`. */
export function hasRun(
  tokens: readonly StatementToken[],
  ...words: readonly string[]
): boolean {
  return tokens.some((_token, at) =>
    words.every((word, k) => tokens[at + k] === word)
  );
}

/**
 * The table an `ALTER TABLE [IF EXISTS] [ONLY] t ...` alters and each of its clauses, ready to
 * read; undefined for any other statement. The one reading of that opening.
 */
export function alteredTableOf(
  statement: string,
  dialect: SupportedDialect
): { table: string; clauses: StatementCursor[] } | undefined {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (!cursor.accept("ALTER", "TABLE")) return undefined;
  cursor.acceptCondition();
  if (dialect === "postgresql") cursor.accept("ONLY");
  const table = cursor.name();
  if (table === undefined) return undefined;
  return {
    table,
    clauses: cursor.clauses().map(tokens => new StatementCursor(tokens)),
  };
}

/**
 * The table a `CREATE TABLE [IF NOT EXISTS] t (...)` creates and each clause of its body, ready
 * to read; undefined for any other statement. The one reading of that body.
 */
export function createdBodyOf(
  create: string,
  dialect: SupportedDialect
): { table: string; clauses: StatementCursor[] } | undefined {
  const cursor = cursorOf(create, dialect, EXACT);
  if (!cursor.accept("CREATE", "TABLE")) return undefined;
  cursor.acceptCondition();
  const table = cursor.name();
  if (table === undefined || !cursor.accept("(")) return undefined;
  const body = cursor.rest();
  return {
    table,
    clauses: new StatementCursor(body.slice(0, body.lastIndexOf(")")))
      .clauses()
      .map(tokens => new StatementCursor(tokens)),
  };
}

/** Each column a `CREATE TABLE` body defines, with the tokens after its name. */
export function columnDefinitions(
  create: string,
  dialect: SupportedDialect
): Array<[string, StatementToken[]]> {
  return (createdBodyOf(create, dialect)?.clauses ?? []).flatMap(definition => {
    if (nextIn(definition, TABLE_CONSTRAINT_WORDS)) return [];
    const column = definition.name();
    return column === undefined ? [] : [[column, definition.rest()]];
  });
}

/** Words that open a column's next constraint or setting, read after one named inside it. */
const COLUMN_CONSTRAINT_OPENERS = new Set([
  "CONSTRAINT",
  "NULL",
  "CHECK",
  "DEFAULT",
  "UNIQUE",
  "PRIMARY",
  "REFERENCES",
  "GENERATED",
  "COLLATE",
]);

/**
 * Whether the token at `at` of a column's definition opens its next constraint: `NOT NULL` does,
 * `NOT DEFERRABLE` and `NOT ENFORCED` do not, and neither does a key's `SET NULL` or
 * `SET DEFAULT` action.
 */
export function opensColumnConstraint(
  tokens: readonly StatementToken[],
  at: number
): boolean {
  const token = tokens[at];
  if (tokens[at - 1] === "SET") return false;
  if (token === "NOT") return tokens[at + 1] === "NULL";
  return typeof token === "string" && COLUMN_CONSTRAINT_OPENERS.has(token);
}

/** The positions of `tokens` outside any parentheses at which `opens` holds. */
export function topLevelPositions(
  tokens: readonly StatementToken[],
  opens: (at: number) => boolean
): number[] {
  const positions: number[] = [];
  let depth = 0;
  tokens.forEach((token, at) => {
    if (depth === 0 && opens(at)) positions.push(at);
    if (token === "(") depth += 1;
    if (token === ")") depth = Math.max(0, depth - 1);
  });
  return positions;
}

/** Words opening a table constraint in a `CREATE TABLE` body, not a column. */
const TABLE_CONSTRAINT_WORDS = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "UNIQUE",
  "FOREIGN",
  "CHECK",
]);

/**
 * Each column an `ALTER TABLE t ADD [COLUMN] [IF NOT EXISTS] c ...` adds: its table, its name and
 * the tokens after its name. None for any other statement.
 */
export function columnsAdded(
  statement: string,
  dialect: SupportedDialect
): Array<[string, string, StatementToken[]]> {
  const altered = alteredTableOf(statement, dialect);
  if (altered === undefined) return [];
  const { table } = altered;
  return altered.clauses.flatMap(clause => {
    if (!clause.accept("ADD")) return [];
    // A constraint, index or key added is not a column, whatever it is named.
    if (!clause.accept("COLUMN") && addsAnotherElement(clause, dialect)) {
      return [];
    }
    clause.acceptCondition();
    const column = clause.name();
    return column === undefined ? [] : [[table, column, clause.rest()]];
  });
}

/** Whether what follows `ADD` is a constraint, index, key or anything else that is not a column. */
export function addsAnotherElement(
  clause: StatementCursor,
  dialect: SupportedDialect
): boolean {
  const next = clause.peek();
  return (
    typeof next === "string" &&
    (elementWord(next, dialect) || NOT_A_COLUMN.has(next))
  );
}

/**
 * Quoted names are read only as written in lower case: PostgreSQL keeps a quoted name's case, so
 * `"Posts"` is not the snapshot's `posts`, and a name in another case fails closed.
 */
export const EXACT = { exactQuotedNames: true } as const;

/** Words after `ADD` or `DROP` in an `ALTER TABLE` clause that name what follows. */
const ELEMENT_WORDS = new Set([
  "COLUMN",
  "CONSTRAINT",
  "UNIQUE",
  "PRIMARY",
  "FOREIGN",
  "CHECK",
]);

/** MySQL's further element words after `ADD` or `DROP`. */
const MYSQL_ELEMENT_WORDS = new Set(["INDEX", "KEY"]);

/** The tables a `DROP TABLE` drops; none for any other statement. */
export function droppedBy(
  statement: string,
  dialect: SupportedDialect
): string[] {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (!cursor.accept("DROP", "TABLE")) return [];
  cursor.acceptCondition();
  return cursor.names() ?? [];
}

/**
 * The tables a statement renames, as `[from, to]` pairs: `ALTER TABLE [IF EXISTS] [ONLY] a RENAME
 * TO|AS b`, or MySQL's `RENAME TABLE a TO b[, c TO d]`. Undefined for any other statement, or one
 * that does more. The one reading of a rename, for what is gone and for what is shown.
 */
export function tableRenamesOf(
  cursor: StatementCursor,
  dialect: SupportedDialect
): Array<[string, string]> | undefined {
  if (dialect === "mysql" && cursor.accept("RENAME", "TABLE")) {
    return renamePairs(cursor);
  }
  if (!cursor.accept("ALTER", "TABLE")) return undefined;
  cursor.acceptCondition();
  if (dialect === "postgresql") cursor.accept("ONLY");
  const pair = alterTableRename(cursor);
  return pair === undefined ? undefined : [pair];
}

/** After `ALTER TABLE`'s prefix: `a RENAME TO|AS b`, as the whole statement, or undefined. */
function alterTableRename(
  cursor: StatementCursor
): [string, string] | undefined {
  const from = cursor.name();
  if (from === undefined || !cursor.accept("RENAME")) return undefined;
  if (!cursor.accept("TO")) cursor.accept("AS");
  const to = cursor.name();
  return to !== undefined && cursor.done() ? [from, to] : undefined;
}

/** `a TO b[, c TO d]`, the whole rest of the statement, or undefined. */
export function renamePairs(
  cursor: StatementCursor
): Array<[string, string]> | undefined {
  const pairs: Array<[string, string]> = [];
  do {
    const from = cursor.name();
    if (from === undefined || !cursor.accept("TO")) return undefined;
    const to = cursor.name();
    if (to === undefined) return undefined;
    pairs.push([from, to]);
  } while (cursor.accept(","));
  return cursor.done() ? pairs : undefined;
}

/** The table a `CREATE TABLE` creates, or undefined for any other statement. */
export function createdTable(
  statement: string,
  dialect: SupportedDialect
): string | undefined {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (!cursor.accept("CREATE", "TABLE")) return undefined;
  cursor.acceptCondition();
  return cursor.name();
}

/** What a parenthesised group reads as once it is taken for one token (`groupsAsOne`). */
export const GROUP = "()";

/**
 * The tokens with each parenthesised group outside any other taken for one (`GROUP`): a type's
 * size, a function's arguments, an expression. What stands after a group stays where it stood, so
 * an attribute after a default written in parentheses is still read.
 */
export function groupsAsOne(
  tokens: readonly StatementToken[]
): StatementToken[] {
  const read: StatementToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token === "(") {
      if (depth === 0) read.push(GROUP);
      depth += 1;
    } else if (token === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      read.push(token);
    }
  }
  return read;
}

/** A word naming the element an `ADD` or `DROP` clause changes. */
export function elementWord(word: string, dialect: SupportedDialect): boolean {
  return (
    ELEMENT_WORDS.has(word) ||
    (dialect === "mysql" && MYSQL_ELEMENT_WORDS.has(word))
  );
}

/** A plain word read as a column's name: not a keyword of another clause. */
export function plainColumnName(word: string): boolean {
  return /^[A-Z_][A-Z0-9_$]*$/.test(word) && !NOT_A_COLUMN.has(word);
}

/** Words after `ADD` or `DROP` that change something other than a column. */
const NOT_A_COLUMN = new Set([
  "PARTITION",
  "FULLTEXT",
  "SPATIAL",
  "INDEX",
  "KEY",
  "DEFAULT",
  "EXPRESSION",
  "IDENTITY",
]);

/** Whether the next token is a word in `words`. */
export function nextIn(
  cursor: StatementCursor,
  words: ReadonlySet<string>
): boolean {
  const next = cursor.peek();
  return typeof next === "string" && words.has(next);
}
