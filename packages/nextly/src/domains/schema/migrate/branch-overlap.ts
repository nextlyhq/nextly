/**
 * What two branches of a migration history both change, so that their migrations cannot be applied
 * one after the other: each was written against it as it stood before the other. Read from the
 * snapshots, each branch against what both have: the tables, and the fields inside a group, which
 * its column does not tell (`fieldsBothChange`); and from the files where one makes a table again.
 *
 * @module domains/schema/migrate/branch-overlap
 */
import { readFile } from "node:fs/promises";

import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import type { EntitySettingsRecord } from "../migrate-create/entity-settings";
import { rebuiltTableNames } from "../pipeline/filter-unsafe-statements";

import {
  fieldsBothChange,
  recordedFieldsOf,
  type RecordedFields,
} from "./branch-field-overlap";
import { splitSqlStatements } from "./split-sql";
import { parseSqlSections } from "./sql-sections";

/** The tables a snapshot records, by table and then by what a migration can change of it. */
type SnapshotTables = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The columns an element of a table names: an index's, a key's. */
function columnsNamedBy(element: Record<string, unknown>): string[] {
  if (typeof element.column === "string") return [element.column];
  const columns = Array.isArray(element.columns) ? element.columns : [];
  return columns.flatMap((column: unknown) => {
    if (typeof column === "string") return [column];
    const named = (column as { name?: unknown; column?: unknown } | null) ?? {};
    const name = named.name ?? named.column;
    return typeof name === "string" ? [name] : [];
  });
}

/**
 * One table of a snapshot, by what a migration can change of it: each
 * column under its own name, and each other element the snapshot lists
 * (an index, a key, a check) under each column it names, or under its own
 * name where it names none. So an index on a column and a change to that
 * column are changes to the same thing.
 */
function elementsOf(table: Record<string, unknown>): Map<string, string> {
  const elements = new Map<string, string[]>();
  const add = (key: string, text: string) =>
    elements.set(key, [...(elements.get(key) ?? []), text]);
  for (const [kind, listed] of Object.entries(table)) {
    if (!Array.isArray(listed)) continue;
    listed.forEach((each: unknown, index) => {
      // A column named alone: one the table's translations hold.
      if (typeof each === "string") return add(each, kind);
      if (typeof each !== "object" || each === null) return;
      const element = each as Record<string, unknown>;
      const text = `${kind}:${JSON.stringify(element)}`;
      const name =
        typeof element.name === "string" ? element.name : String(index);
      if (kind === "columns") return add(name, text);
      const columns = columnsNamedBy(element);
      if (columns.length === 0) return add(`${kind} ${name}`, text);
      for (const column of columns) add(column, text);
    });
  }
  return new Map(
    [...elements].map(([key, texts]) => [key, [...texts].sort().join("\n")])
  );
}

/** The tables `snapshot`, a snapshot file's `snapshot`, records. */
function tablesIn(snapshot: unknown): SnapshotTables {
  const tables = (snapshot as { tables?: unknown } | undefined)?.tables;
  if (!Array.isArray(tables)) return new Map();
  return new Map(
    tables.flatMap((table: Record<string, unknown>) =>
      typeof table.name === "string"
        ? [[table.name, elementsOf(table)] as const]
        : []
    )
  );
}

/**
 * What differs between two snapshots' tables, as `table` for one only one
 * side has and `table.column` for a column added, removed or changed.
 */
function changedBetween(from: SnapshotTables, to: SnapshotTables): Set<string> {
  const changed = new Set<string>();
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    const [before, after] = [from.get(name), to.get(name)];
    if (before === undefined || after === undefined) {
      changed.add(name);
      continue;
    }
    for (const column of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(column) !== after.get(column)) {
        changed.add(`${name}.${column}`);
      }
    }
  }
  return changed;
}

/** What branches are compared by of a snapshot. */
interface Compared {
  tables: SnapshotTables;
  /** Each entity's fields; none where it records none, as an earlier release's does not. */
  fields: RecordedFields;
  /** Whether it says its field groups are on their current names. */
  onCurrentNames: boolean;
  /** Whether it records tables at all: a project template's lists its collections alone. */
  recordsTables: boolean;
}

/** The snapshot at `path` as branches are compared, with no table where it cannot be read as one. */
async function comparedAt(path: string | undefined): Promise<Compared> {
  const nothing: Compared = {
    tables: new Map(),
    fields: new Map(),
    onCurrentNames: false,
    recordsTables: false,
  };
  if (path === undefined) return nothing;
  try {
    const { snapshot, entities, fieldGroupStorage } = JSON.parse(
      await readFile(path, "utf-8")
    ) as {
      snapshot?: unknown;
      entities?: EntitySettingsRecord;
      fieldGroupStorage?: unknown;
    };
    const tables = tablesIn(snapshot);
    return {
      tables,
      fields: recordedFieldsOf(entities, new Set(tables.keys())),
      onCurrentNames: fieldGroupStorage === "current",
      recordsTables: Array.isArray(
        (snapshot as { tables?: unknown } | undefined)?.tables
      ),
    };
  } catch {
    return nothing;
  }
}

/** A branch beside another: where both stood, where it ends, and the tables its files make again. */
interface Side {
  from: readonly Compared[];
  end: Compared;
  rebuilt: ReadonlySet<string>;
}

/**
 * What the branch changes, as `table` or `table.column`. Two branches may both have migrations
 * that were not written with each other: a change of theirs is then what differs from each.
 */
