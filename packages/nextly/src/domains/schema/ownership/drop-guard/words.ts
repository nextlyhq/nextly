/**
 * The words the guard's readers recognise, and how a name is written and stored: clause
 * and keyword lists, qualifiers, and PostgreSQL's truncation of long names.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";

import type { TakenElementKind } from "./drop-reader-types";
import { isWord } from "./lexer";
import type { Token } from "./lexer";

/**
 * Words after an ALTER TABLE clause's DROP that drop something other than a
 * column.
 */
export const NOT_COLUMN_DROPS = new Set([
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "FOREIGN",
  "PRIMARY",
  "CHECK",
  "PARTITION",
]);

/**
 * The words before `PARTITION` in an ALTER TABLE clause that empty the table,
 * replace its rows or change which partitions it has: PostgreSQL's `ATTACH`
 * and `DETACH`, MySQL's `DROP`, `TRUNCATE`, `EXCHANGE`, `DISCARD` and
 * `IMPORT`. Those that reorganise rows without losing them are not here.
 */
/**
 * What an `ALTER` clause names when it alters something other than a column:
 * a constraint, an index, a key, a check or a partition, the first word after
 * `ALTER` in those spellings.
 */
export const NOT_COLUMN_ALTERS = new Set([
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "CHECK",
  "PRIMARY",
  "FOREIGN",
  "PARTITION",
]);

/** The element an `ALTER <word>` clause changes in place, by its word. */
/** The clause words an ALTER TABLE this reader models can start with. */
export const MODELLED_CLAUSE_WORDS = new Set([
  "ADD",
  "DROP",
  "RENAME",
  "ALTER",
  "CHANGE",
  "MODIFY",
  "VALIDATE",
  "ENGINE",
  "ATTACH",
  "DETACH",
]);

/**
 * The words after ADD that name the kind of element added: a column, a
 * constraint, an index, a key or a partition. MariaDB's `IF NOT EXISTS`
 * may follow ADD directly, and `NOT` starts a `NOT NULL` constraint. A bare word after ADD that is none of these is
 * not read as a column (`isModelledClauseAt`).
 */
export const ADDED_ELEMENT_WORDS = new Set([
  "COLUMN",
  "CONSTRAINT",
  "INDEX",
  "KEY",
  "UNIQUE",
  "PRIMARY",
  "FOREIGN",
  "CHECK",
  "EXCLUDE",
  "FULLTEXT",
  "SPATIAL",
  "VECTOR",
  "PARTITION",
  "IF",
  "NOT",
]);

/**
 * MySQL table options that change none of a table's columns, indexes or
 * constraints (`isTableOptionsAt`), each taking one value.
 */
export const TABLE_OPTION_WORDS = new Set([
  "COMMENT",
  "AUTO_INCREMENT",
  "ALGORITHM",
  "LOCK",
  "ROW_FORMAT",
  "CHARSET",
  "COLLATE",
]);

/** The words a constraint starts with when its name was omitted. */
export const ANONYMOUS_CONSTRAINT_WORDS = new Set([
  "CHECK",
  "FOREIGN",
  "PRIMARY",
  "UNIQUE",
  "EXCLUDE",
]);

/** The element kind an added constraint is, from the word after its name. */
export function addedConstraintKind(
  word: string | undefined
): TakenElementKind {
  switch (word) {
    case "CHECK":
      return "check";
    case "FOREIGN":
      return "fk";
    case "PRIMARY":
    case "UNIQUE":
    case "EXCLUDE":
      return "index";
    default:
      return "constraint";
  }
}

/** The act a refusal of an unmodelled form takes. */
export const UNMODELLED_ACT = "use a form the guard cannot read";

export const ALTERED_ELEMENT_KINDS = new Map<string, TakenElementKind>([
  ["CONSTRAINT", "constraint"],
  ["CHECK", "check"],
  ["INDEX", "index"],
  ["KEY", "index"],
]);

/**
 * The word after a column's name in an in-place change: `TYPE`, `SET`,
 * `DROP`, `ADD` or `RESTART`, the forms `ALTER COLUMN` takes. A name followed
 * by anything else is not changed in place.
 */
