/**
 * The constraints and indexes a statement makes or validates under a name,
 * where each stands once the file has run, and whether the live database holds
 * each as its definition declares.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { NextlySchemaSnapshot } from "../../pipeline/diff/types";
import {
  cursorOf,
  StatementCursor,
  type StatementToken,
} from "../statement-cursor";
import type {
  LiveSchema,
  LiveSchemaWithColumnFacts,
} from "../statement-judgement";

import { whereItEnds } from "./column-ends";
import { indexHeadOf } from "./index-forms";
import {
  EXACT,
  alteredTableOf,
  columnDefinitions,
  columnsAdded,
  createdBodyOf,
  createdTable,
  hasRun,
  opensColumnConstraint,
  outsideParentheses,
  topLevelPositions,
} from "./statement-parts";

/**
 * Whether the foreign keys and checks a `CREATE TABLE` declares in its body, as the target snapshot
 * records them, are ones the live database can use: on PostgreSQL a constraint added `NOT VALID`
 * is there but unvalidated, which the snapshot comparison cannot see (`LiveSchema.usable`). True
 * for any other statement.
 */
export function inlineConstraintsUsable(
  statement: string,
  dialect: SupportedDialect,
  sides: { target: NextlySchemaSnapshot },
  schema: LiveSchema
): boolean {
  const name = createdTable(statement, dialect);
  const table = sides.target.tables.find(
    each => each.name.toLowerCase() === name
  );
  if (table === undefined) return true;
  return [...(table.foreignKeys ?? []), ...(table.checks ?? [])].every(
    constraint =>
      schema.usable({
        kind: "constraint",
        table: table.name,
        name: constraint.name,
      })
  );
}

/**
 * A constraint or index a statement makes or validates under a name, with the tokens after the
 * name: what the live database can hold another way under that same name.
 */
interface NamedObject {
  kind: "constraint" | "validated" | "index";
  table: string;
  name: string;
  tail: StatementToken[];
  /** An index made unique: on MySQL a constraint too, which `DROP CONSTRAINT` removes. */
  unique?: boolean;
  /** The column a constraint is named inside: it goes where the column goes. */
  column?: string;
}

/** `CONSTRAINT n ...`, read after `CONSTRAINT`, as a named constraint of `table`. */
function namedConstraint(
  clause: StatementCursor,
  table: string
): NamedObject[] {
  const name = clause.name();
  return name === undefined
    ? []
    : [{ kind: "constraint", table, name, tail: clause.rest() }];
}

/** The named object one `ALTER TABLE` clause makes or validates, where it does. */
function namedObjectOfClause(
  clause: StatementCursor,
  table: string,
  dialect: SupportedDialect
): NamedObject[] {
  if (clause.accept("VALIDATE", "CONSTRAINT")) {
    const name = clause.name();
    return name === undefined
      ? []
      : [{ kind: "validated", table, name, tail: [] }];
  }
  if (!clause.accept("ADD")) return [];
  if (clause.accept("CONSTRAINT")) return namedConstraint(clause, table);
  return dialect === "mysql" ? mysqlIndexElement(clause, table) : [];
}

/**
 * The index MySQL's `[UNIQUE] [INDEX | KEY] n (...)` declares, in an `ALTER TABLE ... ADD` clause
 * or a `CREATE TABLE` body: `UNIQUE n`, `INDEX n`, `KEY n`, `UNIQUE INDEX n` and `UNIQUE KEY n`.
 */
function mysqlIndexElement(
  clause: StatementCursor,
  table: string
): NamedObject[] {
  const { kinds, name } = indexHeadOf(clause, "mysql");
  const plain =
    kinds.length > 0 && kinds.every(kind => MYSQL_NAMED_INDEX_KINDS.has(kind));
  return !plain || name === undefined
    ? []
    : [
        {
          kind: "index",
          table,
          name,
          tail: clause.rest(),
          unique: kinds.includes("UNIQUE"),
        },
      ];
}

/** The kind words of a MySQL index asked about by its name: a plain or unique index or key. */
const MYSQL_NAMED_INDEX_KINDS = new Set(["UNIQUE", "INDEX", "KEY"]);

