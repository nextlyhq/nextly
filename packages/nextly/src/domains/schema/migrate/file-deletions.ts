/**
 * Which data a migration file (or a down section) deletes, read from its
 * statements for the running dialect — never from any mark in its header.
 *
 * A statement deletes data when it, as written:
 *
 * - drops a table (`DROP TABLE`, MariaDB's `CREATE OR REPLACE TABLE`): a
 *   `table` deletion. A table the same list created earlier is scratch, and
 *   dropping it again deletes nothing that was there before the file.
 * - drops a column, or changes its type (`ALTER ... TYPE`, MySQL's `MODIFY`
 *   and `CHANGE`): a `column` deletion. A changed type may not hold every
 *   value, so it needs consent naming the column like a drop does. A string
 *   column widened (`varchar(n)` to `text` or a `varchar` at least as long,
 *   `keepsEveryStringValue`), with nothing else that converts it stated, keeps
 *   every value and deletes nothing. A MySQL restatement that moves a column
 *   to one of its character set's binary collations (`COLLATE utf8mb4_0900_bin`
 *   or `utf8mb4_bin` on a utf8mb4 column, `collationKeepsValues`) keeps every
 *   value, so the collation is judged apart and the rest of the restatement
 *   by the same rules. The MySQL run `migrate:create` writes to
 *   change a column's nullability (`mysqlLiveRunAt`) restates its live type:
 *   it is judged as that restatement, a `column` deletion only when it makes a
 *   nullable column NOT NULL, and its rename run as the plain rename.
 * - removes rows (`DELETE`, `TRUNCATE`, `REPLACE`, SQLite's `OR REPLACE`): a
 *   `rows` deletion, and one for each table a foreign key's `ON DELETE
 *   CASCADE` (or PostgreSQL's `TRUNCATE ... CASCADE`) reaches from it, read
 *   from the live database (`DeletionFacts`), or added by the list itself.
 *   When those cannot be read, an `unnamed` deletion stands for them, which
 *   only consent without targets covers: a list cannot name tables nobody
 *   could read. A key the list adds to a table written with its schema (or
 *   database) deletes nothing by itself; which table that name reaches is not
 *   decided, so a later removal of rows counts as reaching it.
 * - rebuilds a SQLite table (`__new_t` created, rows copied, `t` dropped,
 *   `__new_t` renamed to `t`): judged by what it does to `t` — each live
 *   column it leaves out or converts, and its rows when the copy does not
 *   take them all — never as a drop of `t`.
 * - is a statement this reading cannot place that may still delete: a
 *   procedural block, a `DROP ... CASCADE` of something other than a table,
 *   a schema-qualified name, or any unread statement whose code says DROP,
 *   DELETE, TRUNCATE or REPLACE: an `unnamed` deletion labelled by the
 *   statement.
 *
 * Statements are read through the shared cursor over the splitter's tokens
 * (`cursorOf`), so a word inside a string literal or a comment is never code.
 * Renames are followed, so a table or column dropped under a name the file
 * gave it is named by the name it has in the database. No deletion carries
 * `core`: a file's drop is never covered by the earlier spelling that covers
 * only Nextly's own tables.
 *
 * @module domains/schema/migrate/file-deletions
 */

// The reading lives in `./file-deletions/`, one module per area; this file
// keeps the entry functions and re-exports what it always exported, so every
// import of it keeps working.

import type { SupportedDialect } from "../../../database/schema-registry";

import type { Deletion } from "./data-loss-consent";
import {
  FactReading,
  FACT_ROUNDS,
  answered,
} from "./file-deletions/fact-reading";
import type { DeletionFacts } from "./file-deletions/facts";
import { factSource } from "./file-deletions/facts";
import { readStatement } from "./file-deletions/read-statement";
import { walk } from "./file-deletions/walk";

export type { DeletionFacts, NulledColumn } from "./file-deletions/facts";

/** Every deletion `statements` (one file or down section, split for `dialect`) make, in statement order, each once. */
export function fileDeletions(
  statements: readonly string[],
  dialect: SupportedDialect,
  facts: DeletionFacts
): Deletion[] {
  return walk(statements, dialect, factSource(facts)).map(
    found => found.deletion
  );
}

/**
 * The deletions of a run of files, each file's own, in run order: the files
 * read as one list against the database as it is before the run, so each
 * file is judged against the schema as the files before it leave it. A
 * table or column an earlier file creates holds only what the run put there,
 * and a table an earlier file renames is followed to the live one it is.
 * `facts` are read for every file's statements together
 * (`readDeletionFacts` over `runStatements(files)`).
 */
