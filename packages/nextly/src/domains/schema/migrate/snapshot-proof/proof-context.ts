/**
 * What a proof is about: the proof of one statement (`StatementProof`), the
 * live facts the proof reads, the objects the target snapshot records, and the
 * file a statement is read in (`FileContext`).
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { NextlySchemaSnapshot } from "../../pipeline/diff/types";
import type {
  JudgedStatement,
  LiveSchemaWithColumnFacts,
} from "../statement-judgement";

/** One statement of a pending file, as the refusal names it. */
export interface StatementProof {
  /** The statement's leading text, with no string literal's content (`labelOf`). */
  label: string;
  /**
   * `shown`: the snapshot shows what it does, and the database has it. `unshown`: the snapshot
   * cannot show what it does. `not-done`: the snapshot shows its kind, but the live database does
   * not stand as it leaves it (`judgeStatements`): an index left invalid, a constraint not
   * validated, an object absent, a key the file has the database assign that it does not.
   * `unfilled`: rows it fills with its default are still NULL. `keeps`: a MySQL column it restates
   * holds a setting a run of it would put back (`LiveColumnFacts.untrackedSettings`).
   */
  status: "shown" | "unshown" | "not-done" | "unfilled" | "keeps";
}

/** A column a statement fills, in every row the table already holds, with its default. */
export interface FilledColumn {
  table: string;
  column: string;
}

/** What the live database says of a pending file's statements, where it stands at the file's end. */
export interface LiveFacts {
  /** The live schema the statements are judged against (`readLiveSchema`). */
  schema: LiveSchemaWithColumnFacts;
  /** How many rows hold NULL in `column` of `table` (`countNulls`). */
  nullsIn: (table: string, column: string) => Promise<number>;
}

/** Verdicts of the live database that say a statement's effect is not there (`judgeStatements`). */
export function liveDisagrees(judged: JudgedStatement | undefined): boolean {
  if (judged === undefined) return false;
  if (judged.verdict === "not_done") return true;
  return judged.reason === "mixed" || judged.reason === "no_table";
}

/** The names a file's two snapshot sides record, lower-cased. */
export interface SnapshotObjects {
  tables: ReadonlySet<string>;
  indexes: ReadonlySet<string>;
  /** The collations the file's end records (`recordedCollations`). */
  endCollations?: ReadonlyMap<string, string>;
}

export function objectsOf(
  sides: readonly NextlySchemaSnapshot[]
): SnapshotObjects {
  const tables = new Set<string>();
  const indexes = new Set<string>();
  for (const table of sides.flatMap(side => side.tables)) {
    tables.add(table.name.toLowerCase());
    for (const index of table.indexes ?? []) {
      indexes.add(index.name.toLowerCase());
    }
  }
  return { tables, indexes };
}

/** What one statement's reading needs to know of the file around it. */
export interface FileContext {
  dialect: SupportedDialect;
  objects: SnapshotObjects;
  /** Tables an earlier statement of the file created. */
  created: ReadonlySet<string>;
  /** Tables a later statement drops, or renames into a table the snapshot holds. */
  goneLater: ReadonlySet<string>;
  /** Tables a later statement drops: gone by the end, with any rows written into them. */
  droppedLater: ReadonlySet<string>;
  /** The table an `ALTER TABLE` clause being read changes. */
  table?: string;
}

/** A table the statement may change: the snapshot holds it, or the file itself created it. */
export function known(table: string | undefined, file: FileContext): boolean {
  return (
    table !== undefined &&
    (file.objects.tables.has(table) || file.created.has(table))
  );
}
