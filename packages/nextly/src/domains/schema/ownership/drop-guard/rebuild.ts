/**
 * A SQLite rebuild of a table: the twin it creates, copies into and renames back, and
 * whether the rebuilt table keeps the live one's shape.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";

import { isPunct, isWord } from "./lexer";
import type { Token } from "./lexer";
import { REBUILD_PREFIX, soleStatementTokens } from "./statement-lists";
import { TokenCursor } from "./token-cursor";
import { TABLE_CONSTRAINT_WORDS, writtenName } from "./words";

/**
 * The rebuild blocks that keep their table, by the index of each of their
 * DROP and rename statements.
 */
export function keptTables(
  blocks: readonly KeptTable[]
): ReadonlyMap<number, KeptTable> {
  return new Map(
    blocks.flatMap(block => [
      [block.dropAt, block],
      [block.dropAt + 1, block],
    ])
  );
}

/**
 * The columns each table in `liveColumns` has once `statements` have run —
 * for judging the next unit of a run against the state this one leaves.
 */
export function columnsAfter(
  statements: readonly string[],
  dialect: SupportedDialect,
  liveColumns: LiveColumns
): LiveColumns {
  return followColumns(statements, dialect, liveColumns).after;
}

/**
 * Every complete rebuild block of `statements`, each read as keeping its table whatever columns
 * that table had: what a reading that asks only which tables stand once the list has run takes a
 * block to be (`tablesStandingAfter`). Found as `followColumns` finds them; a block judged for what
 * it takes from a live table's columns is `followColumns`'s, and one whose columns were never read
 * is the drop it then is there.
 */
export function rebuildBlocksKeepingTables(
  statements: readonly string[],
  dialect: SupportedDialect
): KeptTable[] {
  const blocks: KeptTable[] = [];
  for (let i = 0; i < statements.length; i += 1) {
    const block = rebuildBlockAt(statements, i, dialect);
    if (!block) continue;
    blocks.push({
      dropAt: i + 2,
      table: block.table,
      droppedColumns: [],
      recreated: recreatedBy(block, statements, i + 4, dialect),
    });
    i += 3;
  }
  return blocks;
}

/**
 * Walks a statement list with the tables' columns in hand: a rebuild block is
 * judged against the columns its table has at that point (`keptBy`), and
 * single-clause `ALTER TABLE ... ADD|DROP|RENAME COLUMN` statements before it
 * move those columns as the database would.
 *
 * A statement on a tracked table that is not one of those — a multi-clause
 * ALTER, an ADD or DROP of something other than a column, any other ALTER,
 * or a DROP or CREATE of the table outside a block — stops the table being
 * tracked: its columns are then unknown, and a later rebuild of it counts as
 * a drop, as one whose columns were never read does. A statement list entry
 * holding more than one statement, or one that cannot be read, stops every
 * table being tracked.
 */
export function followColumns(
  statements: readonly string[],
  dialect: SupportedDialect,
  liveColumns: LiveColumns | undefined
): { blocks: KeptTable[]; after: LiveColumns } {
  const columns = new Map(
    [...(liveColumns ?? [])].map(([table, set]) => [table, new Set(set)])
  );
  const blocks: KeptTable[] = [];
  for (let i = 0; i < statements.length; i += 1) {
    const block = rebuildBlockAt(statements, i, dialect);
    if (block) {
      const kept = keptBy(
        { ...block, recreated: recreatedBy(block, statements, i + 4, dialect) },
        columns.get(block.table),
        i + 2
      );
      if (kept) blocks.push(kept);
      if (columns.has(block.table)) {
        columns.set(block.table, new Set(block.columns));
      }
      i += 3;
      continue;
    }
    const tokens = soleStatementTokens(statements[i], dialect);
    if (tokens) followColumnChange(tokens, columns);
    else columns.clear();
  }
  return { blocks, after: columns };
}

/**
 * A complete rebuild block that keeps its table: the index of its DROP (the
 * rename back follows it), the table, and the live columns the twin leaves
 * out — which the block drops, as a column drop on any dialect does.
 */
export interface KeptTable {
  dropAt: number;
  table: string;
  droppedColumns: string[];
  recreated: Recreated;
}

