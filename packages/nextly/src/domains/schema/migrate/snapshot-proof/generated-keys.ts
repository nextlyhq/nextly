/**
 * The keys a statement has the database assign (serial types and identity
 * columns), and whether the live table assigns them the same way.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { StatementToken } from "../statement-cursor";
import type { LiveSchemaWithColumnFacts } from "../statement-judgement";

import { whereItEnds } from "./column-ends";
import type { FilledColumn } from "./proof-context";
import {
  columnDefinitions,
  columnsAdded,
  createdTable,
  hasRun,
  outsideParentheses,
} from "./statement-parts";

/** PostgreSQL's types that create a sequence the column owns and default to it. */
const SERIAL_TYPES = new Set([
  "SERIAL",
  "BIGSERIAL",
  "SMALLSERIAL",
  "SERIAL2",
  "SERIAL4",
  "SERIAL8",
]);

/** A PostgreSQL identity column's mode: whether a written value is refused or taken. */
type IdentityMode = "always" | "by-default";

/** A column a statement has the database assign, with its identity mode where it declares one. */
interface DeclaredKey extends FilledColumn {
  identity?: IdentityMode;
}

/**
 * Whether a column definition's tail has the database assign its value: PostgreSQL's serial types
 * and identity columns (`AS IDENTITY`), MySQL's `AUTO_INCREMENT`, its `SERIAL` type and its
 * `SERIAL DEFAULT VALUE` attribute. Read outside parentheses, so a name inside a check or a
 * reference is not taken for one. SQLite declares none: an `INTEGER PRIMARY KEY` is the rowid
 * whatever else the table says.
 */
function declaresGeneratedKey(
  tail: readonly StatementToken[],
  dialect: SupportedDialect
): boolean {
  if (dialect === "sqlite") return false;
  const declared = outsideParentheses(tail);
  const type = declared[0];
  if (dialect === "mysql") {
    return (
      type === "SERIAL" ||
      declared.includes("AUTO_INCREMENT") ||
      hasRun(declared, "SERIAL", "DEFAULT", "VALUE")
    );
  }
  return (
    (typeof type === "string" && SERIAL_TYPES.has(type)) ||
    hasRun(declared, "AS", "IDENTITY")
  );
}

/** The mode an identity column's definition declares, or undefined for any other column. */
function declaredIdentity(
  tail: readonly StatementToken[]
): IdentityMode | undefined {
  const declared = outsideParentheses(tail);
  if (hasRun(declared, "ALWAYS", "AS", "IDENTITY")) return "always";
  return hasRun(declared, "BY", "DEFAULT", "AS", "IDENTITY")
    ? "by-default"
    : undefined;
}

/**
 * Whether every key the statement has the database assign is one the live table assigns in the
 * way declared (an identity column in its mode, any other key as no identity column): in a table it creates, or in a column it adds to one. The
 * snapshot comparison reads such a key as its storage type, so a table made by hand with a plain
 * integer key stands where the file ends, and every insert that leaves the key out fails there.
 * Each key is asked about where the rest of the file leaves it (`whereItEnds`), so one made on a
 * table the file renames into place is asked about there. True for any other statement.
 */
export function generatedKeysAssigned(
  statement: string,
  later: readonly string[],
  dialect: SupportedDialect,
  schema: LiveSchemaWithColumnFacts
): boolean {
  return generatedKeysOf(statement, dialect).every(key => {
    const end = whereItEnds(key, later, dialect, "key");
    if (end === undefined) return true;
    return (
      schema.generatesKey(end.table, end.column) &&
      // The mode declared, or none: a serial key or an AUTO_INCREMENT one is no identity column,
      // which refuses or takes a written value by its own rule.
      schema.identityMode(end.table, end.column) === key.identity
    );
  });
}

/** The columns a statement declares with a key the database assigns (`declaresGeneratedKey`). */
function generatedKeysOf(
  statement: string,
  dialect: SupportedDialect
): DeclaredKey[] {
  const table = createdTable(statement, dialect);
  const declared: Array<[string, string, StatementToken[]]> =
    table === undefined
      ? columnsAdded(statement, dialect)
      : columnDefinitions(statement, dialect).map(([column, tail]) => [
          table,
          column,
          tail,
        ]);
  return declared
    .filter(([, , tail]) => declaresGeneratedKey(tail, dialect))
    .map(([on, column, tail]) => ({
      table: on,
      column,
      identity: declaredIdentity(tail),
    }));
}
