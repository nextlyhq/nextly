/**
 * Reading one statement as a step: definitions (`CREATE`, `DROP`, `ALTER
 * TYPE`) and data (`DELETE`, `TRUNCATE`, `MERGE`, writes and each dialect's
 * forms). `ALTER TABLE` is read in `read-alter.ts`.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { StatementCursor } from "../statement-cursor";

import { readAlterTable } from "./read-alter";
import { CODE_WORDS, tokensOf, unread, unreadIfDeleting } from "./steps";
import type { Step, Token } from "./steps";
import { keysIn, tableNamed } from "./table-keys";
import type { TableNamed } from "./table-keys";

/**
 * First words of a statement that cannot delete, whatever words follow: a
 * creation (a trigger's body is code it runs later, not now), a write that
 * keeps its rows (`REPLACE(...)` is then a string function), a read, a
 * session setting, a grant or a transaction bracket. Their own exceptions
 * (`CREATE OR REPLACE TABLE`, `INSERT OR REPLACE`, `UPDATE OR REPLACE`) are
 * read before this list is consulted.
 */
const NEVER_DELETING = new Set([
  "CREATE",
  "INSERT",
  "UPDATE",
  "SELECT",
  "VALUES",
  "SET",
  "RESET",
  "PRAGMA",
  "COMMENT",
  "GRANT",
  "REVOKE",
  "ANALYZE",
  "VACUUM",
  "REINDEX",
  "SAVEPOINT",
  "RELEASE",
  "BEGIN",
  "START",
  "COMMIT",
  "END",
]);

/**
 * Objects whose drop, without CASCADE, removes no row and no column: what
 * they hold is derived (an index, a view) or is code or a definition the
 * database refuses to drop while a column still uses it. With CASCADE each
 * may take what depends on it, which the text does not show. A schema is
 * here on PostgreSQL only: MySQL's `DROP SCHEMA` drops a database with its
 * tables.
 */
const DEFINITION_KINDS = new Set([
  "INDEX",
  "VIEW",
  "MATERIALIZED",
  "SEQUENCE",
  "TRIGGER",
  "TYPE",
  "DOMAIN",
  "FUNCTION",
  "PROCEDURE",
  "AGGREGATE",
  "OPERATOR",
  "EXTENSION",
  "POLICY",
  "RULE",
  "EVENT",
  "ROLE",
  "USER",
  "COLLATION",
  "STATISTICS",
  "PUBLICATION",
  "SUBSCRIPTION",
]);

/** What one statement does, as steps in the order it does them. */
export function readStatement(
  statement: string,
  dialect: SupportedDialect
): Step[] {
  const tokens = tokensOf(statement, dialect);
  const cursor = new StatementCursor(tokens);
  const first = cursor.peek();
  if (typeof first !== "string") return unreadIfDeleting(tokens);
  if (CODE_WORDS.has(first)) return [unread(tokens)];
  const read =
    readDefinition(cursor, tokens, dialect) ??
    readData(cursor, tokens, dialect, first);
  if (read !== null) return read;
  if (NEVER_DELETING.has(first)) return [];
  return unreadIfDeleting(tokens);
}

/** A statement on a table's or a type's definition: CREATE, DROP, ALTER; null for any other. */
function readDefinition(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] | null {
  if (cursor.accept("CREATE")) return readCreate(cursor, tokens, dialect);
  if (cursor.accept("DROP")) return readDrop(cursor, tokens, dialect);
  if (cursor.accept("ALTER", "TABLE")) {
    return readAlterTable(cursor, tokens, dialect);
  }
  // MariaDB's ALTER IGNORE drops the rows a new unique key would refuse.
  if (cursor.accept("ALTER", "IGNORE")) return [unread(tokens)];
  if (cursor.accept("ALTER", "TYPE")) return readAlterType(tokens);
  return null;
}

/** A statement on a table's rows: a removal, a replacement or a write; null for any other. */
function readData(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect,
  first: string
): Step[] | null {
  if (cursor.accept("DELETE")) return readDelete(cursor, tokens);
  if (cursor.accept("MERGE")) return readMerge(cursor, tokens);
  if (cursor.accept("TRUNCATE")) return readTruncate(cursor, tokens, dialect);
  const dialectForm = readDialectForm(cursor, tokens, dialect);
  if (dialectForm !== null) return dialectForm;
  if (first === "INSERT" || first === "UPDATE") return readWrite(tokens);
  if (UNPLACED_ROW_FORMS.has(first)) return readUnplacedRows(tokens, first);
  return null;
}