export function runDeletions(
  files: readonly (readonly string[])[],
  dialect: SupportedDialect,
  facts: DeletionFacts
): Deletion[][] {
  const partOf: number[] = files.flatMap((statements, part) =>
    statements.map(() => part)
  );
  const perFile: Deletion[][] = files.map(() => []);
  for (const { deletion, part } of walk(
    runStatements(files),
    dialect,
    factSource(facts),
    at => partOf[at] ?? 0
  )) {
    perFile[part]?.push(deletion);
  }
  return perFile;
}

/** A run's files' statements as one list, in run order. */
export function runStatements(files: readonly (readonly string[])[]): string[] {
  return files.flat();
}

/**
 * The functions a statement list defines (`CREATE [OR REPLACE] FUNCTION`),
 * lower-cased: what `migrate:check`, which reads no catalog, counts as
 * user-defined.
 */
export function functionsDefinedBy(
  statements: readonly string[],
  dialect: SupportedDialect
): string[] {
  return statements.flatMap(statement =>
    readStatement(statement, dialect).flatMap(step =>
      step.kind === "create-function" ? [step.name] : []
    )
  );
}

/**
 * The tables a statement list leaves dropped, lower-cased, read in order: each name the database
 * could hold before the list runs, and which the list leaves absent. A table dropped and then made
 * again, or renamed onto (SQLite's rebuild of a table under a new name, renamed back), is not among
 * them; one renamed away is, and so is one dropped, made again and dropped. A name is known to be
 * new only where the list first makes it unconditionally (a plain `CREATE TABLE`, or a rename onto
 * it), which would fail on a table already there; one made `IF NOT EXISTS` may be the table the
 * database held. What the localisation steps leave out ahead of a run whose files remove an
 * entity, since the run never reaches the rows those tables hold.
 */
export function tablesLeftDropped(
  statements: readonly string[],
  dialect: SupportedDialect
): string[] {
  // Each name the list touches: whether the database could hold it before, from the first step
  // naming it, and whether the list leaves it there, from the last.
  const names = new Map<string, { heldBefore: boolean; there: boolean }>();
  const step = (table: string, there: boolean, provesNew: boolean) => {
    const seen = names.get(table);
    names.set(table, {
      heldBefore: seen?.heldBefore ?? !provesNew,
      there,
    });
  };
  // The names a temporary table the list made shadows, as `FileWalk` reads them: an unqualified
  // drop of such a name drops the temporary table and gives the name back to the table it hid, a
  // temporary drop of any other name drops none of the database's tables, and a temporary table
  // renamed away takes its shadow with it.
  const shadowed = new Set<string>();
  for (const statement of statements) {
    for (const read of readStatement(statement, dialect)) {
      if (read.kind === "drop") {
        const table = read.table.toLowerCase();
        if (shadowed.delete(table) || read.temporary === true) continue;
        step(table, false, false);
      } else if (read.kind === "create") {
        const table = read.table.toLowerCase();
        if (read.temporary === true) shadowed.add(table);
        else step(table, true, read.conditional !== true);
      } else if (read.kind === "rename-table") {
        const from = read.from.toLowerCase();
        const to = read.to.toLowerCase();
        if (shadowed.delete(from)) {
          shadowed.add(to);
          continue;
        }
        step(from, false, false);
        step(to, true, true);
      }
    }
  }
  return [...names]
    .filter(([, { heldBefore, there }]) => heldBefore && !there)
    .map(([table]) => table);
}

/**
 * Reads, read-only, every fact `fileDeletions` will ask about these
 * statements. The questions are the walk's own: it is walked against the
 * facts read so far, what it asks beyond them is read, and it is walked
 * again, until it asks nothing new. Never throws for an unreadable fact: it
 * answers undefined, and the walk fails closed on it.
 */
export async function readDeletionFacts(
  db: unknown,
  dialect: SupportedDialect,
  statements: readonly string[],
  /** What the caller's run does that the catalog cannot say (`DeletionFacts.madeBeforeTheFiles`). */
  run: { madeBeforeTheFiles?: ReadonlySet<string> } = {}
): Promise<DeletionFacts> {
  const reading = new FactReading(db, dialect, run.madeBeforeTheFiles);
  for (let round = 0; round < FACT_ROUNDS; round += 1) {
    const asked = reading.ask(statements);
    if (answered(asked)) break;
    await reading.answer(asked);
  }
  return reading.facts();
}
