/**
 * A SQLite table rebuild's own statements: the copy of the table's rows into
 * its twin, and the carry of its AUTOINCREMENT counter.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { literalOf } from "../../pipeline/sql-templates/sqlite-swap";
import { cursorOf, type StatementCursor } from "../statement-cursor";

import type { SnapshotObjects } from "./proof-context";
import { EXACT, createdTable } from "./statement-parts";

/**
 * The statement a SQLite rebuild writes to carry `table`'s AUTOINCREMENT counter to its twin
 * (`sqliteSwapStatements`), and the twin's name. The one spelling the proof reads it by.
 */
function sequenceCarryOf(table: string): { twin: string; text: string } {
  const twin = `__new_${table}`;
  return {
    twin,
    text:
      `INSERT INTO sqlite_sequence (name, seq) SELECT ${literalOf(twin)}, seq ` +
      `FROM sqlite_sequence WHERE name = ${literalOf(table)}`,
  };
}

/** The twin whose counter `statement` carries, for a table the snapshot holds, or undefined. */
export function carriedTwinOf(
  statement: string,
  tables: Iterable<string>
): string | undefined {
  const written = statement.trim().replace(/;$/, "");
  for (const table of tables) {
    const carry = sequenceCarryOf(table);
    if (carry.text === written) return carry.twin;
  }
  return undefined;
}

/**
 * A SQLite rebuild's carry of a table's AUTOINCREMENT sequence to its twin, exactly as the rebuild
 * writes it (`sqliteSwapStatements`), for a table the file rebuilds and the snapshot holds.
 */
export function isSequenceCarry(
  statement: string,
  statements: readonly string[],
  dialect: SupportedDialect,
  objects: SnapshotObjects
): boolean {
  if (dialect !== "sqlite") return false;
  const twin = carriedTwinOf(statement, objects.tables);
  return (
    twin !== undefined &&
    statements.some(other => createdTable(other, dialect) === twin)
  );
}

/**
 * A rebuild's copy of a table's own rows into its twin: `INSERT INTO __new_t (a, b) SELECT a, b
 * FROM t`, the same columns in both lists. The twin's other columns take their defaults
 * (`columnsFilledBy`).
 */
export function ownRowsCopy(
  statement: string,
  dialect: SupportedDialect
): { twin: string; columns: string[] } | undefined {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (!cursor.accept("INSERT", "INTO")) return undefined;
  const twin = cursor.name();
  const columns = sameColumnsCopied(cursor);
  if (twin === undefined || columns === undefined) return undefined;
  if (!cursor.accept("FROM")) return undefined;
  const table = cursor.name();
  return cursor.done() && twin === `__new_${table}`
    ? { twin, columns }
    : undefined;
}

/** `(a, b) SELECT a, b`: the columns, when both lists name the same ones in the same order. */
function sameColumnsCopied(cursor: StatementCursor): string[] | undefined {
  if (!cursor.accept("(")) return undefined;
  const into = cursor.names();
  if (into === undefined || !cursor.accept(")", "SELECT")) return undefined;
  const selected = cursor.names();
  const same =
    selected?.length === into.length &&
    selected.every((column, at) => column === into[at]);
  return same ? into : undefined;
}