/** `DROP TABLE [IF EXISTS] a, b [CASCADE | RESTRICT]`: each table, dropped. */
function readDropTables(
  cursor: StatementCursor,
  tokens: readonly Token[]
): Step[] {
  cursor.acceptCondition();
  const ifExists = cursor.conditional;
  const tables = cursor.names();
  if (tables === undefined) return [unread(tokens)];
  if (!cursor.accept("CASCADE")) cursor.accept("RESTRICT");
  if (!cursor.done()) return [unread(tokens)];
  return tables.map(table => ({
    kind: "drop",
    table,
    ...(ifExists ? { ifExists: true } : {}),
  }));
}

/**
 * The statements only some dialects have that remove rows or rename tables:
 * `REPLACE` (MySQL, SQLite), SQLite's `INSERT OR REPLACE` and `UPDATE OR
 * REPLACE`, and MySQL's `RENAME TABLE`. Null for a statement that is none
 * of them.
 */
function readDialectForm(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] | null {
  if (dialect !== "postgresql" && cursor.accept("REPLACE")) {
    return readRowsInto(cursor, tokens);
  }
  if (dialect === "sqlite") return readSqliteReplace(cursor, tokens);
  if (dialect === "mysql" && cursor.accept("RENAME", "TABLE")) {
    return readRenameTables(cursor, tokens);
  }
  return null;
}

/** SQLite's `INSERT OR REPLACE` and `UPDATE OR REPLACE`; null for any other statement. */
function readSqliteReplace(
  cursor: StatementCursor,
  tokens: readonly Token[]
): Step[] | null {
  if (cursor.accept("INSERT", "OR", "REPLACE")) {
    return readRowsInto(cursor, tokens);
  }
  if (!cursor.accept("UPDATE", "OR", "REPLACE")) return null;
  // A uniqueness conflict deletes the rows in the way of the update.
  const table = cursor.name();
  return table === undefined
    ? [unread(tokens)]
    : [
        { kind: "rows", table, reach: "delete", removal: "delete" },
        { kind: "writes", table, events: ["update"] },
      ];
}

/**
 * `CREATE [TEMPORARY] TABLE t`: t is the list's own from here, unless written
 * `IF NOT EXISTS`, which may leave a live table of that name in place.
 * MariaDB's `CREATE OR REPLACE TABLE t` drops t first. Any other creation
 * deletes nothing now.
 */
function readCreate(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  const replacing = cursor.accept("OR", "REPLACE");
  // MySQL may name the definer first: `CREATE DEFINER = user FUNCTION …`.
  if (cursor.isWord("DEFINER")) return readDefinedCode(tokens);
  if (cursor.accept("FUNCTION")) return readCreateFunction(cursor);
  // A trigger runs later, on rows: the walk counts it as code the run defines.
  if (tokens.slice(1, 6).includes("TRIGGER")) return [];
  if (replacing) return readCreateOrReplace(cursor, tokens, dialect);
  if (cursor.accept("TEMPORARY") || cursor.accept("TEMP")) {
    return readCreateTable(cursor, tokens, dialect, true);
  }
  if (dialect === "postgresql") cursor.accept("UNLOGGED");
  return readCreateTable(cursor, tokens, dialect, false);
}

/**
 * `CREATE OR REPLACE [TEMPORARY] TABLE t`, after `OR REPLACE`: MariaDB drops a
 * live t first, then t is the list's own. Anything else replaced deletes nothing now.
 */
function readCreateOrReplace(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  // A temporary table replaces only a temporary one of the same name.
  if (cursor.accept("TEMPORARY")) {
    return readCreateTable(cursor, tokens, dialect, true);
  }
  if (!cursor.accept("TABLE")) return [];
  const table = cursor.name();
  return table === undefined
    ? [unread(tokens)]
    : [
        { kind: "drop", table },
        { kind: "create", table },
      ];
}

