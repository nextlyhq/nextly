/**
 * What a development push keeps of the elements a removed plugin added to
 * tables it does not own, and what it refuses to change of them.
 *
 * A plugin may add a column, an index, a foreign key or a check to a table
 * another owner declared: a collection's, a Single's, a component's, another
 * plugin's or the app's. The push builds the database's desired state from the
 * configuration, so once the plugin leaves the configuration nothing declares
 * those elements any more, and the push would plan to drop them with the
 * values they hold. That is the change no owner asked for: the table's owner
 * never declared them, and their contributor is not there to decide.
 *
 * So the push records who added each element (`ownerRowsToRecord`), as
 * `nextly migrate` does, and keeps the elements whose recorded owner the
 * configuration no longer lists (`keptElements`): they are added to the desired state
 * as the database has them, so no route plans their drop. A plugin removed
 * from the configuration keeps what it added, as it keeps its tables. An
 * uninstall leaves in place what the app's migrations carry, with the rows that
 * say it is the plugin's, so it is kept after that as well.
 *
 * A contributor that is still configured and stops declaring one of its
 * elements has removed it, and the push drops that one (it is the
 * contributor's own change), whether or not it still declares a schema. The
 * app is always configured.
 *
 * What the push would still change of a kept owner's element — another owner
 * declaring an element of the same name with a different shape — is refused
 * before anything runs, naming the element and its owner
 * (`refuseChangesToKeptElements`).
 *
 * @module domains/schema/ownership/kept-elements
 */
import type { SupportedDialect } from "../../../database/schema-registry";
import { NextlyError } from "../../../errors/nextly-error";
import type { ExtensionSchema } from "../extension/build-extension-schema";
import { resolveIndexName } from "../extension/compile";
import { enumChecks } from "../extension/enum-check";
import type { ExtensionColumn, SchemaOwner } from "../extension/types";
import { normalizeType } from "../pipeline/diff/normalize-type";
import type {
  IndexSpec,
  NextlySchemaSnapshot,
  Operation,
  RenameColumnOp,
  TableSpec,
} from "../pipeline/diff/types";

import type { GoingWithColumn } from "./going-indexes";
import {
  assertNoOwnerChange,
  ELEMENT_NOUNS,
  ownerRecordKey,
  type OwnerRecord,
} from "./owner-registry";
import { standsOnRemovedColumnAlone } from "./removed-elements";

/** The kinds of element one owner can add to another's table. */
export type ElementKind = "column" | "index" | "fk" | "check";

/** The parts of a compiled extension schema these questions read. */
export type ContributionSource = Pick<
  ExtensionSchema,
  "owners" | "elementOwners" | "entityColumns" | "entityIndexes"
>;

/** One element a contributor added to a table another owner declared. */
export interface ContributedElement {
  table: string;
  elementKind: ElementKind;
  elementName: string;
  owner: SchemaOwner;
}

/** An element the push keeps although nothing declares it any more. */
export interface KeptElement {
  table: string;
  kind: ElementKind;
  name: string;
  /** The plugin its owner row names, which no longer declares any schema. */
  ownerId: string;
}

/** How an owner row spells an owner. */
function ownerIdOf(owner: SchemaOwner): string {
  return owner.kind === "plugin" ? owner.id : "app";
}

/**
 * Every element the compiled schema says one owner added to another's table.
 *
 * Two records hold them. A plugin's or the app's table carries them as
 * element owners. A collection's, Single's, component's or core table's
 * carries them as hidden columns and indexes, each naming its contributor,
 * with the check a contributed `col.enum()` implies belonging to its column's
 * contributor.
 */
export function contributedElements(
  schema: ContributionSource | null | undefined,
  dialect: SupportedDialect
): ContributedElement[] {
  if (!schema) return [];
  return [
    ...[...schema.elementOwners].flatMap(([table, elements]) =>
      elements.map(element => ({ table, ...element }))
    ),
    ...[...schema.entityColumns].flatMap(([table, columns]) =>
      columns.flatMap(column => hiddenColumnElements(table, column, dialect))
    ),
    ...[...schema.entityIndexes].flatMap(([table, indexes]) =>
      indexes.flatMap(index =>
        index.contributedBy === undefined
          ? []
          : [
              {
                table,
                elementKind: "index" as const,
                elementName: resolveIndexName(table, index),
                owner: index.contributedBy,
              },
            ]
      )
    ),
  ];
}

