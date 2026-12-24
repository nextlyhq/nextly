/**
 * The drop of an index a plugin no longer in the configuration added on a column the file removes,
 * where the history does not record the index.
 *
 * Such an index goes with its column (`removed-elements.ts`): it holds no values of its own, and its
 * plugin is not there to remove it first. A file is written from snapshots, so where the history
 * records the index the generated statements drop it already. Where it does not (an index a
 * development push made, or one on a table a Schema Builder save adopted), nothing would, and
 * SQLite refuses to drop a column an index stands on. So the file drops it first, by name and only
 * where an index of that name stands when it runs (`guardedIndexDropStatements`): the database the
 * file is written against holds it, another may not. The way down makes it again once its column is
 * back.
 *
 * `nextly migrate`'s drift check leaves out an index such a drop names (`recorded-drift.ts`), so the
 * file also runs on a second database that holds the index.
 *
 * @module domains/schema/migrate-create/going-index-drops
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { GoingWithColumn } from "../ownership/removed-elements";
import type {
  IndexSpec,
  NextlySchemaSnapshot,
  TableSpec,
} from "../pipeline/diff/types";
import { generateStatements } from "../pipeline/sql-templates/index";

import { guardedIndexDropStatements } from "./leftover-unique-indexes";

/** The index as a statement makes or drops it. */
function specOf(going: GoingWithColumn): IndexSpec {
  return {
    name: going.name,
    columns: [...going.columns],
    unique: going.unique,
  };
}

/**
 * Whether `snapshot` records the index on its table. Names are compared without case, where a wider
 * match is the safe side: a file whose history records an index of that name drops it already, and
 * a guarded drop of one that is gone does nothing.
 */
function recorded(
  snapshot: NextlySchemaSnapshot,
  going: GoingWithColumn
): boolean {
  const table = snapshot.tables.find(
    each => each.name.toLowerCase() === going.table.toLowerCase()
  );
  return (table?.indexes ?? []).some(
    index => index.name.toLowerCase() === going.name.toLowerCase()
  );
}

/**
 * The statements that drop, before the file's own, each index in `going` the history before the
 * file (`previous`) does not record, and those that make each again on the way down, once its
 * column is back. `tablesBefore` is the schema the way down leads to.
 */
export function goingIndexStatements(args: {
  going: readonly GoingWithColumn[];
  previous: NextlySchemaSnapshot;
  dialect: SupportedDialect;
  tablesBefore: readonly TableSpec[];
}): { up: string[]; down: string[] } {
  const unrecorded = args.going.filter(
    going => !recorded(args.previous, going)
  );
  return {
    up: unrecorded.flatMap(going =>
      guardedIndexDropStatements(args.dialect, going.table, specOf(going))
    ),
    down: generateStatements(
      unrecorded.map(going => ({
        type: "add_index" as const,
        tableName: going.table,
        index: specOf(going),
      })),
      args.dialect,
      args.tablesBefore
    ),
  };
}
