/**
 * Whether the snapshot shows each clause of an `ALTER TABLE`: column changes,
 * MySQL's restated columns, element renames, and what an `ADD` or `DROP`
 * names.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import {
  collationRecordedFor,
  recordedCollationRead,
} from "../restated-collation";
import { StatementCursor, type StatementToken } from "../statement-cursor";

import {
  TABLE_INDEX_WORDS,
  indexDefinitionOf,
  statesIndexOrder,
  tableIndexStatesMore,
} from "./index-forms";
import { known } from "./proof-context";
import type { FileContext } from "./proof-context";
import {
  GROUP,
  elementWord,
  groupsAsOne,
  nextIn,
  plainColumnName,
  renamePairs,
} from "./statement-parts";

/** What `ALTER [COLUMN] c` may go on to change: what the snapshot records of a column. */
const COLUMN_CHANGES: readonly (readonly string[])[] = [
  ["TYPE"],
  ["SET", "DATA", "TYPE"],
  ["SET", "NOT", "NULL"],
  ["DROP", "NOT", "NULL"],
  ["SET", "DEFAULT"],
  ["DROP", "DEFAULT"],
];

/** `ALTER TABLE [IF EXISTS] [ONLY] t <clause>[, <clause>...]`, every clause on the list. */
export function alterTableShown(
  cursor: StatementCursor,
  file: FileContext
): boolean {
  cursor.acceptCondition();
  if (file.dialect === "postgresql") cursor.accept("ONLY");
  const name = cursor.name();
  if (!known(name, file)) return false;
  return cursor
    .clauses()
    .every(tokens =>
      alterClauseShown(new StatementCursor(tokens), { ...file, table: name })
    );
}

/** One `ALTER TABLE` clause's reader: whether what it changes is one the snapshot records. */
type ClauseReader = readonly [
  readonly string[],
  (clause: StatementCursor, file: FileContext) => boolean,
];

/**
 * The `ALTER TABLE` clauses on the list, by their leading words. A table rename is not among them:
 * it must be a statement's only clause, and is read as a rename (`tableRenamesOf`).
 */
const CLAUSE_READERS: readonly ClauseReader[] = [
  [["ADD"], (clause, file) => elementFollows(clause, file, true)],
  [["DROP"], (clause, file) => elementFollows(clause, file, false)],
  [["ALTER"], columnChangeShown],
  [["MODIFY"], restatedColumnShown],
  [["CHANGE"], restatedColumnShown],
  [["VALIDATE", "CONSTRAINT"], (_clause, file) => file.dialect !== "mysql"],
  [["RENAME"], elementRenameShown],
];

/** One `ALTER TABLE` clause: what it changes is a column, constraint, index or key. */
function alterClauseShown(clause: StatementCursor, file: FileContext): boolean {
  const reader = CLAUSE_READERS.find(([words]) => clause.accept(...words));
  return reader !== undefined && reader[1](clause, file);
}

/**
 * `ALTER [COLUMN] c` then what the snapshot records of a column: its type (converted by a plain
 * cast of itself, `castsItself`), whether it is nullable, its default.
 */
function columnChangeShown(clause: StatementCursor): boolean {
  clause.accept("COLUMN");
  const column = clause.name();
  if (column === undefined) return false;
  const change = COLUMN_CHANGES.find(words => clause.accept(...words));
  if (change === undefined) return false;
  return change.at(-1) !== "TYPE" || castsItself(clause.rest(), column);
}

/** Whether a token is a word, as a keyword or a bare name is, and not a literal or a symbol. */
const isKeyword = (token: StatementToken | undefined): boolean =>
  typeof token === "string" && /^[A-Z_]/.test(token);

/** Type words that say more than a type: a key the database assigns, or a character set. */
const TYPES_BEYOND_SNAPSHOT = new Set([
  "SERIAL",
  "NATIONAL",
  "NCHAR",
  "NVARCHAR",
]);

/** Words that are part of a type after its name: `double precision`, `bigint unsigned`. */
const TYPE_WORDS = new Set(["PRECISION", "UNSIGNED", "SIGNED", "ZEROFILL"]);

/**
 * MySQL's `MODIFY [COLUMN] c ...` and `CHANGE [COLUMN] a b ...`: a column's definition restated,
 * in the one shape `migrate:create` writes, which names only what the snapshot records of a
 * column: `<type> [COLLATE <collation>] [NULL | NOT NULL] [DEFAULT <value>]`, the collation only
 * the one the file's end records for that column (the slug's exact collation). A clause that
 * states anything else, a position (`FIRST`, `AFTER`) included, changes what no snapshot shows.
 * What the clause leaves out is asked of the live column (`restatedColumnsKeep`).
 */
function restatedColumnShown(
  clause: StatementCursor,
  file: FileContext
): boolean {
  if (file.dialect !== "mysql") return false;
  const renames = clause.peek(-1) === "CHANGE";
  clause.accept("COLUMN");
  clause.acceptCondition();
  let column = clause.name();
  if (column === undefined) return false;
  if (renames) {
    column = clause.name();
    if (column === undefined) return false;
  }
  const recorded = collationRecordedFor(
    file.objects.endCollations,
    file.table,
    column
  );
  return statesOnlyWhatSnapshotRecords(groupsAsOne(clause.rest()), recorded);
}