/**
 * A table's indexes, foreign keys and checks — those it has in the
 * database, or those a rebuild block puts back on it — by the element row
 * kind each is recorded under, lower-cased.
 */
export interface TableElements {
  index: ReadonlySet<string>;
  fk: ReadonlySet<string>;
  check: ReadonlySet<string>;
}

/**
 * What a rebuild block puts back on its table: the indexes, foreign keys and
 * checks (`recreatedBy`), and the shape its twin declares (`twinShape`).
 */
export interface Recreated extends TableElements {
  shape: TableShape;
}

/** A table a complete rebuild block keeps, and what the block puts back. */
export interface RebuiltTable {
  table: string;
  recreated: Recreated;
}

/**
 * A column as a rebuild must keep it: its declared type, whether it is
 * declared NOT NULL, and its default, the type and default as `fingerprint`
 * spells them.
 */
interface ColumnShape {
  type: string | undefined;
  notNull: boolean;
  default: string | undefined;
}

/**
 * What a SQLite rebuild can take from a table while keeping its rows, its
 * columns and its named elements: the primary key, the unique constraints,
 * and each column's declared type, NOT NULL and default. Column names
 * lower-cased; the key's columns sorted, and each unique constraint's columns
 * sorted and joined by commas.
 */
interface TableShape {
  columns: ReadonlyMap<string, ColumnShape>;
  primaryKey: readonly string[];
  unique: ReadonlySet<string>;
}

/** A live table's shape, and how many triggers are on it. */
export interface LiveTableShape extends TableShape {
  triggers: number;
}

/**
 * Whether a complete rebuild block keeps its table, judged against the
 * columns the table has where the block starts.
 *
 * The copy fills every column the twin declares from the same-named column of
 * the table, so when each of them is a live column the rows survive under the
 * table's own name: the block keeps the table and drops the live columns the
 * twin leaves out. That is how SQLite removes a column it cannot drop in
 * place, such as one a check constraint names. A twin declaring a column the
 * table does not have, or a table whose live columns were not read, leaves
 * nothing to compare the copy against, and the block is the drop of the table
 * it then is.
 */
function keptBy(
  block: {
    table: string;
    columns: readonly string[];
    recreated: Recreated;
  },
  live: ReadonlySet<string> | undefined,
  dropAt: number
): KeptTable | undefined {
  if (live === undefined || live.size === 0) return undefined;
  if (!block.columns.every(column => live.has(column))) return undefined;
  const declared = new Set(block.columns);
  return {
    dropAt,
    table: block.table,
    droppedColumns: [...live].filter(column => !declared.has(column)),
    recreated: block.recreated,
  };
}

/**
 * What a rebuild block puts back on its table: the foreign keys and checks
 * its twin declares under a name, and the indexes the `CREATE INDEX`
 * statements directly after the rename create on the table, as the pipeline
 * writes them (`sqliteTableRebuildStatements`). Dropping the old table took
 * every index and constraint it had, so anything else is gone afterwards.
 *
 * Only a name counts, matched against the element rows' names. An unnamed
 * constraint and an inline `UNIQUE`, which SQLite backs with an index it
 * names itself, put back no element any row records; an index created
 * anywhere later in the list is not counted, so a block that relies on one
 * is judged as taking it.
 */
function recreatedBy(
  block: {
    table: string;
    constraints: ReadonlyMap<string, "fk" | "check">;
    shape: TableShape;
  },
  statements: readonly string[],
  from: number,
  dialect: SupportedDialect
): Recreated {
  const index = new Set<string>();
  for (let k = from; k < statements.length; k += 1) {
    const tokens = soleStatementTokens(statements[k], dialect);
    const created = tokens && indexCreatedOn(tokens);
    if (created === undefined || created.table !== block.table) break;
    index.add(created.index);
  }
  const named = (kind: "fk" | "check") =>
    new Set(
      [...block.constraints]
        .filter(([, constraint]) => constraint === kind)
        .map(([name]) => name)
    );
  return {
    index,
    fk: named("fk"),
    check: named("check"),
    shape: block.shape,
  };
}

/**
 * The index and table of `CREATE [UNIQUE] INDEX [IF NOT EXISTS] i ON t (`,
 * both unqualified, or undefined when the statement is not one. `IF NOT
 * EXISTS` still creates the index after a rebuild: index names are unique
 * in the schema, and the drop took the one of that name with its table.
 */