function changesOf({ from, end, rebuilt }: Side): Set<string> {
  const changed =
    from.length === 0
      ? changedBetween(new Map(), end.tables)
      : from
          .map(each => changedBetween(each.tables, end.tables))
          .reduce(changedInBoth);
  // Made again as the branch knew it, so whatever another branch changed in it is lost.
  for (const name of end.tables.keys()) {
    if (rebuilt.has(name.toLowerCase())) changed.add(name);
  }
  return changed;
}

/** The table of `element`, a `table` or a `table.column`: a table's name holds no dot. */
const tableOf = (element: string) => element.split(".", 1)[0];

/**
 * What both `one` and `other` name. A table one of them has whole, since it was not there before,
 * holds each of its columns: where the other names a column of it, the column is what both name.
 */
function changedInBoth(
  one: ReadonlySet<string>,
  other: ReadonlySet<string>
): Set<string> {
  const within = (names: ReadonlySet<string>, by: ReadonlySet<string>) =>
    [...names].filter(name => by.has(name) || by.has(tableOf(name)));
  return new Set([...within(one, other), ...within(other, one)]);
}

/** The field-group tables the branch adds under their legacy names. */
function legacyGroupsAdded({ from, end }: Side): string[] {
  return [...end.tables]
    .filter(
      ([name, elements]) =>
        elements.has(STORAGE_FORMAT.columns.type) &&
        !from.some(each => each.tables.has(name))
    )
    .map(([name]) => name);
}

/**
 * What both branches change. A table one of them drops or makes again is changed whole, so any
 * change to it on the other is a change to the same thing, named as the table. So is a field group
 * one adds under its legacy name where the other moves every field group to its current one.
 */
function sharedChanges(one: Side, other: Side): string[] {
  const shared: string[] = [];
  const changes = [changesOf(one), changesOf(other)] as const;
  for (const [mine, theirs] of [changes, [changes[1], changes[0]]] as const) {
    for (const element of mine) {
      shared.push(
        ...[element, tableOf(element)].filter(name => theirs.has(name))
      );
    }
  }
  for (const [mover, adder] of [
    [one, other],
    [other, one],
  ]) {
    const moves =
      mover.end.onCurrentNames &&
      !mover.from.some(each => each.onCurrentNames) &&
      !adder.end.onCurrentNames;
    if (moves) shared.push(...legacyGroupsAdded(adder));
  }
  return shared;
}

/** The tables the UP sections of `texts` make again, in lower case. */
function rebuiltBy(texts: readonly string[]): string[] {
  return texts.flatMap(text => [
    ...rebuiltTableNames(splitSqlStatements(parseSqlSections(text).upSql)),
  ]);
}

/** A migration of the folder, with what it was written from and where its snapshot is. */
interface PlacedMigration {
  base: string;
  parent: string | null | undefined;
  snapshot?: string;
}

/**
 * What more than one of the branches ending at `heads` changes, each two of them compared from
 * what both have. `members` is every migration of the branches, and `textsOf` reads migrations'
 * files. Undefined where a branch was written from a migration that is no longer in the folder:
 * nothing then says what it changed. Nor does anything where what they were written from records
 * no tables (`unread`, that migration).
 */
export async function overlapOf(args: {
  line: {
    placed: readonly PlacedMigration[];
    known(base: string): ReadonlySet<string>;
  };
  heads: readonly string[];
  members: readonly string[];
  textsOf: (bases: ReadonlySet<string>) => Promise<Map<string, string[]>>;
}): Promise<{ overlap: string[] | undefined; unread?: string }> {
  const { line, heads, members } = args;
  const placed = new Map(line.placed.map(each => [each.base, each]));
  const writtenFrom = members.map(member => placed.get(member)?.parent);
  if (writtenFrom.some(from => typeof from === "string" && !placed.has(from))) {
    return { overlap: undefined };
  }
  const read = new Map<string, Promise<Compared>>();
  const comparedOf = (base: string): Promise<Compared> => {
    const compared = read.get(base) ?? comparedAt(placed.get(base)?.snapshot);
    read.set(base, compared);
    return compared;
  };
  const rebuilt = new Map(
    [...(await args.textsOf(new Set(members)))].map(
      ([base, texts]) => [base, rebuiltBy(texts)] as const
    )
  );
  const upTo = (head: string) => new Set([...line.known(head), head]);
  const overlap = new Set<string>();
  for (const [at, one] of heads.entries()) {
    for (const other of heads.slice(at + 1)) {
      const [ones, others] = [upTo(one), upTo(other)];
      const shared = [...ones].filter(
        base => others.has(base) && placed.get(base)?.snapshot !== undefined
      );
      const starts = shared.filter(
        base => !shared.some(each => line.known(each).has(base))
      );
      const from = await Promise.all(starts.map(comparedOf));
      const unread = starts.find((_, index) => !from[index].recordsTables);
      if (unread !== undefined) return { overlap: undefined, unread };
      const sideOf = async (
        head: string,
        own: ReadonlySet<string>,
        beside: ReadonlySet<string>
      ): Promise<Side> => ({
        from,
        end: await comparedOf(head),
        rebuilt: new Set(
          [...own]
            .filter(base => !beside.has(base))
            .flatMap(base => rebuilt.get(base) ?? [])
        ),
      });
      const sides = [
        await sideOf(one, ones, others),
        await sideOf(other, others, ones),
      ] as const;
      const [mine, theirs] = sides.map(side => ({
        from: side.from.map(each => each.fields),
        end: side.end.fields,
      }));
      for (const name of [
        ...sharedChanges(...sides),
        ...fieldsBothChange(mine, theirs),
      ]) {
        overlap.add(name);
      }
    }
  }
  return { overlap: [...overlap].sort() };
}
