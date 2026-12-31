/**
 * Table names and the foreign keys a statement declares or adds.
 */

import { StatementCursor } from "../statement-cursor";

import type { KeyAction, Step, Token } from "./steps";

/** A foreign key the list adds. */
export type AddedKey = Extract<Step, { kind: "add-key" }>;

/**
 * Every foreign key `tokens` (an ALTER TABLE clause, or a CREATE TABLE from
 * its body on) gives `table`: one for each REFERENCES, however the statement
 * writes the key, so none is passed over. Undefined when one cannot be read.
 */
export function keysIn(
  tokens: readonly Token[],
  table: string
): AddedKey[] | undefined {
  const keys: AddedKey[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    if (tokens[at] !== "REFERENCES") continue;
    const key = keyAt(tokens, at, table);
    if (key === undefined) return undefined;
    keys.push(key);
  }
  return keys;
}

/**
 * The key whose REFERENCES is at `at`. One with no ON DELETE action is a key
 * too, since PostgreSQL's `TRUNCATE ... CASCADE` follows it. A parent written
 * with its schema (PostgreSQL) or database (MySQL) is left undecided: the name
 * may reach the app's own table, one the list renamed there, or one a cascade
 * from the app's reaches. Undefined when the parent cannot be read, or the
 * columns an action blanks.
 */
function keyAt(
  tokens: readonly Token[],
  at: number,
  table: string
): AddedKey | undefined {
  const parent = tableNamed(tokens.slice(at + 1));
  if (parent === undefined) return undefined;
  const onDelete = keyAction(itemFrom(parent.rest));
  const columns = keyColumns(itemBefore(tokens, at));
  const blanks = onDelete === "set null" || onDelete === "set default";
  if (columns === undefined && blanks) return undefined;
  return {
    kind: "add-key",
    table,
    columns: columns ?? [],
    references: parent.qualified ? undefined : parent.table,
    onDelete,
  };
}

/** The rest of a list's item: up to its comma, or the parenthesis closing the list. */
function itemFrom(tokens: readonly Token[]): readonly Token[] {
  let depth = 0;
  const end = tokens.findIndex(token => {
    if (token === "(") depth += 1;
    if (token === ")") depth -= 1;
    return depth < 0 || (token === "," && depth === 0);
  });
  return end === -1 ? tokens : tokens.slice(0, end);
}

/** A list's item up to `at`: from its comma, or the parenthesis opening the list. */
function itemBefore(tokens: readonly Token[], at: number): readonly Token[] {
  let depth = 0;
  let start = at;
  for (; start > 0; start -= 1) {
    const token = tokens[start - 1];
    if (token === ")") depth += 1;
    if (token === "(") depth -= 1;
    if (depth < 0 || (token === "," && depth === 0)) break;
  }
  return tokens.slice(start, at);
}

/** The columns a key's item, up to its REFERENCES, puts it on; undefined when they cannot be read. */
function keyColumns(item: readonly Token[]): string[] | undefined {
  const foreign = item.findIndex(
    (token, at) => token === "FOREIGN" && item[at + 1] === "KEY"
  );
  if (foreign === -1) return columnKeyed(new StatementCursor(item));
  const key = new StatementCursor(item.slice(foreign + 2));
  // MySQL may name the key's index before its columns.
  if (!key.isWord("(")) key.name();
  if (!key.accept("(")) return undefined;
  const columns = key.names();
  return key.accept(")") ? columns : undefined;
}

/** The column whose own definition an item is; undefined for one MySQL restates. */
function columnKeyed(item: StatementCursor): string[] | undefined {
  if (item.isWord("MODIFY") || item.isWord("CHANGE")) return undefined;
  item.accept("ADD");
  item.accept("COLUMN");
  item.accept("IF", "NOT", "EXISTS");
  const column = item.name();
  return column === undefined ? undefined : [column];
}

/** A table's name where a statement writes one, and what follows it. */
export interface TableNamed {
  /** Lower-cased, with its schema or database (`s.t`) where it is written so. */
  table: string;
  qualified: boolean;
  rest: readonly Token[];
}

/**
 * The table `tokens` starts with, its name's parts quoted or not, one by one;
 * undefined for a name in a form not read (three parts, an escaped name).
 */
export function tableNamed(tokens: readonly Token[]): TableNamed | undefined {
  // A dot is part of an unquoted word (`AUTH.USERS`, or `AUTH.` before a
  // quoted name): each part is set apart, with the token it came from.
  const parts = tokens.slice(0, 5).flatMap((token, from) =>
    typeof token === "string"
      ? token
          .split(/(\.)/)
          .filter(part => part !== "")
          .map(part => ({ part: part as Token, from }))
      : [{ part: token, from }]
  );
  const cursor = new StatementCursor(parts.map(({ part }) => part));
  const qualified = cursor.qualifiedName();
  const name = qualified?.name ?? cursor.name();
  if (name === undefined) return undefined;
  return {
    table: qualified === undefined ? name : `${qualified.qualifier}.${name}`,
    qualified: qualified !== undefined,
    rest: tokens.slice((parts[cursor.at - 1]?.from ?? 0) + 1),
  };
}

/** The ON DELETE action a key's clause names; none when it names none. */
function keyAction(tokens: readonly Token[]): KeyAction {
  for (let at = 0; at + 2 < tokens.length; at += 1) {
    if (tokens[at] !== "ON" || tokens[at + 1] !== "DELETE") continue;
    const action = tokens[at + 2];
    if (action === "CASCADE") return "cascade";
    if (action !== "SET") return "none";
    if (tokens[at + 3] === "NULL") return "set null";
    return tokens[at + 3] === "DEFAULT" ? "set default" : "none";
  }
  return "none";
}
