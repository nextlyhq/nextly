/**
 * Where a column stands once the later statements of the file have run: the
 * steps each statement takes on a column's table and name, and the question
 * (its key, its settings or its rows) a step ends.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { cursorOf, type StatementCursor } from "../statement-cursor";

import type { FilledColumn } from "./proof-context";
import {
  EXACT,
  addsAnotherElement,
  alteredTableOf,
  droppedBy,
  tableRenamesOf,
} from "./statement-parts";

/**
 * One thing a statement does to where a column stands: its table renamed or dropped, or the
 * column itself renamed, dropped or settled again.
 */
type NameStep =
  | { table: string; column?: undefined; to: string | undefined }
  | {
      table: string;
      column: string;
      /** The column's name afterwards, where the step renames it. */
      to?: string;
      /**
       * What the step ends: `dropped`, every question about the column; `restated`, what a MySQL
       * restatement settles again and asks for itself (its settings, its key); `plain`, the key
       * the database assigned it.
       */
      ends?: "dropped" | "restated" | "plain";
    };

/** What `ALTER [COLUMN] c` goes on to say where it takes the key the database assigns away. */
const KEY_CHANGES: readonly (readonly string[])[] = [
  ["DROP", "DEFAULT"],
  ["SET", "DEFAULT"],
  ["DROP", "IDENTITY"],
  ["SET", "GENERATED"],
  ["ADD", "GENERATED"],
];

/**
 * Every step one statement takes, in the order it takes them: each pair of a table rename
 * (`tableRenamesOf`, MySQL's `RENAME TABLE a TO b, b TO c` included), each table dropped, and
 * within an `ALTER TABLE` each clause that renames, drops or settles a column again.
 */
function nameStepsOf(statement: string, dialect: SupportedDialect): NameStep[] {
  const renames = tableRenamesOf(cursorOf(statement, dialect, EXACT), dialect);
  if (renames !== undefined) {
    return renames.map(([table, to]) => ({ table, to }));
  }
  const dropped = droppedBy(statement, dialect);
  if (dropped.length > 0) {
    return dropped.map(table => ({ table, to: undefined }));
  }
  const altered = alteredTableOf(statement, dialect);
  if (altered === undefined) return [];
  return altered.clauses.flatMap(clause =>
    columnStepOf(clause, altered.table, dialect)
  );
}

/** The words an `ALTER TABLE` clause that may move or settle a column opens with. */
const COLUMN_STEP_VERBS = ["DROP", "RENAME", "CHANGE", "MODIFY", "ALTER"];

/** The step one `ALTER TABLE` clause takes on a column of `table`, where it takes one. */
function columnStepOf(
  clause: StatementCursor,
  table: string,
  dialect: SupportedDialect
): NameStep[] {
  const verb = COLUMN_STEP_VERBS.find(word => clause.accept(word));
  if (verb === undefined) return [];
  // A constraint, index or key dropped or renamed is not a column.
  if (!clause.accept("COLUMN") && addsAnotherElement(clause, dialect)) {
    return [];
  }
  clause.acceptCondition();
  const column = clause.name();
  if (column === undefined) return [];
  const step = stepAfter(verb, clause, column, dialect);
  return step === undefined ? [] : [{ table, column, ...step }];
}

/** What a clause does to the column it names, read after the column: its new name, what it ends. */
function stepAfter(
  verb: string,
  clause: StatementCursor,
  column: string,
  dialect: SupportedDialect
): { to?: string; ends?: "dropped" | "restated" | "plain" } | undefined {
  if (verb === "DROP") return { ends: "dropped" };
  if (verb === "RENAME") {
    clause.accept("TO");
    const to = clause.name();
    return to === undefined ? undefined : { to };
  }
  if (verb === "ALTER") {
    const plain =
      dialect === "postgresql" &&
      KEY_CHANGES.some(words => clause.accept(...words));
    return plain ? { ends: "plain" } : undefined;
  }
  if (dialect !== "mysql") return undefined;
  const to = verb === "CHANGE" ? clause.name() : column;
  return to === undefined ? undefined : { to, ends: "restated" };
}

/** A question the proof asks of a column: each is ended by different later statements. */
type ColumnQuestion = "key" | "settings" | "rows";

/** Whether a step that ends something ends this question (see `NameStep.ends`). */
function endsQuestion(
  ends: "dropped" | "restated" | "plain" | undefined,
  asking: ColumnQuestion
): boolean {
  if (ends === "dropped") return true;
  if (ends === "restated") return asking !== "rows";
  return ends === "plain" && asking === "key";
}

/**
 * Where a column stands after one step, or undefined where the step ends the question: a step on
 * another table or column leaves it where it was.
 */
function afterStep(
  at: FilledColumn,
  step: NameStep,
  asking: ColumnQuestion
): FilledColumn | undefined {
  if (step.table !== at.table) return at;
  if (step.column === undefined) {
    return step.to === undefined ? undefined : { ...at, table: step.to };
  }
  if (step.column !== at.column) return at;
  if (endsQuestion(step.ends, asking)) return undefined;
  return { ...at, column: step.to ?? at.column };
}

/**
 * Where a column stands once the later statements of the file have run, for one question about
 * it: followed, step by step and in order, through every rename of it and of its table
 * (`nameStepsOf`), or undefined where a later statement ends the question. A drop ends them all.
 * A MySQL restatement ends the questions it settles again and asks for itself, the column's
 * settings and its key, and for its rows is a rename. A statement that makes the column plain
 * ends the question of its key. The one routine for every question the proof asks of a column.
 */
export function whereItEnds(
  start: FilledColumn,
  later: readonly string[],
  dialect: SupportedDialect,
  asking: ColumnQuestion
): FilledColumn | undefined {
  let at: FilledColumn | undefined = {
    table: start.table.toLowerCase(),
    column: start.column.toLowerCase(),
  };
  for (const step of later.flatMap(each => nameStepsOf(each, dialect))) {
    at = afterStep(at, step, asking);
    if (at === undefined) return undefined;
  }
  return at;
}