/** A hidden column on an entity or core table, and the enum check it implies. */
function hiddenColumnElements(
  table: string,
  column: ExtensionColumn,
  dialect: SupportedDialect
): ContributedElement[] {
  const owner = column.contributedBy;
  if (owner === undefined) return [];
  return [
    { table, elementKind: "column", elementName: column.name, owner },
    ...enumChecks(table, [column], dialect).map(check => ({
      table,
      elementKind: "check" as const,
      elementName: check.name,
      owner,
    })),
  ];
}

/**
 * The owners the configuration still has, as owner rows spell them: the app always, and every
 * plugin it lists (`configuredPluginNames`), whatever the plugin declares.
 *
 * A plugin the configuration no longer lists is read as removed. Its tables are already kept (the
 * push manages only the tables the configuration declares), and its elements on other owners'
 * tables are kept the same way. One still listed that declares no schema any more has removed what
 * it added, as one that stops declaring an element has.
 */
export function configuredOwners(
  configuredPlugins: ReadonlySet<string>
): Set<string> {
  return new Set(["app", ...configuredPlugins]);
}

/**
 * The element owner rows the push writes for what the configuration
 * contributes, leaving out the ones already recorded.
 *
 * Only absent rows are written. A row `nextly migrate` wrote carries the
 * owner's version and applied schema version, which a push does not know and
 * must not overwrite. The stream named is the one that carries the element:
 * the contributor's own for an element on a plugin's or the app's table, and
 * the app's for one on a collection's, Single's, component's or core table,
 * whose contributions ride the app's migrations.
 */
export function ownerRowsToRecord(
  contributed: readonly ContributedElement[],
  extensionTables: ReadonlySet<string>,
  existing: readonly OwnerRecord[]
): OwnerRecord[] {
  const recorded = new Set(existing.map(row => ownerRecordKey(row)));
  const rows: OwnerRecord[] = [];
  for (const element of contributed) {
    const row: OwnerRecord = {
      tableName: element.table,
      elementKind: element.elementKind,
      elementName: element.elementName,
      ownerKind: element.owner.kind,
      ownerId: ownerIdOf(element.owner),
      migratedBy:
        element.owner.kind === "plugin" && extensionTables.has(element.table)
          ? `plugin:${element.owner.id}`
          : "app",
      ownerVersion: null,
      schemaVersion: null,
      state: "active",
    };
    const key = ownerRecordKey(row);
    if (recorded.has(key)) continue;
    recorded.add(key);
    rows.push(row);
  }
  return rows;
}

/** Where each element kind lives on a table spec. */
const DIMENSION = {
  column: "columns",
  index: "indexes",
  fk: "foreignKeys",
  check: "checks",
} as const satisfies Record<ElementKind, keyof TableSpec>;

/** The named elements of one dimension of a table, or undefined if untracked. */
function elementsOf(
  table: TableSpec | undefined,
  kind: ElementKind
): readonly { name: string }[] | undefined {
  return table?.[DIMENSION[kind]];
}

/** Tables by lower-cased name. */
function byName(snapshot: NextlySchemaSnapshot): Map<string, TableSpec> {
  return new Map(
    snapshot.tables.map(table => [table.name.toLowerCase(), table])
  );
}

/**
 * The elements the push keeps: each one an owner row records for a plugin
 * the configuration no longer lists, that the database has on a table the
 * push manages, and that the desired state leaves out.
 *
 * A dimension the desired table does not track (`undefined`) plans no drop,
 * so nothing in it needs keeping.
 *
 * An index that stands on one column the desired state no longer has, alone,
 * is not kept: it goes with the column another owner's change removes, which
 * `removed-elements.ts` allows and names. One that also stands on another
 * column is kept, and the change that would take its column is refused
 * (`refuseChangesToKeptElements`). Where the answers to the push's questions
 * rename that column instead, the index is kept after all
 * (`keptThroughRenames`).
 */
export function keptElements(input: {
  rows: readonly OwnerRecord[];
  declaring: ReadonlySet<string>;
  live: NextlySchemaSnapshot;
  desired: NextlySchemaSnapshot;
}): KeptElement[] {
  const live = byName(input.live);
  const desired = byName(input.desired);
  const kept = removedOwnersElements(input.rows, input.declaring)
    .filter(element => {
      const desiredTable = desired.get(element.table.toLowerCase());
      const wanted = elementsOf(desiredTable, element.kind);
      return (
        wanted !== undefined &&
        !wanted.some(e => e.name === element.name) &&
        hasElement(live.get(element.table.toLowerCase()), element)
      );
    })
    .map(element => ({
      ...element,
      table: desired.get(element.table.toLowerCase())?.name ?? element.table,
    }));
  return kept.filter(
    element =>
      element.kind !== "index" ||
      !goesWithItsColumns(
        live.get(element.table.toLowerCase()),
        desired.get(element.table.toLowerCase()),
        kept,
        element.name
      )
  );
}