function indexCreatedOn(
  tokens: readonly Token[]
): { index: string; table: string } | undefined {
  const creating = new TokenCursor(tokens);
  if (!creating.word("CREATE")) return undefined;
  creating.word("UNIQUE");
  if (!creating.word("INDEX")) return undefined;
  creating.ifExists();
  const index = creating.name();
  if (index === undefined || !creating.word("ON")) return undefined;
  const table = creating.name();
  if (table === undefined || !creating.punct("(")) return undefined;
  return { index, table };
}

/** Words after ADD or DROP that name something other than a column. */
const NON_COLUMN_ELEMENTS = new Set([
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "FOREIGN",
  "PRIMARY",
  "UNIQUE",
  "CHECK",
  "DEFAULT",
  "NOT",
  "FULLTEXT",
  "SPATIAL",
  "PARTITION",
]);

/**
 * Applies one statement's effect on the tracked tables' columns: a
 * single-clause `ALTER TABLE t ADD [COLUMN] c`, `DROP [COLUMN] c` or
 * `RENAME [COLUMN] a TO b` moves them; anything else that touches a tracked
 * table stops it being tracked.
 */
function followColumnChange(
  tokens: readonly Token[],
  columns: Map<string, Set<string>>
): void {
  const cursor = new TokenCursor(tokens);
  if (cursor.word("DROP") || cursor.word("CREATE")) {
    forgetTable(cursor, columns);
    return;
  }
  if (!cursor.word("ALTER") || !cursor.word("TABLE")) return;
  followAlterTable(cursor, columns);
}

/**
 * A tracked table dropped or created outside a rebuild block, from past the
 * DROP or CREATE: whatever it holds afterwards is not what was read, so it
 * stops being tracked.
 */
function forgetTable(
  cursor: TokenCursor,
  columns: Map<string, Set<string>>
): void {
  // MariaDB's `CREATE OR REPLACE TABLE` replaces the table as a DROP and a
  // CREATE of it would.
  if (cursor.word("OR")) cursor.word("REPLACE");
  cursor.word("TEMPORARY");
  if (!cursor.word("TABLE")) return;
  cursor.ifExists();
  const table = cursor.name();
  if (table === undefined) columns.clear();
  else columns.delete(table);
}

/**
 * An `ALTER TABLE` of a tracked table, from past `ALTER TABLE`: its one
 * column clause moves the table's columns, and anything else stops the
 * table being tracked.
 */
function followAlterTable(
  cursor: TokenCursor,
  columns: Map<string, Set<string>>
): void {
  cursor.ifExists();
  cursor.word("ONLY");
  const table = cursor.name();
  if (table === undefined) {
    columns.clear();
    return;
  }
  // PostgreSQL's `*` after the name alters the table itself as well.
  cursor.punct("*");
  const set = columns.get(table);
  if (set !== undefined && !applyColumnClause(cursor, set)) {
    columns.delete(table);
  }
}

/**
 * Applies the one clause after `ALTER TABLE t` to `set`, returning whether it
 * was a column change this understands — false for anything else, including
 * a second clause.
 */
function applyColumnClause(cursor: TokenCursor, set: Set<string>): boolean {
  const adding = cursor.word("ADD");
  if (adding || cursor.word("DROP")) return applyAddOrDrop(cursor, set, adding);
  if (cursor.word("RENAME")) return applyColumnRename(cursor, set);
  return false;
}

/**
 * `ADD [COLUMN] [IF [NOT] EXISTS] c` or `DROP [COLUMN] [IF EXISTS] c`, from
 * past the ADD or DROP, as the only clause of its statement.
 */
function applyAddOrDrop(
  cursor: TokenCursor,
  set: Set<string>,
  adding: boolean
): boolean {
  if (cursor.peekWord(NON_COLUMN_ELEMENTS)) return false;
  cursor.word("COLUMN");
  cursor.ifExists();
  const column = cursor.name();
  if (column === undefined || cursor.hasTopLevelComma()) return false;
  if (adding) set.add(column);
  else set.delete(column);
  return true;
}