/**
 * Whether a restated column's definition, each parenthesised group read as one token, is a type
 * followed by nothing but the collation the file's end records for it (`recorded`), its
 * nullability and its default.
 */
function statesOnlyWhatSnapshotRecords(
  declared: readonly StatementToken[],
  recorded: string | undefined
): boolean {
  const [type, ...after] = declared;
  if (typeof type !== "string" || TYPES_BEYOND_SNAPSHOT.has(type)) return false;
  const rest = new StatementCursor(after);
  typeTailRead(rest);
  while (!rest.done()) {
    if (rest.accept("NOT", "NULL") || rest.accept("NULL")) continue;
    const collation = recordedCollationRead(rest, recorded);
    if (collation === "other") return false;
    if (collation === "recorded") continue;
    if (!rest.accept("DEFAULT") || !defaultValueRead(rest)) return false;
  }
  return true;
}

/** Reads past a type's size and the words that belong to it: `decimal(10,2) unsigned`. */
function typeTailRead(rest: StatementCursor): void {
  while (rest.accept(GROUP) || nextIn(rest, TYPE_WORDS)) {
    if (nextIn(rest, TYPE_WORDS)) rest.at += 1;
  }
}

/**
 * Reads a default's value, after `DEFAULT`: one word with any arguments (`NULL`,
 * `CURRENT_TIMESTAMP(3)`), or one literal, signed or not, in as many pieces as the reading gives a
 * number, or an expression in parentheses. False where no value stands there. A word after the
 * value is not part of it, and is left for the caller to refuse.
 */
function defaultValueRead(rest: StatementCursor): boolean {
  if (!rest.accept("-")) rest.accept("+");
  if (rest.done()) return false;
  if (isKeyword(rest.peek())) {
    if (rest.isWord("NOT") || rest.isWord("DEFAULT")) return false;
    rest.at += 1;
    rest.accept(GROUP);
    return true;
  }
  if (rest.accept(GROUP)) return true;
  while (!rest.done() && !isKeyword(rest.peek()) && !rest.isWord(GROUP)) {
    rest.at += 1;
  }
  return true;
}

/** `RENAME [COLUMN] a TO b`, or MySQL's `RENAME INDEX|KEY a TO b`, as the whole clause. */
function elementRenameShown(
  clause: StatementCursor,
  file: FileContext
): boolean {
  const index =
    file.dialect === "mysql" &&
    (clause.accept("INDEX") || clause.accept("KEY"));
  if (!index) clause.accept("COLUMN");
  return renamePairs(clause)?.length === 1;
}

/**
 * What follows `ADD` or `DROP`: an element word the list names, or a column's name (a quoted name,
 * or a plain word that is not a keyword of another clause).
 */
function elementFollows(
  clause: StatementCursor,
  file: FileContext,
  adding: boolean
): boolean {
  if (adding && clause.accept("CONSTRAINT"))
    return namedConstraintAdded(clause, file.dialect);
  const next = clause.peek();
  if (typeof next !== "string") return clause.name() !== undefined;
  // An index, key or exclusion added without a name is read as the table body reads it.
  if (adding && TABLE_INDEX_WORDS[file.dialect].has(next)) {
    return !tableIndexStatesMore(clause, file.dialect);
  }
  return elementWord(next, file.dialect) || plainColumnName(next);
}

/** A named constraint added must be of a kind the snapshot records: not an `EXCLUDE`, say. */
function namedConstraintAdded(
  clause: StatementCursor,
  dialect: SupportedDialect
): boolean {
  if (clause.name() === undefined) return false;
  // A unique or primary key is an index: one that states an order is not shown
  // (`statesIndexOrder`), read past its kind words and, on MySQL, its index's own name.
  return (
    nextIn(clause, CONSTRAINT_KINDS) &&
    !statesIndexOrder(indexDefinitionOf(clause, dialect))
  );
}

/** The kinds of constraint the snapshot records. */
const CONSTRAINT_KINDS = new Set(["UNIQUE", "PRIMARY", "FOREIGN", "CHECK"]);

/**
 * Whether what follows a column's new type converts each value by a plain cast of the column
 * itself, as `migrate:create` writes it (`USING "c"` or `USING "c"::<type>`), or names no
 * conversion. Any other `USING` rewrites the values by an expression the snapshot cannot show.
 */
function castsItself(tail: readonly StatementToken[], column: string): boolean {
  const at = tail.indexOf("USING");
  if (at === -1) return true;
  const using = new StatementCursor(tail.slice(at + 1));
  if (using.name() !== column) return false;
  if (using.done()) return true;
  if (!using.accept(":", ":") && !using.accept("::")) return false;
  return using
    .rest()
    .every(
      token =>
        typeof token === "string" &&
        (/^[A-Z_][A-Z0-9_]*$/.test(token) ||
          /^[0-9]+$/.test(token) ||
          ["(", ")", ",", "[", "]"].includes(token))
    );
}