/**
 * Whether a kept index stands on one column the desired table no longer has and the push does not
 * keep, alone: the database drops it with that column.
 */
function goesWithItsColumns(
  liveTable: TableSpec | undefined,
  desiredTable: TableSpec | undefined,
  kept: readonly KeptElement[],
  index: string
): boolean {
  const columns = liveTable?.indexes?.find(
    each => each.name === index
  )?.columns;
  const staying = new Set(
    [
      ...(desiredTable?.columns ?? []).map(column => column.name),
      ...kept
        .filter(
          element =>
            element.kind === "column" &&
            element.table.toLowerCase() === desiredTable?.name.toLowerCase()
        )
        .map(element => element.name),
    ].map(name => name.toLowerCase())
  );
  return standsOnRemovedColumnAlone(
    columns,
    column => !staying.has(column.toLowerCase())
  );
}

/**
 * The elements the owner rows record for a plugin the configuration no longer
 * lists: what a push neither drops nor changes.
 */
function removedOwnersElements(
  rows: readonly OwnerRecord[],
  declaring: ReadonlySet<string>
): KeptElement[] {
  return rows.flatMap(row => {
    const kind = row.elementKind ?? "table";
    if (kind === "table" || row.ownerKind !== "plugin") return [];
    if (declaring.has(row.ownerId)) return [];
    return [
      {
        table: row.tableName,
        kind,
        name: row.elementName ?? "",
        ownerId: row.ownerId,
      },
    ];
  });
}

/** Whether a table has the element, in a dimension it tracks. */
function hasElement(
  table: TableSpec | undefined,
  element: Pick<KeptElement, "kind" | "name">
): boolean {
  return (
    elementsOf(table, element.kind)?.some(e => e.name === element.name) ?? false
  );
}

/**
 * `desired` with each kept element added to its table as the database has
 * it, so the diff plans nothing for it and every strip of drizzle-kit's drops
 * reads it as declared.
 */
export function withKeptElements(
  desired: NextlySchemaSnapshot,
  live: NextlySchemaSnapshot,
  kept: readonly KeptElement[]
): NextlySchemaSnapshot {
  if (kept.length === 0) return desired;
  const liveTables = byName(live);
  return {
    ...desired,
    tables: desired.tables.map(table => {
      const mine = kept.filter(
        element => element.table.toLowerCase() === table.name.toLowerCase()
      );
      if (mine.length === 0) return table;
      const liveTable = liveTables.get(table.name.toLowerCase());
      const from = <T extends { name: string }>(
        kind: ElementKind,
        current: readonly T[] | undefined
      ): T[] | undefined => {
        if (current === undefined) return undefined;
        const add = mine
          .filter(element => element.kind === kind)
          .flatMap(element =>
            ((elementsOf(liveTable, kind) ?? []) as readonly T[]).filter(
              live => live.name === element.name
            )
          );
        return add.length === 0 ? [...current] : [...current, ...add];
      };
      const indexes = from("index", table.indexes);
      const foreignKeys = from("fk", table.foreignKeys);
      const checks = from("check", table.checks);
      return {
        ...table,
        columns: from("column", table.columns) ?? table.columns,
        ...(indexes !== undefined ? { indexes } : {}),
        ...(foreignKeys !== undefined ? { foreignKeys } : {}),
        ...(checks !== undefined ? { checks } : {}),
      };
    }),
  };
}

/** One element an operation changes, and how. */
interface Change {
  table: string;
  kind: ElementKind;
  name: string;
  act: string;
}

/** The element an operation drops, renames or changes, if it names one. */
function changeOf(op: Operation): Change | undefined {
  switch (op.type) {
    case "drop_column":
      return {
        table: op.tableName,
        kind: "column",
        name: op.columnName,
        act: "drop",
      };
    case "rename_column":
      return {
        table: op.tableName,
        kind: "column",
        name: op.fromColumn,
        act: "rename",
      };
    case "change_column_type":
    case "change_column_nullable":
    case "change_column_default":
      return {
        table: op.tableName,
        kind: "column",
        name: op.columnName,
        act: "change",
      };
    case "drop_index":
      return {
        table: op.tableName,
        kind: "index",
        name: op.index.name,
        act: "drop",
      };
    case "drop_check":
      return {
        table: op.tableName,
        kind: "check",
        name: op.check.name,
        act: "drop",
      };
    case "drop_foreign_key":
      return {
        table: op.tableName,
        kind: "fk",
        name: op.foreignKey.name,
        act: "drop",
      };
    case "change_foreign_key_action":
      return {
        table: op.tableName,
        kind: "fk",
        name: op.constraintName,
        act: "change",
      };
    default:
      return undefined;
  }
}