/** Words after RENAME that rename the table rather than a column. */
const TABLE_RENAME_WORDS = new Set(["TO", "AS"]);

/**
 * `RENAME [COLUMN] a TO b`, from past the RENAME, as the whole rest of the
 * statement, of a column the table has.
 */
function applyColumnRename(cursor: TokenCursor, set: Set<string>): boolean {
  if (cursor.peekWord(TABLE_RENAME_WORDS)) return false;
  cursor.word("COLUMN");
  const from = cursor.name();
  if (from === undefined || !cursor.word("TO")) return false;
  const to = cursor.name();
  if (to === undefined || !cursor.done || !set.delete(from)) return false;
  set.add(to);
  return true;
}

/**
 * The tables the statement list rebuilds in blocks of that shape — the
 * tables whose live columns `rebuildBlockStatements` needs.
 */
export function rebuiltTables(
  statements: readonly string[],
  dialect: SupportedDialect
): string[] {
  const tables = new Set<string>();
  for (let i = 0; i + 3 < statements.length; i += 1) {
    const block = rebuildBlockAt(statements, i, dialect);
    if (block) tables.add(block.table);
  }
  return [...tables];
}

/**
 * The indexes of the statements, within a statement list, that copy a table's
 * rows into its rebuild twin in a block of that shape: rows that were the
 * table's before the block and are its again after it.
 */
export function rebuildCopyStatements(
  statements: readonly string[],
  dialect: SupportedDialect
): ReadonlySet<number> {
  const copies = new Set<number>();
  for (let i = 0; i + 3 < statements.length; i += 1) {
    if (rebuildBlockAt(statements, i, dialect)) copies.add(i + 1);
  }
  return copies;
}

/** A table's live columns, lower-cased, by lower-cased table name. */
export type LiveColumns = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * The table a block of rebuild shape starting at `i` rebuilds, and the
 * columns its twin declares, if one starts there.
 */
function rebuildBlockAt(
  statements: readonly string[],
  i: number,
  dialect: SupportedDialect
):
  | {
      table: string;
      columns: string[];
      constraints: ReadonlyMap<string, "fk" | "check">;
      shape: TableShape;
    }
  | undefined {
  // Only SQLite's. It is the one dialect that changes a constraint by
  // rebuilding, and the only one the pipeline writes the block for. On
  // PostgreSQL and MySQL dropping the table also takes what no twin can
  // declare — its triggers, grants, policies, comments and owned sequences
  // — so there the block is read as the drop it is.
  if (dialect !== "sqlite") return undefined;
  const [create, copy, drop, rename] = statements
    .slice(i, i + 4)
    .map(statement => soleStatementTokens(statement, dialect));
  if (!create || !copy || !drop || !rename) return undefined;
  const twin = twinRebuiltBy(create, copy, drop, rename);
  if (twin === undefined) return undefined;
  return {
    table: twin.table,
    columns: twin.columns,
    constraints: namedConstraints(create),
    shape: twinShape(create),
  };
}

/**
 * The twin a block's four statements rebuild through, if they have rebuild
 * shape: the twin's creation, the copy into it, the drop of the table and
 * the rename back.
 */
function twinRebuiltBy(
  create: readonly Token[],
  copy: readonly Token[],
  drop: readonly Token[],
  rename: readonly Token[]
): RebuildTwin | undefined {
  const twin = createdTwin(create);
  if (twin === undefined) return undefined;
  return copiesIntoTwin(copy, twin) &&
    dropsTable(drop, twin.table) &&
    renamesTwinBack(rename, twin)
    ? twin
    : undefined;
}

/**
 * The foreign keys and checks a `CREATE TABLE` body declares under a name,
 * lower-cased: each `CONSTRAINT <name>` directly inside the body, a table
 * constraint or one on a column, followed by `CHECK`, `FOREIGN KEY` or
 * `REFERENCES`. A named `UNIQUE` or `PRIMARY KEY` is neither.
 */
function namedConstraints(
  tokens: readonly Token[]
): ReadonlyMap<string, "fk" | "check"> {
  const named = new Map<string, "fk" | "check">();
  const open = tokens.findIndex(token => isPunct(token, "("));
  if (open === -1) return named;
  let depth = 0;
  for (let k = open; k < tokens.length; k += 1) {
    depth = depthAfter(tokens[k], depth);
    if (depth !== 1 || !isWord(tokens[k], "CONSTRAINT")) continue;
    const name = writtenName(tokens[k + 1])?.toLowerCase();
    const kind = constraintKind(tokens[k + 2]);
    if (name !== undefined && kind !== undefined) named.set(name, kind);
  }
  return named;
}

