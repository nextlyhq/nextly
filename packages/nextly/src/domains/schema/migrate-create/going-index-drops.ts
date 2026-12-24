/**
 * The drop of an index a plugin no longer in the configuration added on a column the file removes,
 * where the history does not record the index.
 *
 * Such an index goes with its column (`removed-elements.ts`): it holds no values of its own, and its
 * plugin is not there to remove it first. PostgreSQL and MySQL drop an index with the column it
 * stands on, so there the file says nothing of it. SQLite refuses to drop a column an index stands
 * on. A file is written from snapshots, so where the history records the index the generated
 * statements drop it already. Where it does not (an index a development push made, or one on a
 * table a Schema Builder save adopted), nothing would, so on SQLite the file drops it first, by name
 * and only where an index of that name stands when it runs (`guardedIndexDropStatements`): the
 * database the file is written against holds it, another may not.
 *
 * SQLite names an index once for the whole database, so that drop reaches an index of the name
 * wherever it stands. The snapshot records each such drop with the table and the one column the
 * index stood on where `migrate:create` found it (`SnapshotFile.goingIndexDrops`), and `nextly
 * migrate` refuses the file before its first statement where an index of that name stands anywhere
 * else (`going-indexes.ts`), so the drop never takes an index the file was not written for.
 *
 * The way down brings the column back without the index, as the history before the file has it: the
 * plugin that made it is gone, and nothing records it.
 *
 * `nextly migrate` on SQLite trusts a file to drop such an index first only where the file is this
 * text, unedited, with the drop exactly as written here or the index recorded in the history it was
 * written from (`going-indexes.ts`): the same test, `recordedIn`, decides both. Its drift check
 * leaves out an index such a drop names (`recorded-drift.ts`), so the file also runs on a second
 * database that holds the index.
 *
 * @module domains/schema/migrate-create/going-index-drops
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { recordedIn, type GoingWithColumn } from "../ownership/going-indexes";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";

import { guardedIndexDropStatements } from "./leftover-unique-indexes";
import type { GoingIndexDrop } from "./snapshot-io";

/**
 * The statements that drop, before the file's own, each index in `going` the history before the
 * file (`previous`) does not record, on SQLite, with each drop as the snapshot records it. Nothing
 * on PostgreSQL and MySQL, which drop the index with its column.
 */
export function goingIndexStatements(args: {
  going: readonly GoingWithColumn[];
  previous: NextlySchemaSnapshot;
  dialect: SupportedDialect;
}): { up: string[]; drops: GoingIndexDrop[] } {
  if (args.dialect !== "sqlite") return { up: [], drops: [] };
  const unrecorded = args.going.filter(
    going => !recordedIn(args.previous, going)
  );
  return {
    up: unrecorded.flatMap(going =>
      guardedIndexDropStatements(args.dialect, going.table, {
        name: going.name,
        columns: [...going.columns],
        unique: going.unique,
      })
    ),
    // A going index stands on its column alone (`standsOnRemovedColumnAlone`). One that did not
    // would be recorded with no column, on which no index stands, so the run refuses its file.
    drops: unrecorded.map(going => ({
      table: going.table,
      index: going.name,
      column: going.columns.length === 1 ? (going.columns[0] ?? "") : "",
    })),
  };
}
