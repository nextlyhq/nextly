/**
 * Reading `ALTER TABLE`: its clauses, by dialect, as steps.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { StatementCursor } from "../statement-cursor";

import { plainTypeStated, restated, typeChange } from "./column-types";
import { DELETING_WORDS, saysDelete, unread } from "./steps";
import type { Step, Token } from "./steps";
import { keysIn, tableNamed } from "./table-keys";
import type { TableNamed } from "./table-keys";

/** Words after `DROP` in an ALTER TABLE clause that drop no column's data. */
const DROPPED_ELEMENTS = new Set([
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "FOREIGN",
  "PRIMARY",
  "CHECK",
]);

/** Words after `ALTER` in an ALTER TABLE clause that alter no column. */
const ALTERED_ELEMENTS = new Set(["CONSTRAINT", "INDEX", "CHECK"]);

/**
 * `ALTER TABLE [IF EXISTS] [ONLY] t <clause>[, <clause>...]`: each clause's
 * steps. A clause this reading cannot place makes the whole statement
 * unread when its code may delete, and so does a schema-qualified table: the
 * table it reaches is not known.
 */
export function readAlterTable(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  cursor.acceptCondition();
  if (dialect === "postgresql") cursor.accept("ONLY");
  const altered = tableNamed(tokens.slice(cursor.at));
  if (altered === undefined || altered.qualified) {
    return readQualifiedAlter(altered, tokens, dialect);
  }
  const { table } = altered;
  const steps: Step[] = [];
  for (const clause of new StatementCursor(altered.rest).clauses()) {
    const read = readAlterClause(new StatementCursor(clause), table, dialect);
    const keys = keysIn(clause, table);
    // A clause not placed is one that may delete (`readAlterClause`).
    if (read === undefined || keys === undefined) return [unread(tokens)];
    steps.push(...read, ...keys);
  }
  return steps;
}

/**
 * An ALTER TABLE whose table is written with its schema: its clauses are not
 * read, so any word that can open one dropping or converting a column makes
 * the statement unread. The keys it adds are, on PostgreSQL: a later
 * `TRUNCATE ... CASCADE` empties this table through them, whatever their
 * action. Where the table cannot be named at all, the statement is unread.
 */
function readQualifiedAlter(
  altered: TableNamed | undefined,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  const mayDelete = tokens.some(
    token =>
      typeof token === "string" &&
      (DELETING_WORDS.has(token) || CONVERTING_WORDS.has(token))
  );
  if (mayDelete) return [unread(tokens)];
  if (dialect !== "postgresql" || !tokens.includes("REFERENCES")) return [];
  const keys =
    altered === undefined ? undefined : keysIn(altered.rest, altered.table);
  return keys ?? [unread(tokens)];
}

/** Words that open an ALTER TABLE clause converting a column's values. */
const CONVERTING_WORDS = new Set([
  "TYPE",
  "MODIFY",
  "CHANGE",
  "CONVERT",
  "PARTITION",
]);

/**
 * One ALTER TABLE clause on `table`: its steps, or undefined when it is not
 * placed and may delete. A clause not placed whose code cannot delete (an
 * option, an owner, a trigger switched) has no steps.
 */
function readAlterClause(
  clause: StatementCursor,
  table: string,
  dialect: SupportedDialect
): Step[] | undefined {
  if (clause.accept("ADD")) return readAddClause(clause, table);
  if (clause.accept("DROP")) return readDropClause(clause, table);
  if (clause.accept("RENAME")) return readRenameClause(clause, table, dialect);
  if (clause.accept("ALTER")) return readAlterColumn(clause, table);
  const inherit = readInheritClause(clause, table);
  if (inherit !== null) return inherit;
  if (dialect === "mysql") {
    const mysql = readMysqlAlterClause(clause, table);
    if (mysql !== null) return mysql;
  }
  return saysDelete(clause.rest()) ? undefined : [];
}

/**
 * PostgreSQL's `ATTACH PARTITION child` and `INHERIT parent`: a table made a
 * descendant, whose rows a later removal from its parent reaches. Undefined
 * when the other table cannot be named, null for any other clause.
 */
function readInheritClause(
  clause: StatementCursor,
  table: string
): Step[] | undefined | null {
  if (clause.accept("ATTACH", "PARTITION")) {
    const child = clause.name();
    return child === undefined
      ? undefined
      : [{ kind: "inherit", parent: table, child }];
  }
  if (clause.accept("INHERIT")) {
    const parent = clause.name();
    return parent === undefined
      ? undefined
      : [{ kind: "inherit", parent, child: table }];
  }
  return null;
}

/** What may follow `ADD` that is not a column. */
const ADDED_NOT_COLUMNS = new Set([
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "UNIQUE",
  "PRIMARY",
  "FOREIGN",
  "CHECK",
  "FULLTEXT",
  "SPATIAL",
  "PARTITION",
  "EXCLUDE",
]);

/**
 * An ALTER TABLE `ADD` clause: a column the run makes (its values are the
 * run's own). The keys it adds are read with every other (`keysIn`).
 */