export const IN_PLACE_CHANGE_WORDS = new Set([
  "TYPE",
  "SET",
  "DROP",
  "ADD",
  "RESET",
  "RESTART",
]);

export const PARTITION_CHANGES = new Set([
  "ATTACH",
  "DETACH",
  "DROP",
  "TRUNCATE",
  "EXCHANGE",
  "DISCARD",
  "IMPORT",
]);

/**
 * PostgreSQL's ALTER forms whose `RENAME [COLUMN]` or `RENAME ATTRIBUTE`
 * renames a plain table's column too, by their first word and the second
 * word the form needs, if any.
 */
export const RELATION_KIND_WORDS: ReadonlyMap<string, { next?: string }> =
  new Map([
    ["VIEW", {}],
    ["TYPE", {}],
    ["MATERIALIZED", { next: "VIEW" }],
    ["FOREIGN", { next: "TABLE" }],
  ]);

/** The kinds of object PostgreSQL names with two words, by the first. */
export const TWO_WORD_KINDS = new Set(["MATERIALIZED", "FOREIGN"]);

/**
 * PostgreSQL relation kinds other than tables and indexes that an ALTER can
 * rename or move to another schema (`readRelationMove`), by the first word.
 */
export const MOVABLE_RELATION_KINDS = new Set([
  "VIEW",
  "MATERIALIZED",
  "SEQUENCE",
  "FOREIGN",
  "TYPE",
]);

/** What may stand between `CREATE OR REPLACE` and `INDEX` in MariaDB. */
export const INDEX_KIND_WORDS = new Set([
  "UNIQUE",
  "FULLTEXT",
  "SPATIAL",
  "VECTOR",
]);

/** What may stand between CREATE and TABLE in a table's creation. */
export const CREATE_TABLE_MODIFIERS = new Set([
  "TEMPORARY",
  "TEMP",
  "GLOBAL",
  "LOCAL",
  "UNLOGGED",
]);

/** What PostgreSQL's CREATE makes when its body follows `AS`. */
export const ROUTINE_DEFINITIONS = new Set(["FUNCTION", "PROCEDURE"]);

/** Statement keywords that drop tables without naming them. */
export const NAMELESS_DROPS = new Set(["SCHEMA", "DATABASE", "OWNED"]);

/**
 * Whether a name with these qualifiers before it is local (`TableRef`): it
 * has none, or it is SQLite's `temp.`, whose table an unqualified name
 * reaches before the main one.
 */
export function qualifierIsLocal(
  qualifiers: readonly string[],
  dialect: SupportedDialect
): boolean {
  if (qualifiers.length === 0) return true;
  return dialect === "sqlite" && qualifiers.join(".") === "temp";
}

/**
 * Names that may change which table an unqualified name reaches wherever
 * they appear, bare or quoted: PostgreSQL's `search_path` setting, which a
 * `SET`, a function's `SET` clause or `set_config()` changes.
 */
const NAME_RESOLUTION_WORDS = new Set(["SEARCH_PATH", "SET_CONFIG"]);

/**
 * Statements that may change which table an unqualified name reaches, by the
 * word that opens them. PostgreSQL's `SET`, `RESET` and `DISCARD` may change
 * the search path or the role whose schema (`$user`) it starts with, or drop
 * the temporary tables that shadowed others; which setting a `SET` changes is
 * not read, since any of them may. Inside a dollar-quoted body they are read
 * wherever they stand, because a PL/pgSQL statement may follow `BEGIN`,
 * `THEN` or a label rather than a `;`. MySQL's `USE` changes the default
 * database.
 */
const NAME_RESOLUTION_STATEMENTS: Partial<
  Record<SupportedDialect, ReadonlySet<string>>
> = {
  postgresql: new Set(["SET", "RESET", "DISCARD"]),
  mysql: new Set(["USE"]),
};

/**
 * Statements, by the word that opens them, that may put a relation under a
 * name they spell: a CREATE of any kind, `SELECT ... INTO` (also after
 * `WITH`), and MySQL's `RENAME TABLE`. An `ALTER ... RENAME` does too.
 */
const MAY_PLACE_A_NAME = new Set(["CREATE", "SELECT", "WITH", "RENAME"]);

