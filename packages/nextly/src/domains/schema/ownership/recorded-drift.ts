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
 *   One exception: an index on a column the file removes, alone, that the file drops only by the
 *   statements a generated file drops such an index with, where the history does not record it
 *   (`going-index-drops.ts`). The index goes with its column, as `nextly migrate`'s check of what a
 *   file removes allows (`removed-elements.ts`); the file's snapshots describe neither, so the
 *   database that holds it, and one that does not, both stand where the file's history says.
 *   Such an index is left out with no owner row too: the file's DOWN makes it again once its column
 *   is back, without the row the UP retired, and the file applied again drops it as before.
 *
 * @module domains/schema/ownership/recorded-drift
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { guardedIndexDropStatements } from "../migrate-create/leftover-unique-indexes";
import type { NextlySchemaSnapshot, TableSpec } from "../pipeline/diff/types";
import { rebuiltTableNames } from "../pipeline/filter-unsafe-statements";

import { rebuiltTables } from "./drop-guard";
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

/** A statement as a file holds it, for comparing one with another: trimmed, without its `;`. */
function statementText(statement: string): string {
  return statement.trim().replace(/;\s*$/, "");
}

/** The columns of `table` that `snapshot` describes, folded. */
function columnsIn(snapshot: NextlySchemaSnapshot, table: string): Set<string> {
  const found = snapshot.tables.find(
    each => folded(each.name) === folded(table)
  );
  return new Set((found?.columns ?? []).map(column => folded(column.name)));
}

/**
 * Whether the file drops a plugin's index only as a generated file drops one that goes with the
 * column it alone stands on (`goingIndexStatements`): the live index stands on one column, which
 * the file's snapshot before describes and its snapshot after does not, and every statement naming
 * the index is one of those that drop it, unique or not, with at least one there.
 */
function droppedWithItsColumn(args: {
  table: TableSpec;
  element: { kind: ElementKind; name: string };
  before: NextlySchemaSnapshot;
  target: NextlySchemaSnapshot;
  statements: readonly string[];
  dialect: SupportedDialect;
}): boolean {
  const { table, element, dialect } = args;
  if (element.kind !== "index") return false;
  const index = table.indexes?.find(each => each.name === element.name);
  const column = index?.columns.length === 1 ? index.columns[0] : undefined;
  if (index === undefined || column === undefined) return false;
  if (
    !columnsIn(args.before, table.name).has(folded(column)) ||
    columnsIn(args.target, table.name).has(folded(column))
  ) {
    return false;
  }
  const drops = new Set(
    [true, false]
      .flatMap(unique =>
        guardedIndexDropStatements(dialect, table.name, {
          ...index,
          unique,
        })
      )
      .flatMap(statement => statement.split(/;\s+/))
      .map(statementText)
  );
  // At least one statement drops it, and every statement naming it is such a drop: a file that only
  // drops the column leaves the index standing, so it is compared.
  const naming = args.statements.filter(statement =>
    namesIdentifier([statement], element.name)
  );
  return (
    naming.length > 0 &&
    naming.every(statement => drops.has(statementText(statement)))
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
  dialect: SupportedDialect;
}): NextlySchemaSnapshot {
  const { live, rows, before, target, statements, dialect } = args;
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
        // An index the file drops as a generated file drops one going with its column, whose row
        // is gone: a run of the file's DOWN made it again without the row the UP retired.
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
