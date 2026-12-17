/**
 * A previous snapshot read with the collations it never recorded.
 *
 * Snapshots written before collations were recorded say nothing about any
 * column's collation, and the diff plans a collation change only where both
 * sides state one. So a column the desired side now gives a collation (a
 * MySQL `slug`, compared exactly) would never be moved in an installation
 * whose snapshot predates that. Read here as holding the table's default
 * (`""`), which is what such a column was created with, the first file
 * written after the upgrade plans the change, and its DOWN puts the table's
 * default back.
 *
 * @module domains/schema/migrate-create/snapshot-collations
 */
import type {
  ColumnSpec,
  NextlySchemaSnapshot,
  TableSpec,
} from "../pipeline/diff/types";

/** `column` as `desired` reads it: the table's default where it recorded no collation. */
function withDefaultCollation(
  column: ColumnSpec,
  desired: ColumnSpec | undefined
): ColumnSpec {
  return desired?.collation !== undefined && column.collation === undefined
    ? { ...column, collation: "" }
    : column;
}

/**
 * `previous`, each column the desired side gives a collation and `previous`
 * recorded none for read as holding the table's default. Columns and tables
 * the desired side does not state a collation for are returned as they are.
 */
export function withUnrecordedCollations(
  previous: NextlySchemaSnapshot,
  desired: NextlySchemaSnapshot
): NextlySchemaSnapshot {
  const desiredTables = new Map(desired.tables.map(t => [t.name, t]));
  return {
    ...previous,
    tables: previous.tables.map((table): TableSpec => {
      const wanted = desiredTables.get(table.name);
      if (wanted === undefined) return table;
      const wantedColumns = new Map(wanted.columns.map(c => [c.name, c]));
      return {
        ...table,
        columns: table.columns.map(column =>
          withDefaultCollation(column, wantedColumns.get(column.name))
        ),
      };
    }),
  };
}

/**
 * `written`, as a record-only run (`--record-snapshot`) writes it: each
 * collation `previous` never recorded left out again, since a record changes
 * nothing in the database. The next ordinary file then reads those columns
 * as holding the table's default (`withUnrecordedCollations`) and moves them.
 */
export function withoutUnrecordedCollations(
  written: NextlySchemaSnapshot,
  previous: NextlySchemaSnapshot
): NextlySchemaSnapshot {
  const before = new Map(previous.tables.map(t => [t.name, t]));
  return {
    ...written,
    tables: written.tables.map((table): TableSpec => {
      const was = before.get(table.name);
      if (was === undefined) return table;
      const wasColumns = new Map(was.columns.map(c => [c.name, c]));
      return {
        ...table,
        columns: table.columns.map(column => {
          const old = wasColumns.get(column.name);
          if (old === undefined || old.collation !== undefined) return column;
          const { collation: _unrecorded, ...rest } = column;
          return rest;
        }),
      };
    }),
  };
}