/**
 * Statements, by the word that opens them, that run code which may put a
 * relation under any name, spelled or not: a block, a procedure call, a
 * prepared or dynamic statement, an import of foreign tables.
 */
const MAY_PLACE_ANY_NAME = new Set(["DO", "CALL", "EXECUTE", "IMPORT"]);

/**
 * The only statements, by the word that opens them, that this guard reads
 * on PostgreSQL as putting no relation under any name. Any other may: a
 * query, function or trigger it runs can create one, and a CREATE or ALTER
 * may make a sequence or index under a name it generates rather than spells.
 */
const POSTGRES_PLACES_NOTHING = new Set([
  "DROP",
  "COMMENT",
  "GRANT",
  "REVOKE",
  "SET",
  "RESET",
]);

/**
 * Whether a statement may put a relation under a name: under any name
 * (`MAY_PLACE_ANY_NAME`, or on PostgreSQL any statement but those
 * `POSTGRES_PLACES_NOTHING` lists), under the names it spells
 * (`MAY_PLACE_A_NAME`, or an `ALTER ... RENAME`), or under none.
 */
export function placesNames(
  tokens: readonly Token[],
  dialect: SupportedDialect
): "any" | "spelled" | undefined {
  const first = tokens.find(token => token.kind === "word");
  const opener = first?.kind === "word" ? first.upper : "";
  if (MAY_PLACE_ANY_NAME.has(opener)) return "any";
  if (dialect === "postgresql") {
    return POSTGRES_PLACES_NOTHING.has(opener) ? undefined : "any";
  }
  if (MAY_PLACE_A_NAME.has(opener)) return "spelled";
  const renames =
    opener === "ALTER" && tokens.some(token => isWord(token, "RENAME"));
  return renames ? "spelled" : undefined;
}

/** What `CREATE <word> TABLE` makes that the guard does not read as a table's creation. */
const OTHER_TABLE_KINDS = new Set(["VIRTUAL", "FOREIGN"]);

/**
 * Whether a statement may make a table whose name its text does not give a reader of CREATE and
 * RENAME: it runs code (`MAY_PLACE_ANY_NAME`), it makes a virtual or foreign table, or on
 * PostgreSQL it is a query, which may call a function that makes one or select into a new one. No
 * query does on the other databases, and setting a sequence's value makes nothing. A routine's or
 * trigger's definition makes nothing either until something runs it, so its body is not asked.
 */
export function mayMakeUnreadTable(
  tokens: readonly Token[],
  dialect: SupportedDialect
): boolean {
  const opener = wordAt(tokens, 0);
  const next = wordAt(tokens, 1);
  if (MAY_PLACE_ANY_NAME.has(opener)) return true;
  if (opener === "CREATE") return OTHER_TABLE_KINDS.has(next);
  if (dialect !== "postgresql") return false;
  return opener === "WITH" || (opener === "SELECT" && next !== "SETVAL");
}

/** Whether a statement is an `ALTER TABLE IF EXISTS`, which passes where the table is not there. */
export function altersTableIfPresent(tokens: readonly Token[]): boolean {
  return (
    wordAt(tokens, 0) === "ALTER" &&
    wordAt(tokens, 1) === "TABLE" &&
    wordAt(tokens, 2) === "IF"
  );
}

/** The word at `at`, upper-cased; empty where another token or none stands there. */
function wordAt(tokens: readonly Token[], at: number): string {
  const token = tokens[at];
  return token?.kind === "word" ? token.upper : "";
}

/**
 * Words that, before `SCHEMA`, make or rename a PostgreSQL schema — which
 * may then be the `$user` schema the search path starts with.
 */
const SCHEMA_DEFINITIONS = new Set(["CREATE", "ALTER"]);

/** A name as a token spells it, before any case folding. */
export function writtenName(token: Token | undefined): string | undefined {
  switch (token?.kind) {
    case "word":
      return token.text;
    case "name":
      return token.name;
    case "string":
      return token.asName;
    default:
      return undefined;
  }
}

/**
 * Whether `token` may change which table an unqualified name reaches.
 * `opensStatement` says whether it stands where a statement may start (first
 * in its statement, or anywhere in a dollar-quoted body); `next` is the word
 * after it.
 */
