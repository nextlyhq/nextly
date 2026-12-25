/**
 * The indexes of a plugin no longer in the configuration that go with an app column a change
 * removes (`removed-elements.ts` decides which): how the data-loss consent names them, and when a
 * migration file on SQLite may be trusted to drop them first.
 *
 * PostgreSQL and MySQL drop an index with the column it stands on, so there nothing more is asked.
 * SQLite refuses to drop a column an index stands on, so the index has to be gone before the
 * column's drop runs. Whether a file sees to that is never read from its SQL: a reader of statement
 * order has no end of spellings to learn (a comment, a quoted name, a drop placed late, a drop then
 * a create, a rename first). It is judged instead from what `nextly migrate:create` records beside
 * the file, as `retired-entities.ts` judges what a file retires. A file is trusted only where it is
 * the generator's own text, unedited (`isGeneratedText`: its hash matches the one its snapshot
 * recorded), and either:
 *
 * - the snapshot before it records the index on its table, so the generated statements drop it or
 *   rebuild the table without it (`recordedIn`); or
 * - it holds, each as a whole statement, exactly the statements the generator writes to drop such
 *   an index where the history does not record it (`holdsGeneratedDrop`, `going-index-drops.ts`).
 *   Exact text, compared whole: nothing is parsed.
 *
 * An earlier pending file of the same run counts for a later one where it is the generator's text,
 * unedited, and its snapshot records that it drops the index first (`FileHistory.droppedEarlier`):
 * judged from its hash and that record, never its SQL, it drops the index before any later file
 * runs, or the run stops there. So a column a companion file the generator writes beside its main
 * file drops (turning translation on) runs in the same run as the main file that drops the index.
 *
 * Anything else that removes such a column on SQLite is refused before the run's first file: a file
 * written or edited by hand, even a correct one, a dialect's own variant (which has no hash), and a
 * generated file written where no database holding the index could be read. Any other earlier file
 * of the same run that drops the index does not count: it has not run, and is not judged by its
 * SQL. Once the history records it applied, the database no longer holds the index, and nothing is
 * asked.
 *
 * SQLite names an index once for the whole database, so a file's drop of an index by name reaches
 * an index of that name wherever it stands. The snapshot records, for each index the file drops
 * first, the table and the one column it stood on where `migrate:create` found it
 * (`SnapshotFile.goingIndexDrops`), and the run refuses the file before its first statement where
 * an index of that name stands anywhere else on the database it runs on
 * (`refuseMisplacedGoingIndexDrops`): another database's index of the name is not the one the file
 * was written for, and may stand on a column the file keeps.
 *
 * @module domains/schema/ownership/going-indexes
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { Deletion } from "../migrate/data-loss-consent";
import { matchesMigrationHash } from "../migrate/retired-entities";
import { splitSqlStatements } from "../migrate/split-sql";
import { guardedIndexDropStatements } from "../migrate-create/leftover-unique-indexes";
import type { GoingIndexDrop } from "../migrate-create/snapshot-io";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";

/**
 * An index of a plugin no longer in the configuration that a change takes with the columns it
 * removes: the index stands on that column alone, and it is another owner's. Named where the change
 * asks for the data-loss consent (`withIndexesGoingWith`).
 */
export interface GoingWithColumn {
  /** The table the index is on, as the owner record or the compiled schema names it. */
  table: string;
  /** The index. */
  name: string;
  /** The plugin that added it. */
  plugin: string;
  /** The removed column it stands on, alone. */
  columns: readonly string[];
  /** Whether it holds its column unique, as the database has it: a way back makes it so again. */
  unique: boolean;
}

/** An identifier folded as the ownership checks fold one: ASCII letters only. */
function fold(name: string): string {
  return name.replace(/[A-Z]/g, letter => letter.toLowerCase());
}

/**
 * `deletions` with each removed column that takes an index of a plugin no longer in the
 * configuration saying so (`reason`), so the data-loss consent names the index, its plugin and
 * that it goes. Each index is named once, at the first deletion of its column.
 */
