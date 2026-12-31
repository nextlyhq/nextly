/**
 * The foreign keys a diff adds, keyed by their columns, for finding a
 * reference the file leaves dangling.
 */

import { diffSnapshots } from "../../pipeline/diff/diff";
import type {
  ForeignKeySpec,
  NextlySchemaSnapshot,
} from "../../pipeline/diff/types";

/**
 * The foreign keys the file adds, by the diff's own reading of its two snapshots
 * (`diffSnapshots`): a key the earlier side does not have, and one it has under the same name in
 * another shape (other columns, another target, another action), which the diff drops and adds.
 * Every key of a table the file creates is one it adds.
 */
export function addedForeignKeys(sides: {
  before: NextlySchemaSnapshot;
  target: NextlySchemaSnapshot;
}): Array<{ table: string; key: ForeignKeySpec }> {
  const before = new Map(sides.before.tables.map(table => [table.name, table]));
  return sides.target.tables.flatMap(table => {
    const earlier = before.get(table.name);
    if (earlier === undefined) {
      return (table.foreignKeys ?? []).map(key => ({ table: table.name, key }));
    }
    // The two sides of this one table, its keys alone: no other change is asked about.
    const keysOnly = (keys: ForeignKeySpec[] | undefined) => ({
      tables: [{ name: table.name, columns: [], foreignKeys: keys ?? [] }],
    });
    return diffSnapshots(
      keysOnly(earlier.foreignKeys),
      keysOnly(table.foreignKeys)
    ).flatMap(op =>
      op.type === "add_foreign_key"
        ? [{ table: table.name, key: op.foreignKey }]
        : []
    );
  });
}

/** A key's referencing columns as one comparable word, lower-cased, in the order declared. */
export const columnsKey = (columns: readonly string[]): string =>
  columns.map(column => column.toLowerCase()).join("\u0000");
