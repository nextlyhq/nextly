/**
 * What a plugin built on the app's tables, left out of the comparison `nextly migrate` makes of the
 * database with a migration file's snapshots.
 *
 * The app's history never describes an element another owner added to one of its tables, so such an
 * element, standing where the file leaves it alone, reads as drift: "present in DB" against a history
 * that never had it. The owner record says whose it is. An element is left out of the database's side
 * only where all of these hold, and is compared as any other where one does not:
 *
 * - An owner row names it: its table, its kind and its name, spelled exactly as the database spells
 *   them, and the row is a plugin's. Nothing is told by a name that only looks alike, and an app row
 *   leaves it the app's.
 * - The file's snapshots describe no element of that kind and name on that table, before it or after.
 *   The app's own element of the same name is then compared as it stands.
 * - Both snapshots describe the table by its name, or the file brings the table into the history:
 *   its snapshot after describes it and its snapshot before does not, as a Schema Builder save's
 *   adopting file does for a table made before any migration recorded it. Such a file records the
 *   table without other owners' elements, and on a database that already holds the table it is
 *   taken as applied. And the file does not rebuild the table. SQLite changes most of a table by
 *   building it again from what the file's snapshot describes and dropping the old one with whatever
 *   the snapshot does not, and a table the file renames or drops takes its elements with it, where
 *   its rows no longer name them.
 * - No statement of the file names it: a file written by hand that drops or renames it is judged whole.
 *   One exception, on SQLite, the one dialect whose file drops such an index itself, judged as
 *   `nextly migrate`'s SQLite check of a going index judges a file (`going-indexes.ts`), from the
 *   file's hash and snapshots and never by reading its SQL: an index on one column the file's
 *   snapshots say it removes, where the file is the generator's text, unedited, and holds exactly
 *   the statements the generator drops such an index with where the history does not record it
 *   (`going-index-drops.ts`). The index goes with its column; the file's snapshots describe neither,
 *   so the database that holds it, and one that does not, both stand where the file's history says.
 *   Such an index is left out with no owner row too, as on a database where it was made by hand.
 *   PostgreSQL and MySQL drop the index with its column, and their file names it nowhere.
 *
 * @module domains/schema/ownership/recorded-drift
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type { NextlySchemaSnapshot, TableSpec } from "../pipeline/diff/types";
import { rebuiltTableNames } from "../pipeline/filter-unsafe-statements";

import { rebuiltTables } from "./drop-guard";
import { holdsGeneratedDrop } from "./going-indexes";
import type { OwnerRecord } from "./owner-registry";
import { tableWithout } from "./removed-elements";
import { LIVE_DIMENSION } from "./retired-elements";

type ElementKind = keyof typeof LIVE_DIMENSION;

/** The named elements of one kind on a table, or none where the table does not track the kind. */
function elementsOf(
  table: TableSpec | undefined,
  kind: ElementKind
): readonly { name: string }[] {
  const found = table?.[LIVE_DIMENSION[kind]] as
    | readonly { name: string }[]
    | undefined;
  return found ?? [];
}

/** Names compared without case, where a wider match is the safe side: an element is then compared. */
const folded = (name: string) => name.toLowerCase();

/** Whether `statements` name `name`, as an identifier of their own. */
function namesIdentifier(statements: readonly string[], name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "i");
  return statements.some(statement => whole.test(statement));
}

/** The kinds and names of the plugin elements the rows name on `table`, as the database spells it. */
function pluginElementsOn(
  table: string,
  rows: readonly OwnerRecord[]
): { kind: ElementKind; name: string }[] {
  return rows.flatMap(row => {
    const kind = row.elementKind ?? "table";
    return kind !== "table" &&
      row.ownerKind === "plugin" &&
      row.tableName === table &&
      row.elementName !== undefined &&
      row.elementName !== ""
      ? [{ kind, name: row.elementName }]
      : [];
  });
}

/** Whether a snapshot of the file describes an element of that kind and name on `table`. */
function describes(
  snapshot: NextlySchemaSnapshot,
  table: string,
  element: { kind: ElementKind; name: string }
): boolean {
  const found = snapshot.tables.find(
    each => folded(each.name) === folded(table)
  );
  return elementsOf(found, element.kind).some(
    each => folded(each.name) === folded(element.name)
  );
}