function readAddClause(clause: StatementCursor, table: string): Step[] {
  const next = clause.peek();
  const column =
    clause.accept("COLUMN") ||
    typeof next !== "string" ||
    !ADDED_NOT_COLUMNS.has(next);
  if (!column) return [];
  // `IF NOT EXISTS` may find the column already there, holding live data,
  // so a conditional addition never marks it as the run's own.
  const conditional = clause.accept("IF", "NOT", "EXISTS");
  const name = clause.name();
  return name === undefined || conditional
    ? []
    : [{ kind: "add-column", table, column: name }];
}

/**
 * MySQL's own ALTER TABLE clauses that can lose values: `MODIFY` and
 * `CHANGE`, which restate a column's type, `CONVERT`, and `TRUNCATE
 * PARTITION`. Undefined for one that cannot be read, null for a clause that
 * is none of them.
 */
function readMysqlAlterClause(
  clause: StatementCursor,
  table: string
): Step[] | undefined | null {
  if (clause.accept("MODIFY")) {
    clause.accept("COLUMN");
    const column = clause.name();
    return column === undefined
      ? undefined
      : [restated(table, column, clause.rest())];
  }
  if (clause.accept("CHANGE")) return readChangeColumn(clause, table);
  // Converting the table's character set rewrites every text column, and
  // discarding the tablespace leaves the table without its data file.
  if (clause.isWord("CONVERT") || clause.isWord("DISCARD")) return undefined;
  if (clause.accept("TRUNCATE", "PARTITION")) {
    return [{ kind: "rows", table, reach: "none", removal: "partition" }];
  }
  return null;
}

/**
 * MySQL's `CHANGE [COLUMN] from to <type>`: it restates the column's type, so
 * its values are judged as a type change; under a new name the old one is
 * gone as well.
 */
function readChangeColumn(
  clause: StatementCursor,
  table: string
): Step[] | undefined {
  clause.accept("COLUMN");
  const from = clause.name();
  const to = clause.name();
  if (from === undefined || to === undefined) return undefined;
  const changed: Step[] = [restated(table, from, clause.rest())];
  if (from !== to) changed.push({ kind: "rename-column", table, from, to });
  return changed;
}

/**
 * `DROP [COLUMN] [IF EXISTS] c [CASCADE|RESTRICT]`, a column. A constraint,
 * index or key drops no data; MySQL's `DROP PARTITION` drops the partition's
 * rows. Anything else is not placed.
 */
function readDropClause(
  clause: StatementCursor,
  table: string
): Step[] | undefined {
  if (clause.accept("PARTITION")) {
    return [{ kind: "rows", table, reach: "none", removal: "partition" }];
  }
  const explicit = clause.accept("COLUMN");
  const next = clause.peek();
  if (!explicit && typeof next === "string" && DROPPED_ELEMENTS.has(next)) {
    return [];
  }
  clause.acceptCondition();
  const column = clause.name();
  if (column === undefined) return undefined;
  if (!clause.accept("CASCADE")) clause.accept("RESTRICT");
  return clause.done() ? [{ kind: "drop-column", table, column }] : undefined;
}

/**
 * `RENAME TO|AS u` (MySQL also bare `RENAME u`), the table; `RENAME [COLUMN]
 * a TO b`, a column; a constraint, index or key renamed, nothing.
 */
function readRenameClause(
  clause: StatementCursor,
  table: string,
  dialect: SupportedDialect
): Step[] | undefined {
  if (clause.accept("TO") || clause.accept("AS")) {
    const to = clause.name();
    return to === undefined
      ? undefined
      : [{ kind: "rename-table", from: table, to }];
  }
  if (
    clause.accept("CONSTRAINT") ||
    clause.accept("INDEX") ||
    clause.accept("KEY")
  ) {
    return [];
  }
  return readRenameColumn(clause, table, dialect);
}

/**
 * `RENAME [COLUMN] from TO to`, a column renamed; MySQL's bare
 * `RENAME name` renames the table instead.
 */
function readRenameColumn(
  clause: StatementCursor,
  table: string,
  dialect: SupportedDialect
): Step[] | undefined {
  const explicit = clause.accept("COLUMN");
  const from = clause.name();
  if (from === undefined) return undefined;
  if (dialect === "mysql" && !explicit && clause.done()) {
    return [{ kind: "rename-table", from: table, to: from }];
  }
  if (!clause.accept("TO")) return undefined;
  const to = clause.name();
  return to === undefined
    ? undefined
    : [{ kind: "rename-column", table, from, to }];
}

/**
 * `ALTER [COLUMN] c [SET DATA] TYPE ...`, a type change; any other change of
 * a column (its default, nullability, statistics) keeps its values.
 */
function readAlterColumn(
  clause: StatementCursor,
  table: string
): Step[] | undefined {
  const next = clause.peek();
  if (typeof next === "string" && ALTERED_ELEMENTS.has(next)) return [];
  clause.accept("COLUMN");
  const column = clause.name();
  if (column === undefined) return undefined;
  return clause.accept("TYPE") || clause.accept("SET", "DATA", "TYPE")
    ? [typeChange(table, column, plainTypeStated(clause.rest(), column))]
    : [];
}
