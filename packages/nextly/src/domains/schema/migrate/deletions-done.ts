/**
 * What of a run's judged deletions the database shows happened, read once the
 * run has ended, whichever way it ended.
 *
 * The listing a run prints before it starts says what its migrations will
 * delete. Whether each went is another question: a file can fail, and an
 * entity's rows in the tables every entity shares go in a step after its file,
 * which can fail on its own. So nothing here is taken from the listing: a
 * table is looked for, a file's other deletions are believed only once the
 * ledger records it applied, and an entity's shared rows are counted again.
 * What cannot be told is listed as that, never as gone or as still there, and
 * the whole of it takes no longer than `OUTCOME_BUDGET_MS`.
 *
 * @module domains/schema/migrate/deletions-done
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { introspectTableNames } from "../pipeline/diff/introspect-live";

import { deletionLines, type Deletion } from "./data-loss-consent";
import {
  countEntityRows,
  countFailed,
  entityRowsOf,
  FIELD_GROUP_TABLES,
  holdsFieldGroupValues,
  isEntityRows,
  within,
  type EntityRows,
} from "./entity-shared-rows";

/** How long reading the outcome may take in all: a start answers nobody until it has been said. */
const OUTCOME_BUDGET_MS = 5_000;

/** What reading the outcome needs. */
export interface DeletionsDoneReader {
  db: unknown;
  dialect: SupportedDialect;
  adapter: unknown;
  /** Whether the unit a deletion was listed under ran to its end. */
  ran: (label: string) => Promise<boolean>;
}

/** What became of the deletions a run judged. */
export interface DeletionsDone {
  /** Those that happened. */
  deleted: Deletion[];
  /** Those whose data is still there, with what is left counted. */
  kept: Deletion[];
  /** Those the database gave no answer about, in time or at all. */
  unchecked: Deletion[];
}

/** `read`'s answer, or undefined where it fails or has none by `deadline`; not asked after it. */
async function answerOf<T>(
  read: () => Promise<T>,
  deadline: number
): Promise<T | undefined> {
  return Date.now() < deadline ? within(read(), deadline) : undefined;
}

/** The entity's rows still in shared tables: one entry per table, uncounted where a count failed. */
async function rowsLeft(
  { of, owner }: EntityRows,
  reader: DeletionsDoneReader,
  deadline: number
): Promise<Deletion[]> {
  const rows = entityRowsOf({ ...of, table: owner, tables: [owner] });
  return Date.now() < deadline ? countEntityRows(rows, reader, deadline) : rows;
}

/**
 * Whether `left` is of the kind of rows `listed` names. The field groups' tables as a whole stand
 * for each of them, on either side: values nested below others are listed so, uncounted.
 */
function sameRows(listed: EntityRows, left: Deletion): boolean {
  return (
    left.kind === "rows" &&
    (left.table === listed.table ||
      (holdsFieldGroupValues(left.table) &&
        holdsFieldGroupValues(listed.table) &&
        [left.table, listed.table].includes(FIELD_GROUP_TABLES)))
  );
}

/** Whether the table `deletion` drops is gone, its unit not known to have run; undefined where that cannot be told. */
async function tableGone(
  deletion: Extract<Deletion, { kind: "table" }>,
  reader: DeletionsDoneReader,
  deadline: number
): Promise<boolean | undefined> {
  const standing = await answerOf(
    () => introspectTableNames(reader.db, reader.dialect, [deletion.table]),
    deadline
  );
  return standing === undefined ? undefined : standing.length === 0;
}

/** What became of `judged`, each deletion with the unit it was listed under. */
export async function deletionsDone(
  judged: ReadonlyMap<Deletion, string>,
  reader: DeletionsDoneReader
): Promise<DeletionsDone> {
  const deadline = Date.now() + OUTCOME_BUDGET_MS;
  const done: DeletionsDone = { deleted: [], kept: [], unchecked: [] };
  const left = new Map<string, Deletion[]>();
  for (const [deletion, label] of judged) {
    if (isEntityRows(deletion)) {
      const key = `${deletion.of.kind}:${deletion.of.slug}`;
      let rows = left.get(key);
      if (rows === undefined) {
        rows = await rowsLeft(deletion, reader, deadline);
        left.set(key, rows);
        // Said as they stand now, once for the entity.
        done.kept.push(...rows.filter(each => !countFailed(each)));
      }
      const same = rows.filter(each => sameRows(deletion, each));
      if (same.length === 0) {
        done.deleted.push(deletion);
      } else if (same.every(countFailed)) {
        // Without the count it was listed with, which says nothing of what is there now.
        const { count: _before, ...uncounted } = deletion;
        done.unchecked.push(uncounted);
      }
      continue;
    }
    const ran = await answerOf(() => reader.ran(label), deadline);
    if (ran === true) {
      done.deleted.push(deletion);
      continue;
    }
    // A file that stopped part-way may still have dropped a table: MySQL commits each statement.
    const gone =
      deletion.kind === "table"
        ? await tableGone(deletion, reader, deadline)
        : undefined;
    if (gone === undefined) done.unchecked.push(deletion);
    else (gone ? done.deleted : done.kept).push(deletion);
  }
  return done;
}

/** `done` as the run's log says it: nothing where nothing was judged. */
export function deletionsDoneLines(
  done: DeletionsDone,
  sourceOf: (deletion: Deletion) => string | undefined
): string[] {
  const said = (heading: string, list: readonly Deletion[]): string[] =>
    list.length === 0
      ? []
      : [
          `${heading} (${String(list.length)} ${list.length === 1 ? "item" : "items"}):`,
          ...deletionLines(list, sourceOf),
        ];
  return [
    ...said("Deleted, with consent", done.deleted),
    ...said("Not deleted, still in the database", done.kept),
    ...said(
      "Could not be checked, so they may still be in the database",
      done.unchecked
    ),
  ];
}