/**
 * `TABLE [IF NOT EXISTS] name`, after `CREATE [TEMPORARY]`: the table the
 * list makes. One created only if absent may be a live table: the step says
 * so (`conditional`), and whether it makes the table is decided where it is
 * applied (`FileWalk.createIfAbsent`). A temporary one holds only what the run
 * puts in it and shadows a live table of its name until it is dropped; so
 * written, it makes nothing of the name. The keys its body declares go with
 * it (`declaredKeys`).
 */
function readCreateTable(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect,
  temporary: boolean
): Step[] {
  if (!cursor.accept("TABLE")) return [];
  const conditional = cursor.accept("IF", "NOT", "EXISTS");
  if (conditional && temporary) return [];
  const made = tableNamed(cursor.rest());
  if (made === undefined) {
    return tokens.includes("REFERENCES") ? [unread(tokens)] : [];
  }
  const keys = declaredKeys(made, temporary || dialect === "sqlite");
  if (keys === undefined) return [unread(tokens)];
  // One written with its schema is not followed as the run's own table.
  const create: Step[] = made.qualified
    ? []
    : [createStep(made.table, temporary, conditional)];
  return [...create, ...keys];
}

/** The step of a table made, temporary or only if absent. */
function createStep(
  table: string,
  temporary: boolean,
  conditional: boolean
): Step {
  if (conditional) return { kind: "create", table, conditional };
  return temporary
    ? { kind: "create", table, temporary }
    : { kind: "create", table };
}

/**
 * The keys a CREATE TABLE's body declares; undefined when one cannot be read.
 * None where none matters: a temporary table's, which no live table
 * references, and SQLite's, since the runner applies a migration with
 * foreign-key enforcement off.
 */
function declaredKeys(made: TableNamed, inert: boolean): Step[] | undefined {
  if (inert) return [];
  return keysIn(made.rest, made.table)?.map(key => ({
    ...key,
    declared: true as const,
  }));
}

/** MySQL's `CREATE DEFINER = … FUNCTION …`: the function it creates; nothing for any other. */
function readDefinedCode(tokens: readonly Token[]): Step[] {
  const kind = tokens.indexOf("FUNCTION");
  if (kind === -1) return [];
  return readCreateFunction(new StatementCursor(tokens.slice(kind + 1)));
}

/**
 * A function the run defines, by the last part of its name (the one a later
 * unqualified call writes), which `migrate:check` counts among the functions
 * a call may reach (`functionsDefinedBy`).
 */
function readCreateFunction(cursor: StatementCursor): Step[] {
  const tokens = cursor.rest();
  const open = tokens.indexOf("(");
  const last = open > 0 ? tokens[open - 1] : undefined;
  const written = typeof last === "string" ? last : last?.name;
  // A qualified name (`public.purge`) is called by its last part.
  const name = written?.split(".").pop()?.toLowerCase();
  // One whose name cannot be read may be any function a later call names.
  return [
    {
      kind: "create-function",
      name: name === undefined || name === "" ? "*" : name,
    },
  ];
}

/**
 * `ALTER TYPE`: converting or dropping an attribute rewrites, with CASCADE,
 * every table typed by it, so such a statement may delete; anything else it
 * does reads as any other statement.
 */
function readAlterType(tokens: readonly Token[]): Step[] {
  const at = tokens.indexOf("ATTRIBUTE");
  const verb = at > 0 ? tokens[at - 1] : undefined;
  return verb === "ALTER" || verb === "DROP"
    ? [unread(tokens)]
    : unreadIfDeleting(tokens);
}

/**
 * `DROP [TEMPORARY] TABLE [IF EXISTS] a[, b...] [CASCADE|RESTRICT]`: each
 * table. A table's CASCADE takes views and other tables' foreign key
 * constraints, never their rows. A drop of anything else is a definition's
 * (`DEFINITION_KINDS`), deleting nothing, unless written with CASCADE.
 */
function readDrop(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  // MySQL's DROP TEMPORARY TABLE drops only a temporary table: one the run
  // made gives its name back to what it shadowed, and one it did not make
  // held nothing a migration could have found there.
  if (cursor.accept("TEMPORARY")) {
    if (!cursor.accept("TABLE")) return [];
    return readDropTables(cursor, tokens).map(step =>
      step.kind === "drop" ? { ...step, temporary: true } : step
    );
  }
  if (cursor.accept("TABLE")) return readDropTables(cursor, tokens);
  const kind = cursor.peek();
  const definition =
    typeof kind === "string" &&
    (DEFINITION_KINDS.has(kind) ||
      (kind === "SCHEMA" && dialect === "postgresql"));
  return definition && !tokens.includes("CASCADE") ? [] : [unread(tokens)];
}

