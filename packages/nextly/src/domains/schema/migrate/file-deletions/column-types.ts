/**
 * Whether a column's changed type or collation keeps every value it holds.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { keepsEveryStringValue } from "../../pipeline/classifier/type-widening";
import { StatementCursor } from "../statement-cursor";

import type { FactSource } from "./facts";
import type { Step, Token } from "./steps";

/** Words that end a column definition's declared type: its first constraint. */
const COLUMN_CONSTRAINT_WORDS = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "NOT",
  "NULL",
  "UNIQUE",
  "CHECK",
  "DEFAULT",
  "COLLATE",
  "REFERENCES",
  "GENERATED",
  "AS",
]);

/** A change of `column`'s type, with the type it is given when that is all the change states. */
export function typeChange(
  table: string,
  column: string,
  to: string | undefined
): Extract<Step, { kind: "column" }> {
  return to === undefined
    ? { kind: "column", table, column }
    : { kind: "column", table, column, to };
}

/**
 * MySQL's `MODIFY` or `CHANGE` of `column`, from the tokens of its new
 * definition: a type change that also sets its nullability, NOT NULL where the
 * definition says `NOT NULL` or `PRIMARY KEY` (which implies it), else
 * nullable.
 */
export function restated(
  table: string,
  column: string,
  definition: readonly Token[]
): Step {
  const notNull = definition.some(
    (token, at) =>
      token === "PRIMARY" || (token === "NOT" && definition[at + 1] === "NULL")
  );
  // The collation is judged apart (`collationKeepsValues`), the rest as any restatement.
  const stated = collationStated(definition);
  return {
    ...typeChange(
      table,
      column,
      plainTypeStated(stated?.rest ?? definition, column)
    ),
    ...(stated === undefined ? {} : { collation: stated.collation }),
    notNull,
  };
}

/**
 * The column collation a MySQL restatement names (`COLLATE <name>` at the top level of its
 * definition), lower-cased, and the definition without it. Undefined for a definition naming
 * none, naming one more than once, or naming one inside an expression (a DEFAULT's), which is
 * not the column's: such a definition is judged whole, as one that converts its values.
 */
function collationStated(
  definition: readonly Token[]
): { collation: string; rest: Token[] } | undefined {
  let depth = 0;
  let at = -1;
  for (const [index, token] of definition.entries()) {
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (token === "COLLATE") {
      if (depth !== 0 || at !== -1) return undefined;
      at = index;
    }
  }
  const name = definition[at + 1];
  if (at === -1 || typeof name !== "string" || !/^\w+$/.test(name)) {
    return undefined;
  }
  return {
    collation: name.toLowerCase(),
    rest: [...definition.slice(0, at), ...definition.slice(at + 2)],
  };
}

/**
 * A collation's name as one of its character set's binary collations: `<set>_bin` (PAD SPACE),
 * and the NO PAD ones, MySQL 8.0.17's `<set>_0900_bin` and MariaDB's `<set>_nopad_bin`.
 */
const BINARY_COLLATION = /^([a-z0-9]+)_(?:0900_|nopad_)?bin$/;

/**
 * Whether a MySQL restatement naming `collation` keeps every value of a column whose collation
 * stands as `before`: `collation` is a binary collation of the character set the column has,
 * so no stored value is converted (the column keeps its set) and none is changed (a collation
 * says only how values compare). A collation's name begins with its character set's, which is
 * how `before` names the set.
 *
 * Only a move to a binary collation, which compares by the stored characters, is kept: a move to
 * any other (case- or accent-insensitive) may make two values that differ only by case one key,
 * which a unique index then refuses. A NO PAD binary one (`_0900_bin`, `_nopad_bin`) tells apart
 * every two values any collation of the set did. `<set>_bin` ignores trailing spaces, as every
 * collation but the NO PAD ones does, so two values differing only by them, which a NO PAD
 * collation tells apart, compare equal after: where a unique index holds both, the MODIFY fails
 * on MySQL's duplicate-entry error, which names the value, and changes nothing.
 *
 * `before` undefined: not known, judged by `unseen`; null: the list itself gave the column a
 * collation whose name it does not state (a restatement naming none takes the table's default).
 */
