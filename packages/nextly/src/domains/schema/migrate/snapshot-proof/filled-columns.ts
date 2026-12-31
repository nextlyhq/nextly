/**
 * Columns whose values the live database is asked about: the nullable
 * columns a statement fills with a default, and the MySQL columns a statement
 * restates.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { collationStatedIn, settingsResetBy } from "../restated-collation";
import type { StatementToken } from "../statement-cursor";
import type { LiveSchemaWithColumnFacts } from "../statement-judgement";

import { whereItEnds } from "./column-ends";
import type { FilledColumn } from "./proof-context";
import { ownRowsCopy } from "./sqlite-rebuild";
import {
  alteredTableOf,
  columnDefinitions,
  columnsAdded,
  createdTable,
  groupsAsOne,
} from "./statement-parts";

/**
 * The columns a MySQL `ALTER TABLE` restates, each under the name the statement leaves it with:
 * `MODIFY [COLUMN] c ...` and `CHANGE [COLUMN] a b ...`, with the collation the restatement
 * itself names, lower-cased, where it names one at its top level. None on another dialect.
 */
function restatedColumns(
  statement: string,
  dialect: SupportedDialect
): Array<FilledColumn & { collation?: string }> {
  const altered = dialect === "mysql" && alteredTableOf(statement, dialect);
  if (altered === false || altered === undefined) return [];
  const { table } = altered;
  return altered.clauses.flatMap(clause => {
    const renames = clause.accept("CHANGE");
    if (!renames && !clause.accept("MODIFY")) return [];
    clause.accept("COLUMN");
    clause.acceptCondition();
    const named = clause.name();
    const column = renames ? clause.name() : named;
    if (column === undefined) return [];
    const collation = collationStatedIn(groupsAsOne(clause.rest()));
    return [
      { table, column, ...(collation === undefined ? {} : { collation }) },
    ];
  });
}

/**
 * How the columns a statement restates stand in the live database, each asked about where the
 * rest of the file leaves it (`whereItEnds`): `keeps` where one holds a setting the statement
 * would put back (the file was not run, so the column still has it, and a database the file did
 * run on does not); `unshown` where one is on a table whose column settings cannot all be read
 * (`LiveColumnFacts.settingsReadable`), so nothing shows what it holds; `as-left` otherwise, and
 * for any other statement.
 */
export function restatedColumnsStand(
  statement: string,
  later: readonly string[],
  dialect: SupportedDialect,
  schema: LiveSchemaWithColumnFacts
): "as-left" | "keeps" | "unshown" {
  const ends = restatedColumns(statement, dialect).flatMap(restated => {
    const end = whereItEnds(restated, later, dialect, "settings");
    return end === undefined ? [] : [{ ...end, stated: restated.collation }];
  });
  if (ends.some(end => !schema.settingsReadable(end.table))) return "unshown";
  return ends.some(
    end =>
      settingsResetBy(
        schema.untrackedSettings(end.table, end.column),
        end.stated
      ).length > 0
  )
    ? "keeps"
    : "as-left";
}

/**
 * For each statement, the nullable columns it fills with a default in every row its table holds:
 * `ALTER TABLE ... ADD [COLUMN] c ... DEFAULT <value>`, and a SQLite rebuild's copy, for each
 * column of the twin it leaves to its default (`ownRowsCopy`). A NOT NULL column holds no NULL to
 * find, so it is not counted.
 */
export function columnsFilledBy(
  statements: readonly string[],
  dialect: SupportedDialect
): FilledColumn[][] {
  return statements.map(statement => {
    const copy = ownRowsCopy(statement, dialect);
    if (copy === undefined) return columnsAddedWithDefault(statement, dialect);
    const create = statements.find(
      other => createdTable(other, dialect) === copy.twin
    );
    return create === undefined
      ? []
      : twinColumnsLeftToDefault(create, copy, dialect);
  });
}

/** The columns of a rebuild's twin with a default that its copy leaves out: filled by it. */
function twinColumnsLeftToDefault(
  create: string,
  copy: { twin: string; columns: string[] },
  dialect: SupportedDialect
): FilledColumn[] {
  // Under the twin's own name: the rename that moves it into place is followed like any other.
  const table = copy.twin;
  return columnDefinitions(create, dialect)
    .filter(
      ([column, tail]) =>
        !copy.columns.includes(column) && fillsWithDefault(tail)
    )
    .map(([column]) => ({ table, column }));
}

/** `ALTER TABLE t ADD [COLUMN] [IF NOT EXISTS] c ... DEFAULT <value>` clauses, nullable ones. */
function columnsAddedWithDefault(
  statement: string,
  dialect: SupportedDialect
): FilledColumn[] {
  return columnsAdded(statement, dialect)
    .filter(([, , tail]) => fillsWithDefault(tail))
    .map(([table, column]) => ({ table, column }));
}

/**
 * Whether a column definition's tail gives it a default other than NULL while leaving it nullable:
 * the rows it fills could have been left NULL by another way to the same schema.
 */
function fillsWithDefault(tail: readonly StatementToken[]): boolean {
  const at = tail.indexOf("DEFAULT");
  if (at === -1 || tail[at + 1] === "NULL") return false;
  const notNull = tail.some(
    (token, i) => token === "NOT" && tail[i + 1] === "NULL"
  );
  return !notNull && !tail.includes("PRIMARY");
}