/**
 * `DELETE [LOW_PRIORITY] [QUICK] [IGNORE] FROM [ONLY] t ...`: t's rows, with
 * or without a condition, and what its cascades reach. MySQL's multi-table
 * forms (`DELETE a FROM ...`, `DELETE FROM a, b USING ...`) are unread.
 */
function readDelete(cursor: StatementCursor, tokens: readonly Token[]): Step[] {
  for (const modifier of ["LOW_PRIORITY", "QUICK", "IGNORE"]) {
    cursor.accept(modifier);
  }
  if (!cursor.accept("FROM")) return [unread(tokens)];
  const only = cursor.accept("ONLY");
  const table = cursor.name();
  cursor.accept("*");
  if (table === undefined || cursor.isWord(",")) return [unread(tokens)];
  return [{ kind: "rows", table, reach: "delete", removal: "delete", only }];
}

/**
 * `TRUNCATE [TABLE] [ONLY] t [*][, u...] [RESTART|CONTINUE IDENTITY]
 * [CASCADE|RESTRICT]`: each table's rows. A truncate fires no ON DELETE
 * action; PostgreSQL's CASCADE empties every table referencing one, and
 * without it refuses a referenced table. SQLite has no TRUNCATE: the
 * statement fails there, deleting nothing.
 */
function readTruncate(
  cursor: StatementCursor,
  tokens: readonly Token[],
  dialect: SupportedDialect
): Step[] {
  if (dialect === "sqlite") return [];
  cursor.accept("TABLE");
  const tables: { table: string; only: boolean }[] = [];
  do {
    const only = dialect === "postgresql" && cursor.accept("ONLY");
    const table = cursor.name();
    if (table === undefined) return [unread(tokens)];
    cursor.accept("*");
    tables.push({ table, only });
  } while (cursor.accept(","));
  if (!cursor.accept("RESTART", "IDENTITY")) {
    cursor.accept("CONTINUE", "IDENTITY");
  }
  const cascade = dialect === "postgresql" && cursor.accept("CASCADE");
  if (!cascade) cursor.accept("RESTRICT");
  if (!cursor.done()) return [unread(tokens)];
  return tables.map(({ table, only }) => ({
    kind: "rows",
    table,
    reach: cascade ? "truncate" : "none",
    removal: "truncate",
    only,
  }));
}

/**
 * `REPLACE [LOW_PRIORITY|DELAYED] [INTO] t ...` and SQLite's `INSERT OR
 * REPLACE INTO t`, from past their opening words: a row in the way of a new
 * one is deleted (its cascades with it), so t's rows.
 */
function readRowsInto(
  cursor: StatementCursor,
  tokens: readonly Token[]
): Step[] {
  if (!cursor.accept("LOW_PRIORITY")) cursor.accept("DELAYED");
  cursor.accept("INTO");
  const table = cursor.name();
  return table === undefined
    ? [unread(tokens)]
    : [
        { kind: "rows", table, reach: "delete", removal: "delete" },
        { kind: "writes", table, events: ["insert"] },
      ];
}

/**
 * PostgreSQL's MERGE: a removal of the target's rows when a branch deletes,
 * and the writes its UPDATE and INSERT branches make, which fire the target's
 * triggers.
 */
function readMerge(cursor: StatementCursor, tokens: readonly Token[]): Step[] {
  cursor.accept("INTO");
  const only = cursor.accept("ONLY");
  const table = cursor.name();
  if (table === undefined) return [unread(tokens)];
  const steps: Step[] = [];
  if (tokens.includes("DELETE")) {
    steps.push({
      kind: "rows",
      table,
      reach: "delete",
      removal: "delete",
      only,
    });
  }
  const events = (["update", "insert"] as const).filter(event =>
    tokens.includes(event.toUpperCase())
  );
  if (events.length > 0)
    steps.push({ kind: "writes", table, events: [...events], only });
  return steps;
}

/** First words of a statement that may change rows in a form the reader does not place. */
const UNPLACED_ROW_FORMS = new Set(["WITH", "COPY", "LOAD"]);