/**
 * The shape a rebuild's `CREATE TABLE __new_t (...)` declares
 * (`TableShape`): each column's type, NOT NULL and default, the primary key
 * declared on a column or as a table constraint, and the unique constraints
 * declared either way.
 */
function twinShape(tokens: readonly Token[]): TableShape {
  const shape = {
    columns: new Map<string, ColumnShape>(),
    primaryKey: [] as string[],
    unique: new Set<string>(),
  };
  for (const item of bodyItems(tokens)) {
    if (item[0]?.kind === "word" && TABLE_CONSTRAINT_WORDS.has(item[0].upper)) {
      readTableConstraintShape(item, shape);
    } else {
      readColumnShape(item, shape);
    }
  }
  shape.primaryKey.sort();
  return shape;
}

/**
 * The items of a `CREATE TABLE` body — each column definition or table
 * constraint — split at the commas directly inside it.
 */
function bodyItems(tokens: readonly Token[]): Token[][] {
  const open = tokens.findIndex(token => isPunct(token, "("));
  const items: Token[][] = [[]];
  let depth = 1;
  for (const token of tokens.slice(open + 1)) {
    depth = depthAfter(token, depth);
    if (depth === 0) break;
    if (depth === 1 && isPunct(token, ",")) items.push([]);
    else items[items.length - 1].push(token);
  }
  return items;
}

/** A table constraint's `PRIMARY KEY (...)` or `UNIQUE (...)`, if it is one. */
function readTableConstraintShape(
  item: readonly Token[],
  shape: { primaryKey: string[]; unique: Set<string> }
): void {
  const at = isWord(item[0], "CONSTRAINT") ? 2 : 0;
  if (isWord(item[at], "PRIMARY") && isWord(item[at + 1], "KEY")) {
    shape.primaryKey.push(...listedColumns(item, at + 2));
  } else if (isWord(item[at], "UNIQUE")) {
    shape.unique.add(columnSetKey(listedColumns(item, at + 1)));
  }
}

/**
 * The columns a parenthesised list starting at `at` names: the first name of
 * each of its entries, lower-cased, past any `COLLATE` or ordering after it.
 */
function listedColumns(item: readonly Token[], at: number): string[] {
  const columns: string[] = [];
  let depth = 0;
  let entryStart = true;
  for (const token of item.slice(at)) {
    depth = depthAfter(token, depth);
    if (depth === 0) break;
    if (depth === 1 && isPunct(token, ",")) entryStart = true;
    else if (entryStart && depth === 1 && !isPunct(token, "(")) {
      columns.push(writtenName(token)?.toLowerCase() ?? "");
      entryStart = false;
    }
  }
  return columns;
}

/**
 * Words that end a column's declared type: the first of its constraints.
 */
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

/**
 * One column definition's shape: the type is every token before its first
 * constraint, and its constraints are read where they stand directly in the
 * definition, not inside a CHECK's or a default's parentheses.
 */
function readColumnShape(
  item: readonly Token[],
  shape: {
    columns: Map<string, ColumnShape>;
    primaryKey: string[];
    unique: Set<string>;
  }
): void {
  const name = writtenName(item[0])?.toLowerCase();
  if (name === undefined) return;
  let typeEnd = 1;
  while (typeEnd < item.length && !isColumnConstraintWord(item[typeEnd])) {
    typeEnd += 1;
  }
  const column: ColumnShape = {
    type: fingerprint(item.slice(1, typeEnd)),
    notNull: false,
    default: undefined,
  };
  let depth = 0;
  for (let k = typeEnd; k < item.length; k += 1) {
    if (depth === 0) readColumnConstraint(item, k, name, column, shape);
    depth = depthAfter(item[k], depth);
  }
  shape.columns.set(name, column);
}

/** Whether `token` opens a column constraint (`COLUMN_CONSTRAINT_WORDS`). */
function isColumnConstraintWord(token: Token): boolean {
  return token.kind === "word" && COLUMN_CONSTRAINT_WORDS.has(token.upper);
}