/** The columns of `table` that `snapshot` describes, folded. */
function columnsIn(snapshot: NextlySchemaSnapshot, table: string): Set<string> {
  const found = snapshot.tables.find(
    each => folded(each.name) === folded(table)
  );
  return new Set((found?.columns ?? []).map(column => folded(column.name)));
}

/**
 * Whether the file drops the live index on `table` as the generator drops one that goes with the
 * column it alone stands on (`goingIndexStatements`): on SQLite, the one dialect the generator
 * writes such a drop for, the index stands on one column, which the file's snapshot before
 * describes and its snapshot after does not, the file is the generator's text, unedited, and it
 * holds that drop exactly (`holdsGeneratedDrop`). Nothing is read of the file's other statements.
 */
function droppedWithItsColumn(args: {
  table: TableSpec;
  element: { kind: ElementKind; name: string };
  before: NextlySchemaSnapshot;
  target: NextlySchemaSnapshot;
  statements: readonly string[];
  generated: boolean;
  dialect: SupportedDialect;
}): boolean {
  const { table, element } = args;
  if (args.dialect !== "sqlite") return false;
  if (!args.generated || element.kind !== "index") return false;
  const index = table.indexes?.find(each => each.name === element.name);
  const column = index?.columns.length === 1 ? index.columns[0] : undefined;
  if (index === undefined || column === undefined) return false;
  return (
    columnsIn(args.before, table.name).has(folded(column)) &&
    !columnsIn(args.target, table.name).has(folded(column)) &&
    holdsGeneratedDrop(args.statements, args.dialect, table.name, index)
  );
}

/**
 * `live` without the elements the owner record says a plugin built there and the file leaves alone
 * (see the module).
 */
export function withoutRecordedPluginElements(args: {
  live: NextlySchemaSnapshot;
  /** Every owner row; only a plugin's element rows are read. */
  rows: readonly OwnerRecord[];
  /** The file's snapshots, as the app's history describes the database before and after it. */
  before: NextlySchemaSnapshot;
  target: NextlySchemaSnapshot;
  /** The file's statements, one driver call each. */
  statements: readonly string[];
  /**
   * The file is the generator's text, unedited (`isGeneratedText`): only then is an index it drops
   * as the generator drops a going one left out (see the module).
   */
  generated: boolean;
  dialect: SupportedDialect;
}): NextlySchemaSnapshot {
  const { live, rows, before, target, statements, generated, dialect } = args;
  const rebuilt = new Set(
    [
      ...rebuiltTables(statements, dialect),
      ...rebuiltTableNames(statements),
    ].map(folded)
  );
  // Described on both sides, or brought into the history by this file: its snapshot after
  // describes the table in either case. A table the file drops is described before it only.
  const described = (table: string) =>
    target.tables.some(each => folded(each.name) === folded(table));
  return {
    ...live,
    tables: live.tables.map(table => {
      if (rebuilt.has(folded(table.name)) || !described(table.name)) {
        return table;
      }
      const undescribed = (element: { kind: ElementKind; name: string }) =>
        ![before, target].some(side => describes(side, table.name, element));
      const dropsAsGenerated = (element: { kind: ElementKind; name: string }) =>
        droppedWithItsColumn({
          table,
          element,
          before,
          target,
          statements,
          generated,
          dialect,
        });
      const owned = pluginElementsOn(table.name, rows);
      const recorded = [
        ...owned.filter(
          element =>
            undescribed(element) &&
            (!namesIdentifier(statements, element.name) ||
              dropsAsGenerated(element))
        ),
        // An index the file drops as a generated file drops one going with its column, with no
        // row naming it: one made by hand on this database.
        ...(table.indexes ?? [])
          .map(index => ({ kind: "index" as const, name: index.name }))
          .filter(
            element =>
              !owned.some(
                each => each.kind === "index" && each.name === element.name
              ) &&
              undescribed(element) &&
              dropsAsGenerated(element)
          ),
      ];
      if (recorded.length === 0) return table;
      return tableWithout(table, (kind, element) =>
        recorded.some(each => each.kind === kind && each.name === element.name)
      );
    }),
  };
}