export function withIndexesGoingWith(
  deletions: readonly Deletion[],
  going: readonly GoingWithColumn[]
): Deletion[] {
  if (going.length === 0) return [...deletions];
  const named = new Set<GoingWithColumn>();
  return deletions.map(deletion => {
    if (deletion.kind !== "column" || deletion.core === true) return deletion;
    const here = going.filter(
      index =>
        !named.has(index) &&
        fold(index.table) === fold(deletion.table) &&
        index.columns.some(column => fold(column) === fold(deletion.column))
    );
    if (here.length === 0) return deletion;
    for (const index of here) named.add(index);
    const said = describeGoingWith(here);
    return {
      ...deletion,
      reason:
        deletion.reason === undefined ? said : `${deletion.reason}; ${said}`,
    };
  });
}

/**
 * The indexes of plugins no longer in the configuration that a change takes with the columns it
 * removes, as one clause: "also removes the index "x" that the plugin "p" added to t, whose plugin
 * is no longer in the configuration".
 */
export function describeGoingWith(going: readonly GoingWithColumn[]): string {
  return `also removes ${going
    .map(
      index =>
        `the index "${index.name}" that the plugin "${index.plugin}" added to ${index.table}`
    )
    .join(
      ", "
    )}, ${going.length === 1 ? "whose plugin is" : "whose plugins are"} no longer in the configuration`;
}

/**
 * Whether `snapshot` records an index of that name on the index's table. Names are compared without
 * case, where a wider match is the safe side for the generator: a file whose history records an
 * index of that name drops it already, and a guarded drop of one that is gone does nothing.
 */
export function recordedIn(
  snapshot: NextlySchemaSnapshot | null,
  index: Pick<GoingWithColumn, "table" | "name">
): boolean {
  const table = snapshot?.tables.find(
    each => each.name.toLowerCase() === index.table.toLowerCase()
  );
  return (table?.indexes ?? []).some(
    each => each.name.toLowerCase() === index.name.toLowerCase()
  );
}

/**
 * Whether a file's text `content` is the one its snapshot recorded `recordedHash` for: written by
 * `nextly migrate:create` (or a Schema Builder save, which writes through it) and not edited since.
 * A file with no recorded hash is not.
 */
export function isGeneratedText(
  content: string,
  recordedHash: string | undefined
): boolean {
  return (
    recordedHash !== undefined && matchesMigrationHash(content, recordedHash)
  );
}

/**
 * Whether `statements`, a file's statements as the run splits them, hold every statement the
 * generator writes to drop the index from `table` where it stands (`guardedIndexDropStatements`),
 * each whole and exactly so, for the index held unique or not: the drop's text does not say which
 * the generator was told. Nothing is parsed; the generator's text is split as the file's is.
 */
export function holdsGeneratedDrop(
  statements: readonly string[],
  dialect: SupportedDialect,
  table: string,
  index: { name: string; columns: readonly string[] }
): boolean {
  const held = new Set(statements);
  return [false, true].some(unique => {
    const drop = splitSqlStatements(
      guardedIndexDropStatements(dialect, table, {
        name: index.name,
        columns: [...index.columns],
        unique,
      })
        .map(statement => `${statement};`)
        .join("\n"),
      dialect
    );
    return drop.length > 0 && drop.every(statement => held.has(statement));
  });
}

/** What the history says of one file of a run: all SQLite's check of its going indexes trusts. */
export interface FileHistory {
  /** The file is the generator's text, unedited (`isGeneratedText`). */
  generated: boolean;
  /** The schema the newest snapshot ordered before the file records, or null where none does. */
  before: NextlySchemaSnapshot | null;
  /**
   * The indexes the file's own snapshot records it drops before their column, with where each
   * stood (`SnapshotFile.goingIndexDrops`); none where it records none.
   */
  drops?: readonly GoingIndexDrop[];
  /**
   * The drops recorded by the run's pending files before this one that are the generator's text,
   * unedited: each of those indexes is gone before this file runs. None where there are none.
   */
  droppedEarlier?: readonly GoingIndexDrop[];
}

/**
 * Of `going`, the indexes a file removing their columns does not see dropped first, where that
 * matters: on SQLite only, and wherever the file is not trusted to (see the module).
 */