/** The refusal of a push that would change a removed plugin's element. */
function keptElementRefusal(
  change: Change,
  ownerId: string,
  why?: string,
  /** What to do instead, where keeping the column the element stands on is not the answer. */
  next?: string
): NextlyError {
  const noun = ELEMENT_NOUNS[change.kind];
  return NextlyError.validation({
    errors: [
      {
        path: `schema.${change.table}`,
        code: "SCHEMA_CHANGE_OF_REMOVED_PLUGINS_ELEMENT",
        message:
          `This schema change would ${change.act} the ${noun} "${change.name}" that the plugin "${ownerId}" added to the table "${change.table}"${why ?? ""}. ` +
          `"${ownerId}" is no longer in the configuration, so its ${noun} is kept as it is and nothing was applied. ` +
          (next ??
            `Change the app's schema so that it leaves the ${noun} as it is: keep the column it stands on.`),
      },
    ],
    logContext: {
      reason: "removed-plugin-element",
      table: change.table,
      elementKind: change.kind,
      elementName: change.name,
      ownerId,
      act: change.act,
    },
  });
}

/**
 * Refuse a push that would drop, rename or change an element an owner row
 * records for a plugin the configuration no longer lists.
 *
 * The kept elements are already in the desired state, so what reaches here
 * is a change another owner's declaration plans for one: a field of the same
 * name with another shape, say. Also refused: a kept index or foreign key
 * over a column the table's owner removes, which the database would drop
 * with that column.
 */
export function refuseChangesToKeptElements(input: {
  operations: readonly Operation[];
  rows: readonly OwnerRecord[];
  declaring: ReadonlySet<string>;
  kept: readonly KeptElement[];
  live: NextlySchemaSnapshot;
}): void {
  refusePlannedChanges(
    input.operations,
    removedOwnersElements(input.rows, input.declaring),
    input.live
  );
  refuseKeptOverDroppedColumns(input.operations, input.kept, input.live);
}

/**
 * Refuse an operation that changes one of `removed`. The drop of an index that stands on one column
 * the same push drops, alone, is not refused: it goes with it (`keptElements`), and the push's check
 * of what it removes names it (`removed-elements.ts`).
 */
function refusePlannedChanges(
  operations: readonly Operation[],
  removed: readonly KeptElement[],
  liveSnapshot: NextlySchemaSnapshot
): void {
  if (removed.length === 0) return;
  const key = (table: string, kind: ElementKind, name: string) =>
    `${table.toLowerCase()}\u0000${kind}\u0000${name}`;
  const owners = new Map(
    removed.map(e => [key(e.table, e.kind, e.name), e.ownerId])
  );
  const live = byName(liveSnapshot);
  const dropped = droppedColumnsOf(operations);
  for (const op of operations) {
    const change = changeOf(op);
    if (change === undefined) continue;
    const owner = owners.get(key(change.table, change.kind, change.name));
    if (owner === undefined) continue;
    if (
      change.kind === "index" &&
      change.act === "drop" &&
      goesWithDroppedColumns(
        live.get(change.table.toLowerCase()),
        change.name,
        dropped.get(change.table.toLowerCase())
      )
    ) {
      continue;
    }
    throw keptElementRefusal(change, owner);
  }
}

/**
 * The indexes of plugins the configuration no longer lists that a push drops with the column each
 * stands on alone (`goesWithDroppedColumns`): what its data-loss question names beside the column.
 */
export function indexesGoingWithDrops(input: {
  operations: readonly Operation[];
  rows: readonly OwnerRecord[];
  declaring: ReadonlySet<string>;
  live: NextlySchemaSnapshot;
}): GoingWithColumn[] {
  const removed = removedOwnersElements(input.rows, input.declaring);
  const live = byName(input.live);
  const dropped = droppedColumnsOf(input.operations);
  return input.operations.flatMap(op => {
    if (op.type !== "drop_index") return [];
    const name = op.index.name;
    const owner = removed.find(
      element =>
        element.kind === "index" &&
        element.name === name &&
        element.table.toLowerCase() === op.tableName.toLowerCase()
    );
    const table = live.get(op.tableName.toLowerCase());
    if (
      owner === undefined ||
      !goesWithDroppedColumns(
        table,
        name,
        dropped.get(op.tableName.toLowerCase())
      )
    ) {
      return [];
    }
    const index = table?.indexes?.find(each => each.name === name);
    return [
      {
        table: op.tableName,
        name,
        plugin: owner.ownerId,
        columns: [...(index?.columns ?? [])],
        unique: index?.unique === true,
      },
    ];
  });
}