export function changesNameResolution(
  token: Token,
  opensStatement: boolean,
  next: string | undefined,
  dialect: SupportedDialect
): boolean {
  if (token.kind === "name") {
    return NAME_RESOLUTION_WORDS.has(token.name.toUpperCase());
  }
  if (token.kind !== "word") return false;
  return (
    NAME_RESOLUTION_WORDS.has(token.upper) ||
    definesPostgresSchema(token.upper, next, dialect) ||
    (opensStatement &&
      (NAME_RESOLUTION_STATEMENTS[dialect]?.has(token.upper) ?? false))
  );
}

/** PostgreSQL's `CREATE SCHEMA` or `ALTER SCHEMA`, from its first word. */
function definesPostgresSchema(
  word: string,
  next: string | undefined,
  dialect: SupportedDialect
): boolean {
  return (
    dialect === "postgresql" &&
    next === "SCHEMA" &&
    SCHEMA_DEFINITIONS.has(word)
  );
}

/**
 * The longest name PostgreSQL stores, in bytes (`NAMEDATALEN - 1`). A longer
 * name is cut to its whole characters within it, in every statement, so
 * `DROP TABLE` of a name 70 bytes long drops the table its first 63 bytes
 * name.
 */
const POSTGRES_NAME_BYTES = 63;

const utf8 = new TextEncoder();

/** `name` cut as PostgreSQL cuts an over-long name: to whole characters. */
function truncatedAsPostgres(name: string): string {
  if (utf8.encode(name).length <= POSTGRES_NAME_BYTES) return name;
  let bytes = 0;
  let kept = "";
  for (const char of name) {
    bytes += utf8.encode(char).length;
    if (bytes > POSTGRES_NAME_BYTES) break;
    kept += char;
  }
  return kept;
}

/**
 * The key a name is compared under: lower-cased, and on PostgreSQL first cut
 * to the length it stores, so a name written longer is matched to the table,
 * column or element it reaches. Applied to the names a statement writes and
 * to the names the owner rows record alike.
 */
export function storedNameKey(name: string, dialect: SupportedDialect): string {
  return (
    dialect === "postgresql" ? truncatedAsPostgres(name) : name
  ).toLowerCase();
}

/** PostgreSQL's folding of an unquoted name, which lowers ASCII only. */
function foldAscii(name: string): string {
  return name.replace(/[A-Z]+/g, upper => upper.toLowerCase());
}

/**
 * Whether the name `token` spells is, lower-cased, exactly the name the
 * database stores — so a creation under it can be matched against a later
 * statement naming it. A quoted name, and on MySQL and SQLite an unquoted one
 * too, is stored as written, and `"Auth__Identities"` is another table than
 * `auth__identities` wherever case is significant; PostgreSQL lowers an
 * unquoted name's ASCII letters and nothing else.
 */
export function spelledAsStored(
  token: Token | undefined,
  dialect: SupportedDialect
): boolean {
  const written = writtenName(token);
  if (written === undefined) return false;
  const stored =
    token?.kind === "word" && dialect === "postgresql"
      ? foldAscii(written)
      : written;
  return stored === written.toLowerCase();
}

/** What MySQL's `RENAME COLUMN|INDEX|KEY` renames instead of the table. */
const MYSQL_NON_TABLE_RENAMES = new Set(["COLUMN", "INDEX", "KEY"]);

/**
 * Where the new name is in a MySQL table rename other than `RENAME TO`,
 * given the RENAME at `at` and the word after it: `RENAME AS <new>` and
 * `RENAME <new>`. Undefined for a column, index or key rename.
 */
export function mysqlRenameTargetAt(
  at: number,
  next: string | undefined
): number | undefined {
  if (next === "AS") return at + 2;
  if (next !== undefined && MYSQL_NON_TABLE_RENAMES.has(next)) {
    return undefined;
  }
  return at + 1;
}

/** Words that open a table constraint rather than a column definition. */
export const TABLE_CONSTRAINT_WORDS = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "FOREIGN",
  "UNIQUE",
  "CHECK",
]);