/** The column constraint at `k`, if one starts there, recorded on `column`. */
function readColumnConstraint(
  item: readonly Token[],
  k: number,
  name: string,
  column: ColumnShape,
  shape: { primaryKey: string[]; unique: Set<string> }
): void {
  const token = item[k];
  if (token.kind !== "word") return;
  if (token.upper === "NOT" && isWord(item[k + 1], "NULL")) {
    column.notNull = true;
  } else if (token.upper === "PRIMARY" && isWord(item[k + 1], "KEY")) {
    shape.primaryKey.push(name);
  } else if (token.upper === "UNIQUE") {
    shape.unique.add(name);
  } else if (token.upper === "DEFAULT") {
    column.default = fingerprint(item.slice(k + 1, defaultEnd(item, k + 1)));
  }
}

/**
 * Where a column default starting at `at` ends: past a parenthesised
 * expression, a signed literal, or the one token it otherwise is.
 */
function defaultEnd(item: readonly Token[], at: number): number {
  if (isPunct(item[at], "(")) {
    let depth = 0;
    for (let k = at; k < item.length; k += 1) {
      depth = depthAfter(item[k], depth);
      if (depth === 0) return k + 1;
    }
    return item.length;
  }
  return isPunct(item[at], "-") || isPunct(item[at], "+") ? at + 2 : at + 1;
}

/** The key a unique constraint's columns are compared under. */
export function columnSetKey(columns: readonly string[]): string {
  return [...columns].sort().join(",");
}

/**
 * Tokens spelled for comparison: keywords upper-cased, names lower-cased and
 * quoted, strings as their text in single quotes, one space between tokens,
 * and parentheses around the whole stripped — so the same type or default
 * written with other spacing, case or bracketing compares equal. Undefined
 * for no tokens.
 */
function fingerprint(tokens: readonly Token[]): string | undefined {
  let inner = tokens;
  while (
    inner.length >= 2 &&
    isPunct(inner[0], "(") &&
    matchingParen(inner) === inner.length - 1
  ) {
    inner = inner.slice(1, -1);
  }
  return inner.length === 0 ? undefined : inner.map(tokenText).join(" ");
}

/** Where the parenthesis opening `tokens` closes. */
function matchingParen(tokens: readonly Token[]): number {
  let depth = 0;
  for (let k = 0; k < tokens.length; k += 1) {
    depth = depthAfter(tokens[k], depth);
    if (depth === 0) return k;
  }
  return -1;
}

/** One token as `fingerprint` spells it. */
function tokenText(token: Token): string {
  switch (token.kind) {
    case "word":
      return token.upper;
    case "name":
      return `"${token.name.toLowerCase()}"`;
    case "string":
      return `'${token.asName ?? ""}'`;
    case "punct":
      return token.char;
    default:
      return token.kind;
  }
}

/**
 * A live type's or default's text, read by the lexer the twin is read by and
 * spelled by `fingerprint`, so the two compare as the same SQL; a text the
 * lexer cannot read gives a spelling no twin matches.
 */
export function fingerprintOf(text: string): string | undefined {
  const tokens = soleStatementTokens(text, "sqlite");
  return tokens === undefined ? "\u0000unreadable" : fingerprint(tokens);
}

/**
 * Whether a rebuild's twin keeps what the live table has besides its rows,
 * columns and named elements (`TableShape`): the same primary key, each
 * unique constraint over columns it keeps, and for every column it declares
 * the live type, the live NOT NULL and the live default. A twin may add
 * constraints, never take them. A table with triggers is never kept, since no
 * twin can declare them; nor is one whose shape was not read.
 */
export function shapeKept(
  live: LiveTableShape | undefined,
  twin: TableShape
): boolean {
  if (live === undefined || live.triggers > 0) return false;
  if (
    live.primaryKey.length > 0 &&
    live.primaryKey.join(",") !== twin.primaryKey.join(",")
  ) {
    return false;
  }
  const keptUnique = [...live.unique].every(
    set =>
      twin.unique.has(set) ||
      set.split(",").some(column => !twin.columns.has(column))
  );
  // Only the columns the table has can be stripped. A twin column the live
  // table lacks is one an earlier statement of the list adds (an `ADD
  // COLUMN` before the rebuild that puts a contributed key on it), which
  // takes nothing from the table: the live columns the twin leaves out are
  // judged as drops on their own, and a copy naming a column that exists
  // nowhere fails before a row moves.
  return (
    keptUnique &&
    [...twin.columns].every(([name, column]) => {
      const before = live.columns.get(name);
      return before === undefined || columnKept(before, column);
    })
  );
}