/** Words that, inside a WITH, make it change rows rather than read them. */
const ROW_CHANGE_WORDS = ["INSERT", "UPDATE", "DELETE", "MERGE"];

/**
 * A row change the reader does not place (`UNPLACED_ROW_FORMS`): a WITH that
 * writes, a `COPY … FROM` and MySQL's `LOAD DATA` (or PostgreSQL's `LOAD`
 * of a library) stand for what they may delete, which only blanket consent
 * covers; a WITH that only reads and a `COPY … TO` change nothing.
 */
function readUnplacedRows(tokens: readonly Token[], first: string): Step[] {
  if (first === "LOAD") return [unread(tokens)];
  if (first === "WITH") {
    return ROW_CHANGE_WORDS.some(word => tokens.includes(word))
      ? [unread(tokens)]
      : [];
  }
  // COPY (query) TO writes a file; COPY t FROM fills t.
  return tokens[1] !== "(" && tokens.includes("FROM") ? [unread(tokens)] : [];
}

/** SQLite's conflict actions other than REPLACE, after `INSERT OR` or `UPDATE OR`. */
const SQLITE_CONFLICT_ACTIONS = ["IGNORE", "ABORT", "FAIL", "ROLLBACK"];

/** Upper-cased words of a MySQL INSERT or UPDATE that may stand before its table. */
const WRITE_MODIFIERS = ["LOW_PRIORITY", "DELAYED", "HIGH_PRIORITY", "IGNORE"];

/**
 * An INSERT or UPDATE: the rows it writes fire the table's INSERT or UPDATE
 * triggers, an upsert (`ON CONFLICT`, `ON DUPLICATE KEY`) both. A table it
 * cannot name stands for a deletion only blanket consent covers, since its
 * triggers cannot be read.
 */
function readWrite(tokens: readonly Token[]): Step[] {
  const cursor = new StatementCursor(tokens);
  const insert = cursor.accept("INSERT");
  if (!insert) cursor.accept("UPDATE");
  // SQLite's conflict clause (`INSERT OR IGNORE`, `UPDATE OR ROLLBACK`)
  // changes what a conflict does, not what the write is; `OR REPLACE`, which
  // deletes, is read before this (`readSqliteReplace`).
  if (cursor.accept("OR")) {
    SQLITE_CONFLICT_ACTIONS.some(action => cursor.accept(action));
  }
  for (const modifier of WRITE_MODIFIERS) cursor.accept(modifier);
  // MySQL lets an INSERT leave out INTO.
  if (insert) cursor.accept("INTO");
  const only = !insert && cursor.accept("ONLY");
  const table = cursor.name();
  if (table === undefined) return [unread(tokens)];
  // A MySQL UPDATE of several tables (a join, a list) writes each of them.
  if (!insert && !reachesSet(cursor)) return [unread(tokens)];
  return [{ kind: "writes", table, events: writeEvents(insert, tokens), only }];
}

/** Whether an UPDATE's table, past an optional alias, is followed by its SET: the one table it writes. */
function reachesSet(cursor: StatementCursor): boolean {
  cursor.accept("AS");
  if (cursor.isWord("SET")) return true;
  cursor.name();
  return cursor.isWord("SET");
}

/** The events a write fires: an UPDATE its own, an INSERT its own and, as an upsert, UPDATE too. */
function writeEvents(
  insert: boolean,
  tokens: readonly Token[]
): ("insert" | "update")[] {
  if (!insert) return ["update"];
  const upsert = tokens.includes("CONFLICT") || tokens.includes("DUPLICATE");
  return upsert ? ["insert", "update"] : ["insert"];
}

/** MySQL's `RENAME TABLE a TO b[, c TO d]`: each rename, in order. */
function readRenameTables(
  cursor: StatementCursor,
  tokens: readonly Token[]
): Step[] {
  const steps: Step[] = [];
  do {
    const from = cursor.name();
    if (from === undefined || !cursor.accept("TO")) return [unread(tokens)];
    const to = cursor.name();
    if (to === undefined) return [unread(tokens)];
    steps.push({ kind: "rename-table", from, to });
  } while (cursor.accept(","));
  return cursor.done() ? steps : [unread(tokens)];
}