/** The index a `CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] n ON [ONLY] t` creates. */
function createdIndexOf(
  statement: string,
  dialect: SupportedDialect
): NamedObject[] {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (!cursor.accept("CREATE")) return [];
  const unique = cursor.accept("UNIQUE");
  if (!cursor.accept("INDEX")) return [];
  if (dialect === "postgresql") cursor.accept("CONCURRENTLY");
  cursor.acceptCondition();
  const name = cursor.name();
  if (name === undefined || !cursor.accept("ON")) return [];
  if (dialect === "postgresql") cursor.accept("ONLY");
  const table = cursor.name();
  return table === undefined
    ? []
    : [{ kind: "index", table, name, tail: cursor.rest(), unique }];
}

/** Every constraint and index a statement makes or validates under a name. */
function namedObjectsOf(
  statement: string,
  dialect: SupportedDialect
): NamedObject[] {
  const created = createdBodyOf(statement, dialect);
  if (created !== undefined) {
    const elements = created.clauses.flatMap(clause => {
      if (clause.accept("CONSTRAINT")) {
        return namedConstraint(clause, created.table);
      }
      return dialect === "mysql"
        ? mysqlIndexElement(clause, created.table)
        : [];
    });
    const inColumns = columnDefinitions(statement, dialect).flatMap(
      ([column, definition]) =>
        columnConstraints(created.table, column, definition)
    );
    return [...elements, ...inColumns];
  }
  const altered = alteredTableOf(statement, dialect);
  if (altered !== undefined) {
    const elements = altered.clauses.flatMap(clause =>
      namedObjectOfClause(clause, altered.table, dialect)
    );
    const inColumns = columnsAdded(statement, dialect).flatMap(
      ([table, column, definition]) =>
        columnConstraints(table, column, definition)
    );
    return [...elements, ...inColumns];
  }
  return createdIndexOf(statement, dialect);
}

/**
 * Each constraint named inside a column's definition (`c integer CONSTRAINT n REFERENCES t (id)
 * DEFERRABLE`), as a named constraint of `table`, with its own words only: its kind opens right
 * after its name, and its words end where the column's next constraint opens. It is asked what a
 * table-level constraint of the same kind is asked.
 */
function columnConstraints(
  table: string,
  column: string,
  definition: readonly StatementToken[]
): NamedObject[] {
  const opened = topLevelPositions(definition, at =>
    opensColumnConstraint(definition, at)
  );
  return opened.flatMap(at => {
    if (definition[at] !== "CONSTRAINT") return [];
    // The name, then the kind and what the kind names: either may be a word that opens a
    // constraint itself, so the constraint's words end at the first opener after them.
    const named = kindEnd(definition, at + 2);
    const end = opened.find(next => next > named) ?? definition.length;
    return namedConstraint(
      new StatementCursor(definition.slice(at + 1, end)),
      table
    ).map(object => ({ ...object, column }));
  });
}

/**
 * The position of the last token a column constraint's kind word reaches: after `REFERENCES`,
 * the table it references, schema-qualified or not, whose unquoted name may be a word that opens
 * a constraint itself (a table named `generated`). The kind word's own position for any other.
 */
function kindEnd(
  definition: readonly StatementToken[],
  kindAt: number
): number {
  if (definition[kindAt] !== "REFERENCES") return kindAt;
  const target = new StatementCursor(definition.slice(kindAt + 1));
  if (target.qualifiedName() === undefined) target.name();
  return kindAt + target.at;
}

/** What a drop by name removes: an index, any constraint, or a constraint of one kind. */
type DropKind = "index" | "constraint" | "check" | "foreign-key";

/** Words after `DROP` in an `ALTER TABLE` clause that open a named constraint, index or key. */
const DROPPED_BY_NAME: readonly (readonly [DropKind, readonly string[]])[] = [
  ["constraint", ["CONSTRAINT"]],
  ["check", ["CHECK"]],
  ["foreign-key", ["FOREIGN", "KEY"]],
  ["index", ["INDEX"]],
  ["index", ["KEY"]],
];

/** One object a statement drops by name. */
interface NamedDrop {
  /** The table the statement names: `DROP INDEX n` on PostgreSQL and SQLite names none. */
  table?: string;
  name: string;
  kind: DropKind;
}

