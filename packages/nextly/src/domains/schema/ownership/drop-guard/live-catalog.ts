/**
 * Reads of the live database the guard judges against: columns, elements and the shape of
 * a table as it stands.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { TableSpec } from "../../pipeline/diff/types";

import { columnSetKey, fingerprintOf, rebuiltTables } from "./rebuild";
import type { LiveColumns, LiveTableShape, TableElements } from "./rebuild";

/**
 * The live columns of every table the statement lists rebuild, read from the
 * database the statements are about to run on — what `assertNoForeignDrops`
 * and `rebuildBlockStatements` compare a rebuild's twin against.
 */
export function readLiveColumns(
  db: unknown,
  dialect: SupportedDialect,
  statementLists: ReadonlyArray<readonly string[]>
): Promise<LiveColumns> {
  return liveColumnsOf(
    db,
    dialect,
    statementLists.flatMap(list => rebuiltTables(list, dialect))
  );
}

/**
 * Each table's live indexes, foreign keys and checks, and its shape
 * (`LiveTableShape`), by lower-cased name. Without a shape, a rebuild of the
 * table that does not hold it is refused (`shapeKept`).
 */
export type LiveElements = ReadonlyMap<
  string,
  TableElements & { shape?: LiveTableShape }
>;

/**
 * The live indexes, foreign keys and checks of every table the statement
 * lists rebuild, read from the database they are about to run on — what
 * `assertNoForeignDrops` judges a rebuild that keeps its table against: the
 * block drops the old table with all of them, and puts back only its own.
 * Read through the introspection the schema diff uses, so on SQLite an
 * index SQLite made for an inline `UNIQUE` and a check declared without a
 * name are not among them, and a foreign key declared without a name is
 * named by the rule the diff names it by.
 */
export async function readLiveElements(
  db: unknown,
  dialect: SupportedDialect,
  statementLists: ReadonlyArray<readonly string[]>
): Promise<LiveElements> {
  const tables = [
    ...new Set(statementLists.flatMap(list => rebuiltTables(list, dialect))),
  ];
  if (tables.length === 0) return new Map();
  const { introspectLiveSnapshot, introspectSqliteRebuildLosses } =
    await import("../../pipeline/diff/introspect-live");
  const snapshot = await introspectLiveSnapshot(db, dialect, tables);
  const losses = await introspectSqliteRebuildLosses(db, tables);
  const names = (elements: ReadonlyArray<{ name: string }> | undefined) =>
    new Set((elements ?? []).map(element => element.name.toLowerCase()));
  return new Map(
    snapshot.tables.map(table => {
      const name = table.name.toLowerCase();
      return [
        name,
        {
          index: names(table.indexes),
          fk: names(table.foreignKeys),
          check: names(table.checks),
          shape: liveShape(table, losses.get(name)),
        },
      ];
    })
  );
}

/**
 * A live table's shape, from its introspected columns and what the snapshot
 * leaves out (`introspectSqliteRebuildLosses`); undefined when that was not
 * read, so a rebuild of the table is judged as losing it.
 */
function liveShape(
  table: TableSpec,
  losses: { unique: string[][]; triggers: number } | undefined
): LiveTableShape | undefined {
  if (losses === undefined) return undefined;
  return {
    columns: new Map(
      table.columns.map(column => [
        column.name.toLowerCase(),
        {
          type: fingerprintOf(column.type),
          notNull: !column.nullable,
          default:
            column.default === undefined
              ? undefined
              : fingerprintOf(column.default),
        },
      ])
    ),
    primaryKey: table.columns
      .filter(column => column.primaryKey === true)
      .map(column => column.name.toLowerCase())
      .sort(),
    unique: new Set(losses.unique.map(columnSetKey)),
    triggers: losses.triggers,
  };
}

/**
 * The tables standing before a statement list runs, as the guard reads them
 * (`readLiveTables`): which of the names the list creates or renames through
 * `ALTER INDEX` are tables already, and on PostgreSQL, `descendants`.
 */
export type LiveTables = ReadonlySet<string> & {
  /**
   * Each table a statement of the list acts on that has descendants, by
   * lower-cased name: every table inheriting from it and every partition of
   * it, at any depth, lower-cased. Absent where it was not read.
   */
  readonly descendants?: ReadonlyMap<string, readonly string[]>;
  /**
   * Relation names an earlier statement list of the same run dropped,
   * renamed or moved away and did not fill again (`liveTablesAfter`). The
   * live lookups were made before that list ran, so a later list looking one
   * of these up is refused, as a later statement of the same list is.
   */
  readonly vacated?: ReadonlySet<string>;
  /**
   * Tables an earlier list of the same run attached a partition to, whose
   * descendants the reading no longer shows whole (`liveTablesAfter`).
   */
  readonly treesChanged?: ReadonlySet<string>;
  /**
   * Tables an earlier list of the same run dropped, with every index on
   * them (`liveTablesAfter`).
   */
  readonly dropped?: ReadonlySet<string>;
};

/** What an earlier list of the same run leaves for a later one to judge by. */
export type CarriedState = Pick<
  LiveTables,
  "vacated" | "treesChanged" | "dropped"
>;

/** The live columns of `tables`, lower-cased; a missing table is absent. */
export async function liveColumnsOf(
  db: unknown,
  dialect: SupportedDialect,
  tables: readonly string[]
): Promise<LiveColumns> {
  const unique = [...new Set(tables)];
  if (unique.length === 0) return new Map();
  const { queryLiveColumnTypes } = await import(
    "../../pipeline/live-column-types"
  );
  const live = await queryLiveColumnTypes(db, dialect, unique);
  return new Map(
    [...live].map(([table, columns]) => [
      table.toLowerCase(),
      new Set([...columns.keys()].map(column => column.toLowerCase())),
    ])
  );
}
