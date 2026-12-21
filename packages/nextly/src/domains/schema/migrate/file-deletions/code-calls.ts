/**
 * Statements that call or define code: which tables a call to the site's
 * own functions may reach, and which statements only define code.
 */

import { CODE_WORDS, labelOf } from "./steps";
import type { Step, Token } from "./steps";
import { tableNamed } from "./table-keys";

/** First letters of a function's name, as the tokenizer upper-cases it. */
const FUNCTION_NAME = /^[A-Z_][A-Z0-9_$.]*$/;

/**
 * What a statement defines rather than runs: the code of a function,
 * procedure or trigger, or a view's query, none of which runs now.
 */
const DEFINITION_FORMS = new Set([
  "FUNCTION",
  "PROCEDURE",
  "TRIGGER",
  "VIEW",
  "RULE",
]);

/**
 * The functions a statement calls, by the names it writes them with,
 * lower-cased and qualified as written: a name, plain or quoted, directly
 * before `(`, that does not stand where only a table's name can
 * (`namesTable`). Whether one may delete is a fact about the database
 * (`mayDeleteThrough`), asked by the walk. A statement that only defines
 * code (a function, procedure, trigger or view) calls nothing now. An
 * escaped quoted name (`U&"…"`) reads as a qualified one, which may delete.
 */
export function readCalls(tokens: readonly Token[]): Step | undefined {
  // A procedural statement already stands for whatever it runs.
  if (typeof tokens[0] === "string" && CODE_WORDS.has(tokens[0]))
    return undefined;
  if (tokens[0] === "CREATE" && definesCode(tokens)) return undefined;
  if (namesCodeOnly(tokens)) return undefined;
  const names = tokens.flatMap((token, at) =>
    tokens[at + 1] === "(" && !namesTable(tokens, at)
      ? calledName(tokens, at)
      : []
  );
  return names.length === 0
    ? undefined
    : {
        kind: "calls",
        names,
        description: `${labelOf(tokens)} (calls a function, may delete data)`,
      };
}

/**
 * Whether the name ending at `at`, directly before `(`, stands where only a
 * table's name can: after REFERENCES, or as the table a CREATE TABLE makes or
 * a CREATE INDEX is on. The list after it is columns, where any call is still
 * one.
 */
function namesTable(tokens: readonly Token[], at: number): boolean {
  const start = nameStart(tokens, at);
  const rest = tableNamed(tokens.slice(start))?.rest;
  if (rest === undefined || tokens.length - rest.length !== at + 1)
    return false;
  if (tokens[start - 1] === "REFERENCES") return keysAreRead(tokens);
  if (tokens[0] !== "CREATE") return false;
  const head = tokens.slice(1, start);
  return head.every(isTableCreationWord)
    ? head.includes("TABLE")
    : indexOn(head);
}

/**
 * Whether every key of a statement is read (`keysIn`), or leaves it unread:
 * an ALTER TABLE, or a CREATE TABLE that replaces nothing. In any other
 * statement a referenced table still counts as a call, so a key in it is not
 * passed over without a word.
 */
function keysAreRead(tokens: readonly Token[]): boolean {
  if (tokens[0] === "ALTER") return tokens[1] === "TABLE";
  const made = tokens.findIndex((token, at) => at > 0 && token === "TABLE");
  return (
    tokens[0] === "CREATE" &&
    made > 0 &&
    tokens.slice(1, made).every(token => READ_CREATION_WORDS.has(token))
  );
}

/** Words between CREATE and TABLE of a creation whose keys are read. */
const READ_CREATION_WORDS = new Set<Token>(["TEMPORARY", "TEMP", "UNLOGGED"]);

/** Where the name ending at `at` starts, before any qualifier: one of its own, or a word ending in its dot. */
function nameStart(tokens: readonly Token[], at: number): number {
  let start = at;
  for (;;) {
    const before = tokens[start - 1];
    if (before === ".") start -= 2;
    else if (typeof before === "string" && /^[^.].*\.$/.test(before))
      start -= 1;
    else return start;
  }
}

/** Words between CREATE and the name of the table it makes. */
const TABLE_CREATION_WORDS = new Set([
  "GLOBAL",
  "LOCAL",
  "TEMPORARY",
  "TEMP",
  "UNLOGGED",
  "TABLE",
  "IF",
  "NOT",
  "EXISTS",
]);

const isTableCreationWord = (token: Token): boolean =>
  typeof token === "string" && TABLE_CREATION_WORDS.has(token);

/** Words between CREATE and INDEX. */
const INDEX_CREATION_WORDS = new Set(["UNIQUE", "FULLTEXT", "SPATIAL"]);

/** Whether a creation's words up to a name are `[UNIQUE] INDEX ... ON [ONLY]`: the name is its table's. */
function indexOn(head: readonly Token[]): boolean {
  const kind = head[0];
  const index =
    typeof kind === "string" && INDEX_CREATION_WORDS.has(kind) ? 1 : 0;
  if (head[index] !== "INDEX") return false;
  return head.at(-1) === "ONLY" ? head.at(-2) === "ON" : head.at(-1) === "ON";
}

/** First words of a statement that names code (a signature, a grant) without running it. */
const CALL_FREE_FORMS = new Set(["DROP", "COMMENT", "GRANT", "REVOKE"]);

/** Whether a statement only names a function: drops, comments on, grants on or alters one. */
function namesCodeOnly(tokens: readonly Token[]): boolean {
  const first = tokens[0];
  if (typeof first === "string" && CALL_FREE_FORMS.has(first)) return true;
  return (
    first === "ALTER" && (tokens[1] === "FUNCTION" || tokens[1] === "PROCEDURE")
  );
}

/**
 * Whether a CREATE statement defines code rather than running it, its kind
 * among its first words (after `OR REPLACE`, or MySQL's `DEFINER = user`).
 * A materialized view runs its query now, so it is not one.
 */
function definesCode(tokens: readonly Token[]): boolean {
  const head = tokens.slice(1, 8);
  if (head.includes("MATERIALIZED")) return false;
  return head.some(
    token => typeof token === "string" && DEFINITION_FORMS.has(token)
  );
}

/** The name a call at `at` writes, lower-cased, with any qualifier; none for a word that is not a name. */
function calledName(tokens: readonly Token[], at: number): string[] {
  const name = nameAt(tokens[at]);
  if (name === undefined) return [];
  if (tokens[at - 1] !== ".") return [name];
  const qualifier = nameAt(tokens[at - 2]);
  return [`${qualifier ?? "?"}.${name}`];
}

/** A token as a function name, lower-cased: a plain word, or a quoted name (an escaped one stands as qualified). */
function nameAt(token: Token | undefined): string | undefined {
  if (typeof token === "string") {
    return FUNCTION_NAME.test(token) ? token.toLowerCase() : undefined;
  }
  if (token?.name === undefined) return undefined;
  return token.escaped === true
    ? `?.${token.name.toLowerCase()}`
    : token.name.toLowerCase();
}