export function unhandledGoingIndexes(args: {
  dialect: SupportedDialect;
  going: readonly GoingWithColumn[];
  /** The file's statements, as the run splits them. */
  statements: readonly string[];
  /** What the history says of the file; none where nothing does, which trusts nothing. */
  history: FileHistory | undefined;
}): GoingWithColumn[] {
  if (args.dialect !== "sqlite") return [];
  const { history } = args;
  // An earlier generated file of the run drops these first, as its snapshot records.
  const left = args.going.filter(
    index => !droppedBy(history?.droppedEarlier ?? [], index)
  );
  if (history?.generated !== true) return left;
  return left.filter(
    index =>
      !recordedIn(history.before, index) &&
      !holdsGeneratedDrop(args.statements, "sqlite", index.table, index)
  );
}

/** Whether `drops` holds the drop of `index`: its name, on its table and its one column. */
function droppedBy(
  drops: readonly GoingIndexDrop[],
  index: GoingWithColumn
): boolean {
  return drops.some(
    drop =>
      fold(drop.table) === fold(index.table) &&
      fold(drop.index) === fold(index.name) &&
      index.columns.length === 1 &&
      fold(drop.column) === fold(index.columns[0] ?? "")
  );
}

/**
 * Refuse, before the run's first file, a file that removes a column a departed plugin's index goes
 * with where SQLite would still hold the index when the column's drop runs (`unhandledGoingIndexes`).
 * `entity` names the file: "Migration x.sql".
 */
export function refuseUnhandledGoingIndexes(args: {
  dialect: SupportedDialect;
  entity: string;
  going: readonly GoingWithColumn[];
  statements: readonly string[];
  history: FileHistory | undefined;
}): void {
  const unhandled = unhandledGoingIndexes(args);
  if (unhandled.length === 0) return;
  const why =
    args.history?.generated === true
      ? "this file does not drop it, as a file written where no database holding the index could be read does not"
      : "this file is not the text its snapshot recorded: it was written or edited by hand, or it is a dialect's own variant";
  throw goingIndexRefusal(
    unhandled,
    `${args.entity}: removing its column ${describeGoingWith(unhandled)}, and SQLite cannot drop a column while an index stands on it, so nothing was changed. ` +
      `Only a file \`nextly migrate:create\` wrote, unedited, is trusted to drop the index first, and ${why}. ` +
      "An earlier file of this run that drops the index counts only where `nextly migrate:create` wrote it, unedited, to drop that index, or once it has been applied (`nextly migrate --step 1`). " +
      "Write the file again with `nextly migrate:create` where it can read a database that holds the index, or restore it to the text `nextly migrate:create` wrote."
  );
}

/** An index of a database, found by its name: what a recorded drop of that name would reach. */
export interface StandingIndex {
  /** The table it is on. */
  table: string;
  /** Its name, as the database spells it. */
  name: string;
  /**
   * The columns it stands on, where it stands on their whole values; undefined where it reads more
   * (an expression, or only the rows a condition picks), which no recorded drop is written for.
   */
  columns: readonly string[] | undefined;
}

/**
 * Refuse, on SQLite and before the run's first file, a file whose snapshot records a drop of an
 * index (`FileHistory.drops`) where an index of that name stands on this database other than as
 * `migrate:create` found it: on another table, on another column, on that column and another, or
 * on more than whole columns. The drop reaches such an index all the same, as SQLite names an index
 * once for the whole database, and it is not the index the file was written to drop. No index of
 * the name, or one on that table and that one column alone, lets the file run. `standing` reads the
 * database's index of a name, compared without regard to case as SQLite compares it. PostgreSQL and
 * MySQL write no such drop, and nothing is read there.
 */