/**
 * `operations` with a drop of each index of a plugin no longer in the configuration that goes with
 * a column the push drops (`goesWithDroppedColumns`) where the plan has none. The diff drops only
 * an index named in the form Nextly names its own (`isManagedIndexName`), and a plugin names its
 * indexes as it likes. Each drop goes just before its table's first column drop, where the diff puts
 * an index drop whose column it drops, since SQLite refuses to drop a column an index stands on. So
 * every index that goes with its column is dropped first, and named in the push's data-loss question
 * (`indexesGoingWithDrops`). None where the push read no owner record.
 */
export function withGoingIndexDrops(input: {
  operations: readonly Operation[];
  owners: Pick<PushElementOwners, "rows" | "declaring"> | undefined;
  live: NextlySchemaSnapshot;
}): Operation[] {
  const out = [...input.operations];
  if (input.owners === undefined) return out;
  const live = byName(input.live);
  const dropped = droppedColumnsOf(input.operations);
  for (const element of removedOwnersElements(
    input.owners.rows,
    input.owners.declaring
  )) {
    if (element.kind !== "index") continue;
    const table = element.table.toLowerCase();
    const liveTable = live.get(table);
    const liveIndex = liveTable?.indexes?.find(
      each => each.name === element.name
    );
    const planned = out.some(
      op =>
        op.type === "drop_index" &&
        op.tableName.toLowerCase() === table &&
        op.index.name === element.name
    );
    if (
      liveIndex === undefined ||
      planned ||
      !goesWithDroppedColumns(liveTable, element.name, dropped.get(table))
    ) {
      continue;
    }
    const at = out.findIndex(
      op => op.type === "drop_column" && op.tableName.toLowerCase() === table
    );
    const column = out[at];
    if (column?.type !== "drop_column") continue;
    out.splice(at, 0, {
      type: "drop_index",
      tableName: column.tableName,
      index: liveIndex,
    });
  }
  return out;
}

/** The columns `operations` drop, lower-cased, by lower-cased table. */
function droppedColumnsOf(
  operations: readonly Operation[]
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const op of operations) {
    if (op.type !== "drop_column") continue;
    const table = op.tableName.toLowerCase();
    out.set(
      table,
      (out.get(table) ?? new Set()).add(op.columnName.toLowerCase())
    );
  }
  return out;
}

/** Whether the live index stands on one column in `dropped`, alone (`standsOnRemovedColumnAlone`). */
function goesWithDroppedColumns(
  table: TableSpec | undefined,
  index: string,
  dropped: ReadonlySet<string> | undefined
): boolean {
  return standsOnRemovedColumnAlone(
    table?.indexes?.find(each => each.name === index)?.columns,
    column => dropped?.has(column.toLowerCase()) === true
  );
}

/**
 * The answered plan, and the state it leads to, with each index of a plugin no longer in the
 * configuration kept where the answers renamed its column rather than dropping it.
 *
 * The plan before the answers drops such an index with its column (`keptElements`): the desired
 * state no longer has the column under its old name. An answer that renames the column keeps it
 * and its values, and the index follows the column through the rename on every dialect, so its drop
 * is taken out of the plan and the index is kept in the desired state on the column's new name. An
 * index whose column the answered plan still drops goes with it.
 *
 * Two renames are refused instead, before anything runs (`refuseRenameCarrying`), since the index
 * cannot be carried as it stands:
 * - one that also changes the column's type: that is a type change of a column a removed plugin's
 *   index stands on, refused as any such change is, on every dialect (MySQL, for one, refuses to
 *   make an indexed column JSON, after the rename has committed);
 * - one of a column a partial or expression index names: its condition or expression names the old
 *   column, and Nextly does not rewrite SQL it did not write.
 */
