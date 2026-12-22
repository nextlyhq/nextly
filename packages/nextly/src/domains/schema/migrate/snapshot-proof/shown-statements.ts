/**
 * Whether the snapshot shows what one statement does: the closed list of
 * statements that pass, by kind, and the runs, registry rows and settings a
 * file writes that the snapshot accounts for.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { createsEmptyTable } from "../../ownership/drop-guard";
import {
  MYSQL_LIVE_RUN_LENGTH,
  mysqlLiveRunAt,
} from "../../pipeline/sql-templates/mysql-live-restate";
import { schemaVersionStoreSql } from "../../schema-version";
import { registryRowKeys } from "../../ui-schema/registry-row-keys";
import {
  cursorOf,
  type StatementCursor,
  type StatementToken,
} from "../statement-cursor";
import { registryRowWrittenBy } from "../statement-targets";

import { alterTableShown } from "./alter-clauses";
import {
  addsColumnKeyStatingMore,
  declaresIndexBeyondSnapshot,
  statesIndexOrder,
} from "./index-forms";
import { known } from "./proof-context";
import type { FileContext, SnapshotObjects } from "./proof-context";
import { ownRowsCopy } from "./sqlite-rebuild";
import { EXACT, droppedBy, nextIn, tableRenamesOf } from "./statement-parts";

/** Session settings that last no longer than the run and change no object. */
const SESSION_SETTINGS = new Set([
  "LOCK_TIMEOUT",
  "STATEMENT_TIMEOUT",
  "IDLE_IN_TRANSACTION_SESSION_TIMEOUT",
  "FOREIGN_KEY_CHECKS",
  "UNIQUE_CHECKS",
  "LOCK_WAIT_TIMEOUT",
  "INNODB_LOCK_WAIT_TIMEOUT",
]);

/** The SQLite pragmas a table rebuild uses, none of which outlives the connection's run. */
const REBUILD_PRAGMAS = new Set([
  "FOREIGN_KEYS",
  "FOREIGN_KEY_CHECK",
  "DEFER_FOREIGN_KEYS",
  "LEGACY_ALTER_TABLE",
]);

/** The positions of MySQL's generated four-statement runs on a table the snapshot holds. */
export function mysqlRunsAt(
  statements: readonly string[],
  dialect: SupportedDialect,
  objects: SnapshotObjects
): ReadonlySet<number> {
  const positions = new Set<number>();
  if (dialect !== "mysql") return positions;
  for (let at = 0; at < statements.length; at += 1) {
    const run = mysqlLiveRunAt(statements, at);
    if (run === undefined || !objects.tables.has(run.tableName.toLowerCase())) {
      continue;
    }
    for (let k = 0; k < MYSQL_LIVE_RUN_LENGTH; k += 1) positions.add(at + k);
    at += MYSQL_LIVE_RUN_LENGTH - 1;
  }
  return positions;
}

/** For each statement, the tables `read` names in the statements after it. */
export function tablesAfter(
  statements: readonly string[],
  read: (statement: string) => string[]
): ReadonlySet<string>[] {
  const after: ReadonlySet<string>[] = [];
  let later = new Set<string>();
  for (let at = statements.length - 1; at >= 0; at -= 1) {
    after[at] = later;
    later = new Set([...later, ...read(statements[at])]);
  }
  return after;
}

/** The tables one statement drops, or renames into a table the snapshot holds. */
export function goneBy(
  statement: string,
  dialect: SupportedDialect,
  tables: ReadonlySet<string>
): string[] {
  const dropped = droppedBy(statement, dialect);
  if (dropped.length > 0) return dropped;
  const renames = tableRenamesOf(cursorOf(statement, dialect, EXACT), dialect);
  if (renames === undefined) return [];
  return renames.filter(([, to]) => tables.has(to)).map(([from]) => from);
}

/** A registry row `migrate:create` writes, for an entity whose table the snapshot holds. */
export function isOwnRegistryRow(
  statement: string,
  dialect: SupportedDialect,
  objects: SnapshotObjects
): boolean {
  const row = registryRowWrittenBy(statement, dialect);
  if (row === undefined) return false;
  const keys = registryRowKeys(row.table, row.slug);
  return keys !== undefined && objects.tables.has(keys.table_name);
}