export async function refuseMisplacedGoingIndexDrops(args: {
  dialect: SupportedDialect;
  /** How the refusal names the file: "Migration x.sql". */
  entity: string;
  drops: readonly GoingIndexDrop[];
  standing: (index: string) => Promise<StandingIndex | undefined>;
}): Promise<void> {
  if (args.dialect !== "sqlite") return;
  for (const drop of args.drops) {
    const found = await args.standing(drop.index);
    if (found === undefined) continue;
    const columns = found.columns;
    const asFound =
      fold(found.table) === fold(drop.table) &&
      columns?.length === 1 &&
      fold(columns[0] ?? "") === fold(drop.column);
    if (asFound) continue;
    const where =
      columns === undefined
        ? `${found.table}, over more than its whole columns`
        : `${found.table} (${columns.join(", ")})`;
    throw NextlyError.conflict({
      message:
        `${args.entity}: it drops the index "${drop.index}" before removing ${drop.table}.${drop.column}, where \`nextly migrate:create\` found that index on the column alone. ` +
        `On this database an index of that name stands on ${where}, which this file was not written to drop, and SQLite drops an index of that name wherever it stands, so nothing was changed. ` +
        "Give that index another name on this database, then run `nextly migrate` again.",
      logContext: {
        reason: "field-change-removes-others-elements",
        indexes: [{ table: found.table, name: found.name }],
      },
    });
  }
}

/**
 * Refuse, on SQLite, a change whose per-language table reconcile would remove a column a departed
 * plugin's index goes with: the reconcile drops the column alone, which SQLite refuses while the
 * index stands. Refused before the entity's own table changes. Elsewhere nothing is refused.
 */
export function refuseCompanionGoingIndexes(args: {
  dialect: SupportedDialect;
  /** How the refusal names the entity: "Collection 'posts'". */
  entity: string;
  going: readonly GoingWithColumn[];
}): void {
  if (args.dialect !== "sqlite" || args.going.length === 0) return;
  throw goingIndexRefusal(
    args.going,
    `${args.entity}: removing its per-language column ${describeGoingWith(args.going)}, and SQLite cannot drop a column while an index stands on it, so nothing was changed. ` +
      "Drop that index by hand first, then make the change again."
  );
}

/**
 * The refusal of a change over going indexes it cannot take on SQLite, named as one over another
 * owner's element (`FOREIGN_ELEMENT_REMOVED`): the change would take the plugin's index in a way
 * the database cannot.
 */
function goingIndexRefusal(
  going: readonly GoingWithColumn[],
  message: string
): NextlyError {
  return NextlyError.conflict({
    message,
    logContext: {
      reason: "field-change-removes-others-elements",
      indexes: going.map(({ table, name, plugin }) => ({
        table,
        name,
        plugin,
      })),
    },
  });
}

/** What `runFileHistories` reads of the snapshot `migrate:create` wrote beside a file. */
interface RecordedSnapshot {
  snapshot: NextlySchemaSnapshot;
  /** The hash of the file's text as written, where the snapshot records one. */
  migrationHash?: string;
  /** The indexes the file drops before their column (`SnapshotFile.goingIndexDrops`). */
  goingIndexDrops?: readonly GoingIndexDrop[];
}

/**
 * What the history says of each file of a run (`FileHistory`), by file: whether it is the
 * generator's text, and what the newest snapshot ordered before it records. `files` are every app
 * file in run order, applied ones included, since each is judged after the snapshots before it.
 */
export async function runFileHistories<
  F extends { name: string; content: string },
>(
  files: readonly F[],
  runs: ReadonlySet<F>,
  snapshotOf: (name: string) => Promise<RecordedSnapshot | null>
): Promise<Map<F, FileHistory>> {
  const histories = new Map<F, FileHistory>();
  let before: NextlySchemaSnapshot | null = null;
  // The drops recorded by the pending generated files so far, which run before the next file.
  const earlier: GoingIndexDrop[] = [];
  for (const file of files) {
    const target = await snapshotOf(file.name);
    if (runs.has(file)) {
      const generated = isGeneratedText(file.content, target?.migrationHash);
      histories.set(file, {
        generated,
        before,
        // The file's own snapshot says which indexes it drops first, whatever its text now is: an
        // edited file still holds the drop, and the check of where it reaches only refuses.
        drops: target?.goingIndexDrops,
        droppedEarlier: earlier.length > 0 ? [...earlier] : undefined,
      });
      if (generated) earlier.push(...(target?.goingIndexDrops ?? []));
    }
    before = target?.snapshot ?? before;
  }
  return histories;
}
