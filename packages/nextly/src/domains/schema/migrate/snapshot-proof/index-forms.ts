/**
 * The index forms a snapshot cannot show: an index, key or exclusion of a kind
 * it does not record, or one that states a direction, a NULL order or a
 * method; and reading an index's kind words and name.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { StatementCursor, StatementToken } from "../statement-cursor";

import {
  columnDefinitions,
  columnsAdded,
  createdBodyOf,
  opensColumnConstraint,
  topLevelPositions,
} from "./statement-parts";

/**
 * Words that open an index, key or exclusion a table declares as an element of its own, in a
 * `CREATE TABLE` body or after `ALTER TABLE ... ADD`, on each dialect.
 */
export const TABLE_INDEX_WORDS: Record<
  SupportedDialect,
  ReadonlySet<string>
> = {
  mysql: new Set(["INDEX", "KEY", "UNIQUE", "PRIMARY", "FULLTEXT", "SPATIAL"]),
  postgresql: new Set(["UNIQUE", "PRIMARY", "EXCLUDE"]),
  sqlite: new Set(["UNIQUE", "PRIMARY"]),
};

/** Kinds of index no snapshot records at all: full-text, spatial and exclusion. */
const UNRECORDED_INDEX_KINDS = new Set(["FULLTEXT", "SPATIAL", "EXCLUDE"]);

/** Words naming an index's kind, before its name and definition. */
const INDEX_KIND_WORDS = new Set([
  "FOREIGN",
  "UNIQUE",
  "PRIMARY",
  "KEY",
  "INDEX",
  "FULLTEXT",
  "SPATIAL",
  "EXCLUDE",
]);

/**
 * Whether a `CREATE TABLE` declares in its body an index the snapshot cannot show
 * (`tableIndexStatesMore`), on any dialect: read as `CREATE INDEX` and `ALTER TABLE ... ADD`
 * are, so one form answers the same however it is written.
 */
export function declaresIndexBeyondSnapshot(
  statement: string,
  dialect: SupportedDialect
): boolean {
  const elements = createdBodyOf(statement, dialect)?.clauses ?? [];
  return (
    elements.some(clause => tableIndexStatesMore(clause, dialect)) ||
    columnDefinitions(statement, dialect).some(([, definition]) =>
      columnKeyStatesMore(definition)
    )
  );
}

/**
 * Whether a column's definition declares on the column a unique or primary key that states a
 * direction, a NULL order (`NULLS NOT DISTINCT`) or a method: `c text UNIQUE NULLS NOT DISTINCT`,
 * SQLite's `id integer PRIMARY KEY DESC`. Each key's words run from its kind to the column's next
 * constraint.
 */
function columnKeyStatesMore(definition: readonly StatementToken[]): boolean {
  const opened = topLevelPositions(definition, at =>
    opensColumnConstraint(definition, at)
  );
  return opened.some((at, k) => {
    const kind = definition[at];
    if (kind !== "UNIQUE" && kind !== "PRIMARY") return false;
    const end = opened[k + 1] ?? definition.length;
    return statesIndexOrder(definition.slice(at + 1, end));
  });
}

/** Whether a statement adds a column whose definition declares such a key (`columnKeyStatesMore`). */
export function addsColumnKeyStatingMore(
  statement: string,
  dialect: SupportedDialect
): boolean {
  return columnsAdded(statement, dialect).some(([, , definition]) =>
    columnKeyStatesMore(definition)
  );
}

/**
 * One table element, `CONSTRAINT n` first or not: an index, key or exclusion of a kind no
 * snapshot records, or one that states a direction, a NULL order (`NULLS NOT DISTINCT`
 * included) or a method (`statesIndexOrder`). False for a column or any other element.
 */
export function tableIndexStatesMore(
  clause: StatementCursor,
  dialect: SupportedDialect
): boolean {
  if (clause.accept("CONSTRAINT")) skipConstraintName(clause);
  const opens = tableIndexOpening(clause, dialect);
  if (opens === undefined) return false;
  return (
    UNRECORDED_INDEX_KINDS.has(opens) ||
    statesIndexOrder(indexDefinitionOf(clause, dialect))
  );
}

/**
 * The word a table element opens with where it is an index, key or exclusion on `dialect`, or
 * undefined for a column. PostgreSQL lets a column be named `exclude`: an exclusion is
 * `EXCLUDE USING ...` or `EXCLUDE (...)`.
 */
function tableIndexOpening(
  clause: StatementCursor,
  dialect: SupportedDialect
): string | undefined {
  const opens = clause.peek();
  if (typeof opens !== "string" || !TABLE_INDEX_WORDS[dialect].has(opens)) {
    return undefined;
  }
  const after = clause.peek(1);
  if (opens === "EXCLUDE" && after !== "USING" && after !== "(") {
    return undefined;
  }
  return opens;
}

/**
 * Reads past the name after `CONSTRAINT`, where there is one: MySQL lets it be left out
 * (`CONSTRAINT UNIQUE (c)`), so a kind word next is the key's own unless another kind word
 * follows it.
 */
function skipConstraintName(clause: StatementCursor): void {
  if (!isIndexKind(clause.peek()) || isIndexKind(clause.peek(1))) clause.name();
}

/**
 * The tokens of an index or key after its kind words and, on MySQL, after the index's own
 * optional name (`INDEX nulls (c)`, `UNIQUE KEY n USING BTREE (c)`): what `statesIndexOrder`
 * reads, so an unquoted name such as `nulls` is not taken for an order. With no kind word
 * first, the whole rest.
 */
export function indexDefinitionOf(
  clause: StatementCursor,
  dialect: SupportedDialect
): StatementToken[] {
  indexHeadOf(clause, dialect);
  return clause.rest();
}

/**
 * Reads an index's kind words and, on MySQL, the index's own optional name after them
 * (`UNIQUE KEY n`, `FOREIGN KEY n`): the one reading of both, for the named-object reader and the
 * definition reader alike. The name is undefined where none is written.
 */
export function indexHeadOf(
  clause: StatementCursor,
  dialect: SupportedDialect
): { kinds: string[]; name?: string } {
  const kinds: string[] = [];
  for (let next = clause.peek(); isIndexKind(next); next = clause.peek()) {
    clause.accept(next);
    kinds.push(next);
  }
  const named =
    dialect === "mysql" &&
    kinds.length > 0 &&
    clause.peek() !== "(" &&
    !clause.isWord("USING");
  return { kinds, name: named ? clause.name() : undefined };
}

/** Whether a token is a word naming an index's kind (`INDEX_KIND_WORDS`). */
const isIndexKind = (token: StatementToken | undefined): token is string =>
  typeof token === "string" && INDEX_KIND_WORDS.has(token);

/** Words of an index definition that say how its keys are ordered. */
const INDEX_ORDER_WORDS = new Set(["ASC", "DESC", "NULLS"]);

/**
 * Whether an index definition states a direction, a NULL order or a method other than the
 * default: none is recorded by a snapshot, so a statement that states one changes what no
 * snapshot shows. `USING btree`, the default written out, states nothing.
 */
export function statesIndexOrder(tokens: readonly StatementToken[]): boolean {
  return tokens.some(
    (token, at) =>
      typeof token === "string" &&
      (INDEX_ORDER_WORDS.has(token) ||
        (token === "USING" && tokens[at + 1] !== "BTREE"))
  );
}