/**
 * The statement `migrate:create` writes after a file's registry rows, moving the stored schema
 * version (`schemaVersionStoreSql`): that statement text for text, after a registry row of the
 * file the snapshot shows. `nextly migrate` moves the stored version itself once it has written
 * the registry rows of a file it records, so nothing of it is skipped. The same write anywhere
 * else is a row the snapshot does not show.
 */
export function isVersionAfterOwnRegistryRows(
  statement: string,
  earlier: readonly string[],
  file: Pick<FileContext, "dialect" | "objects">
): boolean {
  const asWritten = (text: string) => text.trim().replace(/;$/, "");
  return (
    asWritten(statement) === asWritten(schemaVersionStoreSql(file.dialect)) &&
    earlier.some(other => isOwnRegistryRow(other, file.dialect, file.objects))
  );
}

/** One kind of statement on the closed list: its leading words, and how the rest is judged. */
type StatementReader = readonly [
  readonly string[],
  (cursor: StatementCursor, file: FileContext, statement: string) => boolean,
];

/** The statements on the closed list, by their leading words, longest first where two share some. */
const STATEMENT_READERS: readonly StatementReader[] = [
  [["CREATE", "TABLE"], createTableShown],
  [["CREATE", "UNIQUE", "INDEX"], createIndexShown],
  [["CREATE", "INDEX"], createIndexShown],
  [["DROP", "TABLE"], dropTablesShown],
  [["DROP", "INDEX"], dropIndexShown],
  [["INSERT", "INTO"], guardRowsShown],
];

/** Whether one statement, read alone, is on the closed list (see the module comment). */
export function statementShown(statement: string, file: FileContext): boolean {
  const renames = tableRenamesOf(
    cursorOf(statement, file.dialect, EXACT),
    file.dialect
  );
  if (renames !== undefined)
    return renames.every(pair => renameShown(pair, file));
  const cursor = cursorOf(statement, file.dialect, EXACT);
  const reader = STATEMENT_READERS.find(([words]) => cursor.accept(...words));
  if (reader !== undefined) return reader[1](cursor, file, statement);
  if (cursor.accept("ALTER", "TABLE")) {
    return (
      alterTableShown(cursor, file) &&
      !addsColumnKeyStatingMore(statement, file.dialect)
    );
  }
  return isSessionSetting(cursor, file.dialect);
}

/** A table renamed from one the file may change into one the snapshot holds, or scaffolding. */
function renameShown([from, to]: [string, string], file: FileContext): boolean {
  return (
    known(from, file) && (file.objects.tables.has(to) || file.goneLater.has(to))
  );
}

/**
 * `CREATE TABLE [IF NOT EXISTS] t ...` creating its table empty (`createsEmptyTable`), of a table
 * the snapshot holds or scaffolding the file removes or moves into place again.
 */
function createTableShown(
  cursor: StatementCursor,
  file: FileContext,
  statement: string
): boolean {
  cursor.acceptCondition();
  const name = cursor.name();
  if (name === undefined || !createsEmptyTable(statement, file.dialect)) {
    return false;
  }
  if (declaresIndexBeyondSnapshot(statement, file.dialect)) return false;
  return file.objects.tables.has(name) || file.goneLater.has(name);
}

/** `DROP TABLE [IF EXISTS] a[, b...] [CASCADE|RESTRICT]`, of tables the file may change. */
function dropTablesShown(cursor: StatementCursor, file: FileContext): boolean {
  cursor.acceptCondition();
  const names = cursor.names();
  if (!cursor.accept("CASCADE")) cursor.accept("RESTRICT");
  return (
    names !== undefined &&
    cursor.done() &&
    names.every(name => known(name, file))
  );
}

/**
 * Rows written into a table the file created: a rebuild's guard, dropped again by the end, or a
 * rebuild's copy of a table's own rows into its twin, moved into place (`ownRowsCopy`). Rows of
 * any other kind put into a table moved into place outlive the file, and are not shown.
 */
function guardRowsShown(
  cursor: StatementCursor,
  file: FileContext,
  statement: string
): boolean {
  const into = cursor.name();
  if (into === undefined || !file.created.has(into)) return false;
  if (file.objects.tables.has(into)) return false;
  if (file.droppedLater.has(into)) return true;
  return (
    file.goneLater.has(into) &&
    ownRowsCopy(statement, file.dialect)?.twin === into
  );
}