function collationKeepsValues(
  collation: string,
  before: string | null | undefined,
  unseen: "column" | "deferred"
): boolean {
  const binaryOf = BINARY_COLLATION.exec(collation)?.[1];
  if (binaryOf === undefined) return false;
  if (before === undefined) return unseen === "deferred";
  return before !== null && before.startsWith(`${binaryOf}_`);
}

/**
 * Whether a column change keeps every value of a column that stands as
 * `before`: a string column widened (`keepsEveryStringValue`) with nothing
 * else converting it, that makes no nullable column NOT NULL (a server not in
 * strict mode turns its NULLs into empty strings), and on MySQL in its table's
 * default character set (`keepsCharacterSet`), which the restated column
 * takes. A type, nullability or character set not known keeps nothing. A
 * change that keeps the live type, character set and collation (`typeKept`)
 * is judged by its nullability alone.
 */
export function keepsEveryValue(
  before: ColumnState,
  change: Extract<Step, { kind: "column" }>,
  dialect: SupportedDialect,
  facts: Pick<FactSource, "unseenCollation"> & {
    keepsCharacterSet: () => boolean | undefined;
  }
): boolean {
  if (change.notNull === true && before.notNull !== true) return false;
  if (change.typeKept === true) return true;
  if (change.to === undefined || before.type === undefined) return false;
  if (dialect === "mysql") {
    // A restatement naming a collation takes that collation's character set rather than the
    // table's, so it keeps the values only where the collation does (`collationKeepsValues`).
    const kept =
      change.collation === undefined
        ? facts.keepsCharacterSet() === true
        : collationKeepsValues(
            change.collation,
            before.collation,
            facts.unseenCollation
          );
    if (!kept) return false;
  }
  return keepsEveryStringValue(before.type, change.to, dialect);
}

/**
 * A live column as the list has left it so far: its type, nullability and, on MySQL, its
 * collation (null where the list gave it one it does not name), each undefined where unknown.
 */
export interface ColumnState {
  type: string | undefined;
  notNull: boolean | undefined;
  collation?: string | null | undefined;
}

/** Words of a column's restated definition that convert its values whatever its type (a collation named alone is read apart, `collationStated`). */
const CONVERTING_ATTRIBUTES = new Set(["CHARACTER", "CHARSET", "COLLATE"]);

/**
 * The type a type-changing clause gives `column`, spelled for comparison, when
 * the clause states nothing else that converts a value: no character set or
 * collation, and for PostgreSQL's `USING` only the column itself, plainly cast
 * to that type. Undefined otherwise, and the change is judged as any type
 * change is.
 */
export function plainTypeStated(
  tokens: readonly Token[],
  column: string
): string | undefined {
  const at = tokens.indexOf("USING");
  const stated = at === -1 ? tokens : tokens.slice(0, at);
  if (
    stated.some(
      token => typeof token === "string" && CONVERTING_ATTRIBUTES.has(token)
    )
  ) {
    return undefined;
  }
  const type = declaredType(stated);
  if (type === undefined || type === "") return undefined;
  if (at === -1) return type;
  const using = new StatementCursor(tokens.slice(at + 1));
  if (using.name() !== column) return undefined;
  // A quoted unit in the cast (a string, a name) makes it no plain cast.
  const cast: string[] = [];
  for (const token of using.rest()) {
    if (typeof token !== "string") return undefined;
    cast.push(token);
  }
  const spelled = typeSpelling(cast.join(""));
  return spelled === "" || spelled === `::${type}` ? type : undefined;
}

/**
 * A declared type spelled for comparison: lower-cased, without spaces — the
 * spelling `PRAGMA table_info` reports for it, lower-cased, compares equal.
 */
export function typeSpelling(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

/**
 * A column definition's declared type — every token before its first
 * constraint — spelled for comparison, or undefined when a quoted unit is
 * part of it, which this spelling cannot compare.
 */
export function declaredType(tokens: readonly Token[]): string | undefined {
  const type: string[] = [];
  for (const token of tokens) {
    if (typeof token !== "string") return undefined;
    if (COLUMN_CONSTRAINT_WORDS.has(token)) break;
    type.push(token);
  }
  return typeSpelling(type.join(""));
}