export function keptThroughRenames(input: {
  operations: readonly Operation[];
  desired: NextlySchemaSnapshot;
  /** The owner rows and the owners still declaring, or none where the push read no record. */
  owners: Pick<PushElementOwners, "rows" | "declaring"> | undefined;
  live: NextlySchemaSnapshot;
}): { operations: Operation[]; desired: NextlySchemaSnapshot } {
  const removed =
    input.owners === undefined
      ? []
      : removedOwnersElements(input.owners.rows, input.owners.declaring);
  const live = byName(input.live);
  const dropped = droppedColumnsOf(input.operations);
  const keptIndexes = new Map<string, IndexSpec[]>();
  const operations = input.operations.filter(op => {
    if (op.type !== "drop_index") return true;
    const table = op.tableName.toLowerCase();
    const departed = removed.find(
      element =>
        element.kind === "index" &&
        element.name === op.index.name &&
        element.table.toLowerCase() === table
    );
    const liveIndex = live
      .get(table)
      ?.indexes?.find(each => each.name === op.index.name);
    if (
      departed === undefined ||
      liveIndex === undefined ||
      goesWithDroppedColumns(live.get(table), op.index.name, dropped.get(table))
    ) {
      return true;
    }
    const renames = renameOpsOn(input.operations, table);
    refuseRenameCarrying(op.tableName, liveIndex, departed.ownerId, renames);
    keptIndexes.set(table, [
      ...(keptIndexes.get(table) ?? []),
      {
        ...liveIndex,
        columns: liveIndex.columns.map(
          column => renames.get(column.toLowerCase())?.toColumn ?? column
        ),
      },
    ]);
    return false;
  });
  if (keptIndexes.size === 0) {
    return { operations: [...input.operations], desired: input.desired };
  }
  return {
    operations,
    desired: {
      ...input.desired,
      tables: input.desired.tables.map(table => {
        const adding = (keptIndexes.get(table.name.toLowerCase()) ?? []).filter(
          index => !(table.indexes ?? []).some(each => each.name === index.name)
        );
        return adding.length === 0
          ? table
          : { ...table, indexes: [...(table.indexes ?? []), ...adding] };
      }),
    },
  };
}

/**
 * Refuse carrying a removed plugin's `index` through the answered renames of the columns it stands
 * on (`renames`, by old name lower-cased), where it cannot be carried as it stands: a rename that
 * changes its column's type too, which is a type change of a column the index stands on, by the
 * diff's own comparison of types (`normalizeType`); or any rename where the index is partial or
 * an expression, whose SQL names the old column.
 */
function refuseRenameCarrying(
  table: string,
  index: IndexSpec,
  ownerId: string,
  renames: ReadonlyMap<string, RenameColumnOp>
): void {
  const change = { table, kind: "index" as const, name: index.name };
  for (const column of index.columns) {
    const rename = renames.get(column.toLowerCase());
    if (rename === undefined) continue;
    if (normalizeType(rename.fromType) !== normalizeType(rename.toType)) {
      throw keptElementRefusal(
        { ...change, act: "change" },
        ownerId,
        ` by changing the type of the column "${rename.fromColumn}" it stands on, which this change renames to "${rename.toColumn}"`
      );
    }
    if (index.where !== undefined || index.expression !== undefined) {
      throw keptElementRefusal(
        { ...change, act: "change" },
        ownerId,
        ` by renaming the column "${rename.fromColumn}" its ${index.where === undefined ? "expression" : "condition"} names, which Nextly does not rewrite`,
        `Drop the index by hand first, or answer that "${rename.fromColumn}" was dropped and "${rename.toColumn}" added, which takes the index with the column.`
      );
    }
  }
}

/** The renames `operations` make on `table` (lower-cased), by the column's old name lower-cased. */
function renameOpsOn(
  operations: readonly Operation[],
  table: string
): Map<string, RenameColumnOp> {
  return new Map(
    operations.flatMap(op =>
      op.type === "rename_column" && op.tableName.toLowerCase() === table
        ? [[op.fromColumn.toLowerCase(), op] as const]
        : []
    )
  );
}

/**
 * Refuse a column drop this push runs that would take a kept element with
 * it: an index or foreign key over the column, or a check whose expression
 * names it. The database drops them with the column (PostgreSQL drops a
 * check that names it), and nothing would put them back.
 *
 * Judged from the operations the push will run, not from the desired state,
 * so a column a UI save leaves alone on a table it does not own refuses
 * nothing.
 */
function refuseKeptOverDroppedColumns(
  operations: readonly Operation[],
  kept: readonly KeptElement[],
  liveSnapshot: NextlySchemaSnapshot
): void {
  const live = byName(liveSnapshot);
  for (const op of operations) {
    if (op.type !== "drop_column") continue;
    const table = live.get(op.tableName.toLowerCase());
    const taken = keptOn(kept, op.tableName).find(element =>
      dependsOnColumn(table, element, op.columnName)
    );
    if (taken === undefined) continue;
    throw keptElementRefusal(
      { table: taken.table, kind: taken.kind, name: taken.name, act: "drop" },
      taken.ownerId,
      ` along with the column "${op.columnName}"`
    );
  }
}