/** Whether a twin's column keeps the live column's type, NOT NULL and default. */
function columnKept(live: ColumnShape | undefined, twin: ColumnShape): boolean {
  if (live === undefined) return false;
  return (
    live.type === twin.type &&
    (!live.notNull || twin.notNull) &&
    (live.default === undefined || live.default === twin.default)
  );
}

/** The parenthesis depth after `token`, given the depth before it. */
function depthAfter(token: Token, depth: number): number {
  if (isPunct(token, "(")) return depth + 1;
  return isPunct(token, ")") ? depth - 1 : depth;
}

/** The element row kind a constraint clause opening with `token` makes. */
function constraintKind(token: Token | undefined): "fk" | "check" | undefined {
  if (token?.kind !== "word") return undefined;
  if (token.upper === "CHECK") return "check";
  return token.upper === "FOREIGN" || token.upper === "REFERENCES"
    ? "fk"
    : undefined;
}

/** A rebuild's twin: its name, the table it rebuilds, the columns it declares. */
interface RebuildTwin {
  twin: string;
  table: string;
  columns: string[];
}

/**
 * A block's first statement: `CREATE TABLE [IF NOT EXISTS] __new_t (...)`
 * declaring at least one column, and nothing after its body.
 */
function createdTwin(tokens: readonly Token[]): RebuildTwin | undefined {
  const creating = new TokenCursor(tokens);
  if (!creating.word("CREATE") || !creating.word("TABLE")) return undefined;
  creating.ifExists();
  const twin = creating.name();
  if (!twin?.startsWith(REBUILD_PREFIX)) return undefined;
  const columns = creating.columnDefinitions();
  if (!columns || columns.length === 0 || !creating.done) return undefined;
  return { twin, table: twin.slice(REBUILD_PREFIX.length), columns };
}

/**
 * A block's copy: `INSERT INTO __new_t (c1, c2) SELECT c1, c2 FROM t`, both
 * lists the twin's columns in its order, and nothing after the FROM.
 */
function copiesIntoTwin(
  tokens: readonly Token[],
  { twin, table, columns }: RebuildTwin
): boolean {
  const copying = new TokenCursor(tokens);
  if (!copying.word("INSERT") || !copying.word("INTO")) return false;
  if (copying.name() !== twin) return false;
  const into = copying.nameList();
  if (!copying.word("SELECT")) return false;
  const selected = copying.bareNameList();
  if (!copying.word("FROM") || copying.name() !== table || !copying.done) {
    return false;
  }
  return sameColumns(into, columns) && sameColumns(selected, columns);
}

/** Whether `list` names exactly `columns`, in the same order. */
function sameColumns(
  list: readonly string[] | undefined,
  columns: readonly string[]
): boolean {
  return (
    list !== undefined &&
    list.length === columns.length &&
    list.every((name, at) => name === columns[at])
  );
}

/** A block's drop: `DROP TABLE [IF EXISTS] t`, and nothing after it. */
function dropsTable(tokens: readonly Token[], table: string): boolean {
  const dropping = new TokenCursor(tokens);
  if (!dropping.word("DROP") || !dropping.word("TABLE")) return false;
  dropping.ifExists();
  return dropping.name() === table && dropping.done;
}

/** A block's last statement: `ALTER TABLE __new_t RENAME TO t`, and no more. */
function renamesTwinBack(
  tokens: readonly Token[],
  { twin, table }: RebuildTwin
): boolean {
  const renaming = new TokenCursor(tokens);
  if (!renaming.word("ALTER") || !renaming.word("TABLE")) return false;
  if (renaming.name() !== twin) return false;
  if (!renaming.word("RENAME") || !renaming.word("TO")) return false;
  return renaming.name() === table && renaming.done;
}
