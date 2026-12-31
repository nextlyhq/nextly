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
 * What cannot be told is in neither list.
 *
 * @module domains/schema/migrate/deletions-done
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { introspectTableNames } from "../pipeline/diff/introspect-live";

import {
  deletionLines,
  type Deletion,
  type EntityRef,
} from "./data-loss-consent";
import {
  countEntityRows,
  entityRowsOf,
  FIELD_GROUP_TABLES,
  holdsFieldGroupValues,
} from "./entity-shared-rows";

/** What reading the outcome needs. */
export interface DeletionsDoneReader {
  db: unknown;
  dialect: SupportedDialect;
  adapter: unknown;
  /** Whether the unit a deletion was listed under ran to its end. */
  ran: (label: string) => Promise<boolean>;
}

/** The deletions that happened, and those whose data is still there, with what is left counted. */
export interface DeletionsDone {
  deleted: Deletion[];
  kept: Deletion[];
}

/** An entity's rows in a shared table. */
type EntityRows = Extract<Deletion, { kind: "rows" }> & {
  of: EntityRef;
  owner: string;
};

function isEntityRows(deletion: Deletion): deletion is EntityRows {
  return (
    deletion.kind === "rows" &&
    deletion.of !== undefined &&
    deletion.owner !== undefined
  );
}

/** The entity's rows still in shared tables: one entry per table, uncounted where a count failed. */
async function rowsLeft(
  { of, owner }: EntityRows,
  reader: DeletionsDoneReader
): Promise<Deletion[]> {
  return countEntityRows(
    entityRowsOf({ ...of, table: owner, tables: [owner] }),
    reader
  );
}

/**
 * Whether `left` holds rows of the kind `listed` names. The field groups' tables as a whole stand
 * for each of them, on either side: values nested below others are listed so, uncounted.
 */
function stillHeld(listed: EntityRows, left: readonly Deletion[]): boolean {
  return left.some(
    each =>
      each.kind === "rows" &&
      (each.table === listed.table ||
        (holdsFieldGroupValues(each.table) &&
          holdsFieldGroupValues(listed.table) &&
          [each.table, listed.table].includes(FIELD_GROUP_TABLES)))
  );
}

/** What became of `judged`, each deletion with the unit it was listed under. */
export async function deletionsDone(
  judged: ReadonlyMap<Deletion, string>,
  reader: DeletionsDoneReader
): Promise<DeletionsDone> {
  const done: DeletionsDone = { deleted: [], kept: [] };
  const left = new Map<string, Deletion[]>();
  for (const [deletion, label] of judged) {
    if (isEntityRows(deletion)) {
      const key = `${deletion.of.kind}:${deletion.of.slug}`;
      let rows = left.get(key);
      if (rows === undefined) {
        rows = await rowsLeft(deletion, reader);
        left.set(key, rows);
        // Said as they stand now, once for the entity.
        done.kept.push(...rows);
      }
      if (!stillHeld(deletion, rows)) done.deleted.push(deletion);
      continue;
    }
    if (await reader.ran(label)) {
      done.deleted.push(deletion);
      continue;
    }
    // A file that stopped part-way may still have dropped a table: MySQL commits each statement.
    if (deletion.kind !== "table") continue;
    const standing = await introspectTableNames(reader.db, reader.dialect, [
      deletion.table,
    ]);
    (standing.length === 0 ? done.deleted : done.kept).push(deletion);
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
  ];
}