/**
 * Whether a kept element goes with `column`: an index or foreign key naming
 * it, an index whose expression or partial predicate mentions it, or a check
 * whose expression mentions it. Expressions and predicates are read as text,
 * so a mention inside a string literal counts too: going with the column is
 * the safe side, since the database drops or refuses such an element with it.
 * Also asked by the history roads (`plugin-owners.ts`), so a part kept for a
 * departed plugin goes with the column as the push judges it.
 */
export function dependsOnColumn(
  table: TableSpec | undefined,
  element: Pick<KeptElement, "kind" | "name">,
  column: string
): boolean {
  const named = <T extends { name: string }>(list: readonly T[] | undefined) =>
    list?.find(e => e.name === element.name);
  if (element.kind === "index") {
    const index = named(table?.indexes);
    return (
      (index?.columns.includes(column) ?? false) ||
      mentions(index?.expression, column) ||
      mentions(index?.where, column)
    );
  }
  if (element.kind === "fk") {
    return named(table?.foreignKeys)?.columns.includes(column) ?? false;
  }
  if (element.kind === "check") {
    return mentions(named(table?.checks)?.sql, column);
  }
  return false;
}

/** Whether `sql` names `column` as a whole word. */
function mentions(sql: string | undefined, column: string): boolean {
  if (sql === undefined || sql === "") return false;
  const escaped = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}($|[^A-Za-z0-9_])`, "i").test(
    sql
  );
}

/** The kept elements on one table, by kind. */
function keptOn(kept: readonly KeptElement[], table: string): KeptElement[] {
  return kept.filter(e => e.table.toLowerCase() === table.toLowerCase());
}

/**
 * Refuse a SQLite rebuild of a table that holds a kept column, foreign key or
 * check.
 *
 * drizzle-kit rebuilds a SQLite table from its runtime definition, which is
 * built from the configuration and so has none of them: the rebuilt table
 * would come back without the column and its values, or without the key or
 * the check. A kept index is put back after a rebuild, as every tracked index
 * is, so it does not refuse one.
 */
export function refuseRebuildsLosingKeptElements(
  rebuilt: Iterable<string>,
  kept: readonly KeptElement[],
  /** Tables whose statements the apply discards, lower-cased: never refused. */
  discarded: ReadonlySet<string> = new Set()
): void {
  for (const table of rebuilt) {
    if (discarded.has(table.toLowerCase())) continue;
    const lost = keptOn(kept, table).find(e => e.kind !== "index");
    if (lost === undefined) continue;
    throw keptElementRefusal(
      { table: lost.table, kind: lost.kind, name: lost.name, act: "drop" },
      lost.ownerId,
      ` when SQLite rebuilds the table for this change`
    );
  }
}

/** One line naming what the push kept, for the developer's log. */
export function describeKept(kept: readonly KeptElement[]): string {
  const byOwner = new Map<string, string[]>();
  for (const element of kept) {
    const list = byOwner.get(element.ownerId) ?? [];
    list.push(
      `${ELEMENT_NOUNS[element.kind]} "${element.name}" on "${element.table}"`
    );
    byOwner.set(element.ownerId, list);
  }
  return [...byOwner]
    .map(
      ([owner, list]) =>
        `kept what the plugin "${owner}" added, which is no longer configured (${list.join(", ")})`
    )
    .join("; ");
}

/**
 * Refuse a contributed element whose row names an owner that no longer
 * contributes it: another owner taking over what the first one added.
 *
 * An element several plugins contribute alike (an identical index, which
 * the compiler accepts and creates once) is recorded for one of them, and
 * any of them may hold the row; only an owner outside that set is a
 * takeover. The refusal is the registry's own (`assertNoOwnerChange`).
 */
export function assertNoContributedOwnerChange(
  contributed: readonly ContributedElement[],
  rows: readonly OwnerRecord[]
): void {
  const contributors = new Map<string, Set<string>>();
  const claims = contributed.map(element => ({
    tableName: element.table,
    elementKind: element.elementKind,
    elementName: element.elementName,
    ownerId: ownerIdOf(element.owner),
  }));
  for (const claim of claims) {
    const key = ownerRecordKey(claim);
    contributors.set(
      key,
      (contributors.get(key) ?? new Set()).add(claim.ownerId)
    );
  }
  const recorded = rows.filter(
    row => !contributors.get(ownerRecordKey(row))?.has(row.ownerId)
  );
  assertNoOwnerChange(claims, recorded);
}

/** What the push read of the owner rows, and what it records, for the steps after it. */
export interface PushElementOwners {
  /** Every owner row, as it stands once the push has recorded its own. */
  rows: OwnerRecord[];
  /** The owners the configuration still has (`configuredOwners`). */
  declaring: Set<string>;
  /**
   * Writes what `rows` already counts: retires the rows it left out and records the new ones, on
   * `db` where given (the apply's own transaction). Run once the push has passed every refusal, so a
   * refused push leaves no owner row claiming an element it never built.
   */
  write(db?: unknown): Promise<void>;
}

/**
 * Read the owner rows a push judges by, and plan bringing the element rows up
 * to date when `record` is set; `write` makes those changes.
 *
 * Retires the element rows on the tables the push introspected whose element
 * is gone from both the configuration and the database (`retiredElementRows`),
 * so a name an earlier owner left behind cannot claim a new owner's element.
 * Then records each element the configuration contributes that has no row
 * yet, refusing one another owner's row already claims (`assertNoOwnerChange`)
 * as `nextly migrate` does.
 *
 * `undefined` when the registry is not there yet (a database that predates
 * it): nothing is recorded, and the push keeps nothing, as before. Whether it
 * exists is asked of the catalog, never learned from a failed read.
 */
export async function pushElementOwners(input: {
  db: unknown;
  dialect: SupportedDialect;
  schema: ContributionSource | null;
  /** The plugins the configuration lists, whatever each declares (`configuredPluginNames`). */
  configuredPlugins: ReadonlySet<string>;
  /** The tables the push introspected (`live` holds the ones that exist). */
  managedTables: readonly string[];
  live: NextlySchemaSnapshot;
  record: boolean;
}): Promise<PushElementOwners | undefined> {
  const [
    { introspectTableNames },
    { SCHEMA_OWNERS_TABLE },
    { SchemaOwnersRepository },
    { retiredElementRows },
    { readingOthersElements },
  ] = await Promise.all([
    import("../pipeline/diff/introspect-live"),
    import("../../../schemas/schema-owners"),
    import("./schema-owners-repository"),
    import("./retired-elements"),
    import("./removed-elements"),
  ]);
  let exists: boolean;
  try {
    exists =
      (
        await introspectTableNames(input.db, input.dialect, [
          SCHEMA_OWNERS_TABLE,
        ])
      ).length > 0;
  } catch {
    // A handle that cannot answer a catalog question (a stub in a unit test)
    // has no registry either.
    return undefined;
  }
  if (!exists) return undefined;
  const repository = new SchemaOwnersRepository(input.db, input.dialect);
  const declaring = configuredOwners(input.configuredPlugins);
  // A record there that cannot be read refuses the change, never read as no element at all.
  let rows = await readingOthersElements("The change", () => repository.read());
  if (!input.record) return { rows, declaring, write: () => Promise.resolve() };

  const contributed = contributedElements(input.schema, input.dialect);
  const managed = new Set(input.managedTables.map(t => t.toLowerCase()));
  const retired = retiredElementRows({
    rows: rows.filter(row => managed.has(row.tableName.toLowerCase())),
    declared: contributedByTable(contributed),
    live: input.live,
  });
  const gone = new Set(retired.map(row => ownerRecordKey(row)));
  rows = rows.filter(row => !gone.has(ownerRecordKey(row)));

  assertNoContributedOwnerChange(contributed, rows);
  const added = ownerRowsToRecord(
    contributed,
    new Set(input.schema?.owners.keys() ?? []),
    rows
  );
  const write = async (db?: unknown): Promise<void> => {
    const on =
      db === undefined
        ? repository
        : new SchemaOwnersRepository(db, input.dialect);
    for (const row of retired) {
      await on.deleteElement(
        row.tableName,
        row.elementKind,
        row.elementName ?? ""
      );
    }
    await on.upsert(added);
  };
  return { rows: [...rows, ...added], declaring, write };
}

/**
 * Contributed elements grouped by table, as `retiredElementRows` reads them: what the configuration
 * declares, which the push and `nextly migrate` retire rows against alike.
 */
export function contributedByTable(
  contributed: readonly ContributedElement[]
): Map<string, Array<Omit<ContributedElement, "table">>> {
  const out = new Map<string, Array<Omit<ContributedElement, "table">>>();
  for (const { table, ...element } of contributed) {
    out.set(table, [...(out.get(table) ?? []), element]);
  }
  return out;
}