/** The constraints and indexes one statement drops, by name and kind. */
function namedDropsOf(
  statement: string,
  dialect: SupportedDialect
): NamedDrop[] {
  const cursor = cursorOf(statement, dialect, EXACT);
  if (cursor.accept("DROP", "INDEX")) {
    if (dialect === "postgresql") cursor.accept("CONCURRENTLY");
    cursor.acceptCondition();
    const names = cursor.names() ?? [];
    const table = cursor.accept("ON") ? cursor.name() : undefined;
    return names.map(name => ({ table, name, kind: "index" as const }));
  }
  const altered = alteredTableOf(statement, dialect);
  return (altered?.clauses ?? []).flatMap(clause => {
    if (!clause.accept("DROP")) return [];
    const kind = DROPPED_BY_NAME.find(([, words]) => clause.accept(...words));
    if (kind === undefined) return [];
    clause.acceptCondition();
    const name = clause.name();
    return name === undefined
      ? []
      : [{ table: altered?.table, name, kind: kind[0] }];
  });
}

/** The word a named constraint's definition opens with (`CHECK`, `FOREIGN`), or undefined. */
function constraintKindOf(object: NamedObject): string | undefined {
  if (object.kind !== "constraint") return undefined;
  const first = outsideParentheses(object.tail)[0];
  return typeof first === "string" ? first : undefined;
}

/**
 * Which named objects a drop of each kind removes. A drop of another kind under the same name
 * removes another object, so the one the file made is still asked about. A unique constraint is
 * an index under its own name on MySQL, which an index's drop removes, and a unique index is a
 * constraint there, which a constraint's drop removes; PostgreSQL refuses an index's drop while
 * its constraint stands.
 */
const ENDED_BY: Record<
  DropKind,
  (object: NamedObject, dialect: SupportedDialect) => boolean
> = {
  constraint: (object, dialect) =>
    object.kind !== "index" || (dialect === "mysql" && object.unique === true),
  check: object => constraintKindOf(object) === "CHECK",
  "foreign-key": object =>
    ["FOREIGN", "REFERENCES"].includes(constraintKindOf(object) ?? ""),
  index: (object, dialect) =>
    object.kind === "index" ||
    (dialect === "mysql" && constraintKindOf(object) === "UNIQUE"),
};

/** Whether `drop` removes `object`, standing at `at`: same name, same table, its kind. */
function dropEnds(
  drop: NamedDrop,
  object: NamedObject,
  at: { table: string; name: string },
  dialect: SupportedDialect
): boolean {
  return (
    drop.name === at.name &&
    (drop.table === undefined || drop.table === at.table) &&
    ENDED_BY[drop.kind](object, dialect)
  );
}

/** The indexes MySQL's `ALTER TABLE t RENAME INDEX | KEY a TO b` renames, as `[from, to]`. */
function indexRenamesOf(
  statement: string,
  dialect: SupportedDialect
): { table: string; pairs: Array<[string, string]> } | undefined {
  const altered = dialect === "mysql" && alteredTableOf(statement, dialect);
  if (altered === false || altered === undefined) return undefined;
  const pairs = altered.clauses.flatMap((clause): Array<[string, string]> => {
    if (!clause.accept("RENAME")) return [];
    if (!clause.accept("INDEX") && !clause.accept("KEY")) return [];
    const from = clause.name();
    const to = clause.accept("TO") ? clause.name() : undefined;
    return from === undefined || to === undefined ? [] : [[from, to]];
  });
  return { table: altered.table, pairs };
}

/**
 * Where a named object, standing at `at`, stands after one later statement, or undefined where it
 * drops it.
 */
function objectAfter(
  object: NamedObject,
  at: { table: string; name: string },
  statement: string,
  dialect: SupportedDialect
): { table: string; name: string } | undefined {
  const dropped = namedDropsOf(statement, dialect).some(drop =>
    dropEnds(drop, object, at, dialect)
  );
  if (dropped) return undefined;
  // MySQL's `RENAME INDEX` moves what an index's drop would remove, and no other kind.
  const renames = ENDED_BY.index(object, dialect)
    ? indexRenamesOf(statement, dialect)
    : undefined;
  const renamed =
    renames?.table === at.table
      ? renames.pairs.find(([from]) => from === at.name)?.[1]
      : undefined;
  // A table is followed as its columns are: no step names the column of no name.
  const table = whereItEnds(
    { table: at.table, column: "" },
    [statement],
    dialect,
    "rows"
  )?.table;
  return table === undefined ? undefined : { table, name: renamed ?? at.name };
}