/** `CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] n ON [ONLY] t ...`. */
function createIndexShown(cursor: StatementCursor, file: FileContext): boolean {
  if (file.dialect === "postgresql") cursor.accept("CONCURRENTLY");
  cursor.acceptCondition();
  if (cursor.isWord("ON")) return false;
  if (cursor.name() === undefined || !cursor.accept("ON")) return false;
  if (file.dialect === "postgresql") cursor.accept("ONLY");
  return known(cursor.name(), file) && !statesIndexOrder(cursor.rest());
}

/** `DROP INDEX [CONCURRENTLY] [IF EXISTS] n [ON t] [CASCADE|RESTRICT]`. */
function dropIndexShown(cursor: StatementCursor, file: FileContext): boolean {
  if (file.dialect === "postgresql") cursor.accept("CONCURRENTLY");
  cursor.acceptCondition();
  const name = cursor.name();
  if (name === undefined) return false;
  // The index must be one the snapshot records, on a table it may change where the drop names one.
  let shown = file.objects.indexes.has(name);
  if (cursor.accept("ON")) shown = shown && known(cursor.name(), file);
  if (!cursor.accept("CASCADE")) cursor.accept("RESTRICT");
  return shown && cursor.done();
}

/**
 * A session setting from the short list, a savepoint, or a SQLite rebuild pragma: none outlives the
 * run or changes an object. `SET GLOBAL`, `SET search_path` and anything else are not on it.
 * A shown statement may be recorded as applied without running, so each form is read to its end:
 * a `SET` carrying a second assignment (`SET lock_wait_timeout = 5, GLOBAL max_connections = 10`)
 * or a value that is not one literal, and a savepoint statement followed by more, are not shown.
 */
function isSessionSetting(
  cursor: StatementCursor,
  dialect: SupportedDialect
): boolean {
  if (opensSavepointStatement(cursor)) {
    return cursor.name() !== undefined && cursor.done();
  }
  if (cursor.accept("PRAGMA")) {
    return dialect === "sqlite" && nextIn(cursor, REBUILD_PRAGMAS);
  }
  return cursor.accept("SET") && setsOneSessionSetting(cursor);
}

/** Consumes `SAVEPOINT`, `RELEASE [SAVEPOINT]` or `ROLLBACK TO [SAVEPOINT]` when next. */
function opensSavepointStatement(cursor: StatementCursor): boolean {
  return (
    cursor.accept("SAVEPOINT") ||
    cursor.accept("RELEASE", "SAVEPOINT") ||
    cursor.accept("RELEASE") ||
    cursor.accept("ROLLBACK", "TO", "SAVEPOINT") ||
    cursor.accept("ROLLBACK", "TO")
  );
}

/** After `SET`: `[LOCAL|SESSION] <listed setting> {=|TO} <one literal>`, and nothing more. */
function setsOneSessionSetting(cursor: StatementCursor): boolean {
  if (!cursor.accept("LOCAL")) cursor.accept("SESSION");
  const setting = cursor.peek();
  if (typeof setting !== "string" || !SESSION_SETTINGS.has(setting)) {
    return false;
  }
  cursor.accept(setting);
  if (!cursor.accept("=") && !cursor.accept("TO")) return false;
  return isOneLiteral(cursor.rest());
}

/** A number as the tokenizer splits it (`-`, then one digit per token, with one `.` at most). */
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/** A bare word such as `DEFAULT`, `ON` or `OFF`: no `@` variable, qualifier or operator. */
const LITERAL_WORD = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Whether `value` is exactly one literal: a quoted string (a comma inside it is one token, so it
 * splits nothing), a number, or one bare word. Anything else, a comma, parenthesis, operator or
 * variable included, is not provably a single setting's value and fails closed.
 */
function isOneLiteral(value: readonly StatementToken[]): boolean {
  if (value.length === 1 && typeof value[0] !== "string") {
    return value[0].kind === "string";
  }
  const words = value.filter(
    (token): token is string => typeof token === "string"
  );
  if (words.length === 0 || words.length !== value.length) return false;
  const text = words.join("");
  return (
    NUMBER_TEXT.test(text) || (words.length === 1 && LITERAL_WORD.test(text))
  );
}