/**
 * The table and name a named object stands under once the later statements of the file have run,
 * each applied in order, or undefined where one of them drops the object or its table: nothing is
 * asked of it then.
 */
function whereObjectEnds(
  object: NamedObject,
  later: readonly string[],
  dialect: SupportedDialect
): { table: string; name: string } | undefined {
  if (columnGoneBy(object, later, dialect)) return undefined;
  let at: { table: string; name: string } | undefined = {
    table: object.table,
    name: object.name,
  };
  for (const statement of later) {
    at = objectAfter(object, at, statement, dialect);
    if (at === undefined) return undefined;
  }
  return at;
}

/**
 * Whether a later statement drops the column a constraint is named inside, or its table: the
 * constraint goes with it. False for a constraint written as its own clause.
 */
function columnGoneBy(
  object: NamedObject,
  later: readonly string[],
  dialect: SupportedDialect
): boolean {
  if (object.column === undefined) return false;
  const start = { table: object.table, column: object.column };
  return whereItEnds(start, later, dialect, "rows") === undefined;
}

/** How a foreign key's definition has its check deferred: PostgreSQL's three states. */
function declaredDeferrability(
  tail: readonly StatementToken[]
): "not" | "immediate" | "deferred" {
  const declared = outsideParentheses(tail);
  if (hasRun(declared, "NOT", "DEFERRABLE")) return "not";
  // `INITIALLY DEFERRED` makes a key deferrable whether or not the word is written.
  if (hasRun(declared, "INITIALLY", "DEFERRED")) return "deferred";
  return declared.includes("DEFERRABLE") ? "immediate" : "not";
}

/**
 * Whether one named constraint stands in the live database as its definition declares, in what
 * the snapshot does not record of it: a MySQL check enforced or not, a PostgreSQL foreign key's
 * deferrability. True for any other constraint.
 */
function constraintAsDeclared(
  object: NamedObject,
  end: { table: string; name: string },
  dialect: SupportedDialect,
  schema: LiveSchemaWithColumnFacts
): boolean {
  const declared = outsideParentheses(object.tail);
  if (dialect === "mysql" && declared[0] === "CHECK") {
    return (
      schema.checkEnforced(end.table, end.name) ===
      !hasRun(declared, "NOT", "ENFORCED")
    );
  }
  // A key named inside a column's definition opens with `REFERENCES`.
  if (
    dialect === "postgresql" &&
    (declared[0] === "FOREIGN" || declared[0] === "REFERENCES")
  ) {
    return (
      schema.keyDeferrability(end.table, end.name) ===
      declaredDeferrability(object.tail)
    );
  }
  // A unique constraint is an index under its own name on PostgreSQL and MySQL; SQLite names
  // the index it makes for one itself.
  if (dialect !== "sqlite" && declared[0] === "UNIQUE") {
    return schema.indexShape(end.table, end.name) === "plain";
  }
  return true;
}

/**
 * Whether every constraint and index the statement makes or validates under a name stands in the
 * live database as the statement leaves it. The snapshot comparison finds the name and the
 * columns; a database brought there by hand can hold under that name a constraint never
 * validated, a check not enforced, a deferrable key, or an index built by another method. Each is
 * asked about under the table and name the rest of the file leaves it with, and not at all where
 * a later statement drops it. A constraint written without a name is not asked about.
 */
export function namedObjectsStand(
  statement: string,
  later: readonly string[],
  dialect: SupportedDialect,
  schema: LiveSchemaWithColumnFacts
): boolean {
  return namedObjectsOf(statement, dialect).every(object => {
    const end = whereObjectEnds(object, later, dialect);
    if (end === undefined) return true;
    if (object.kind === "validated") {
      return schema.usable({ kind: "constraint", ...end });
    }
    if (object.kind === "index") {
      return schema.indexShape(end.table, end.name) === "plain";
    }
    return constraintAsDeclared(object, end, dialect, schema);
  });
}
