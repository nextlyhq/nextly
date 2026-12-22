/**
 * Which plugin added each part of a collection's, Single's, field group's or core table that the
 * app's migrations carry, recorded in every snapshot (`SnapshotFile.owners`), and what a plugin
 * taken out of the configuration keeps of them.
 *
 * A plugin's schema hook may add a column, an index, a foreign key or a check to a table the app's
 * migrations carry: one of the app's entities, or one of Nextly's own tables (`users`). The
 * snapshot records the table whole and, for a core table, which elements were contributed, but not
 * whose each is. So once the plugin leaves the configuration nothing declares those parts, and the
 * next migration would drop them with the values they hold, a change nobody chose: the table's
 * owner never declared them, and their contributor is not there to decide. A development push keeps
 * them through the database's owner rows (`kept-elements.ts`); the roads that read only the history
 * keep them through this record, so what is kept is decided from the history and the configuration,
 * never from one database.
 *
 * Every run records, by table and plugin, the elements each configured plugin contributes there,
 * and carries forward the entries of plugins no longer configured. On read, each element recorded
 * for a plugin the configuration no longer lists is described as the previous snapshot has it,
 * so no migration drops it and no check reads it as a change. A snapshot written before the record
 * existed has none, and reads exactly as before: nothing is kept on its word.
 *
 * @module domains/schema/migrate-create/plugin-owners
 */
import {
  contributedElements,
  withKeptElements,
  type ElementKind,
  type KeptElement,
} from "../ownership/kept-elements";
import type {
  ContributedElements,
  NextlySchemaSnapshot,
  TableSpec,
} from "../pipeline/diff/types";

import type { AppStreamSnapshots, AppStreamTables } from "./app-stream";
import type { PluginOwners } from "./snapshot-io";

/** Where each element kind's names sit in a `ContributedElements`, and on a table spec alike. */
const KEY = {
  column: "columns",
  index: "indexes",
  fk: "foreignKeys",
  check: "checks",
} as const satisfies Record<ElementKind, keyof ContributedElements>;

const KINDS = Object.keys(KEY) as ElementKind[];

/** An owner's record with nothing in it. */
function noElements(): ContributedElements {
  return { columns: [], indexes: [], foreignKeys: [], checks: [] };
}

/**
 * The elements each configured plugin contributes to an entity's or a core table, as the compiled
 * extension schema names them (`contributedElements`). A plugin's or the app's own extension table
 * is left out: its contributions ride their owner's records, not this one.
 */
function contributedByPlugins(
  tables: AppStreamTables | undefined
): { table: string; plugin: string; kind: ElementKind; name: string }[] {
  const schema = tables?.extensionSchema;
  const dialect = tables?.entityContributions?.dialect;
  if (schema === undefined || dialect === undefined) return [];
  return contributedElements(schema, dialect).flatMap(element =>
    element.owner.kind !== "plugin" || schema.owners.has(element.table)
      ? []
      : [
          {
            table: element.table,
            plugin: element.owner.id,
            kind: element.elementKind,
            name: element.elementName,
          },
        ]
  );
}

/**
 * The elements `previous` records for plugins `configured` no longer lists, as the push names the
 * elements it keeps (`KeptElement`).
 */
function departedElements(
  previous: PluginOwners | undefined,
  configured: ReadonlySet<string>
): KeptElement[] {
  return Object.entries(previous ?? {}).flatMap(([table, byPlugin]) =>
    Object.entries(byPlugin).flatMap(([plugin, elements]) =>
      configured.has(plugin)
        ? []
        : KINDS.flatMap(kind =>
            elements[KEY[kind]].map(name => ({
              table,
              kind,
              name,
              ownerId: plugin,
            }))
          )
    )
  );
}

/** The elements of `kind` on `table`, each with the columns it stands on where it has any. */
function elementsOf(
  table: TableSpec | undefined,
  kind: ElementKind
): readonly { name: string; columns?: readonly string[] }[] {
  // A table spec keeps each kind under the name a `ContributedElements` does.
  const elements: readonly { name: string; columns?: readonly string[] }[] =
    table?.[KEY[kind]] ?? [];
  return elements;
}

/** Whether `table` has the element of `kind` named `name`. */
function holds(
  table: TableSpec | undefined,
  kind: ElementKind,
  name: string
): boolean {
  return elementsOf(table, kind).some(element => element.name === name);
}

/**
 * The departed elements `desired` lacks that the previous side holds, each on a table `desired`
 * names, and, for an index or a foreign key, standing on columns the table keeps: one over a column
 * the change removes goes with it, as it does today, and is judged as that removal.
 */
function keptOf(
  departed: readonly KeptElement[],
  previous: NextlySchemaSnapshot,
  desired: NextlySchemaSnapshot
): KeptElement[] {
  const before = new Map(previous.tables.map(table => [table.name, table]));
  const after = new Map(desired.tables.map(table => [table.name, table]));
  const kept = departed.filter(element => {
    const table = after.get(element.table);
    return (
      table !== undefined &&
      !holds(table, element.kind, element.name) &&
      holds(before.get(element.table), element.kind, element.name)
    );
  });
  // The columns each table has once the kept columns are added, for the indexes and keys on them.
  const columnsOf = (name: string) =>
    new Set([
      ...(after.get(name)?.columns ?? []).map(column => column.name),
      ...kept
        .filter(element => element.table === name && element.kind === "column")
        .map(element => element.name),
    ]);
  return kept.filter(element => {
    if (element.kind !== "index" && element.kind !== "fk") return true;
    const recorded = elementsOf(before.get(element.table), element.kind).find(
      each => each.name === element.name
    );
    const present = columnsOf(element.table);
    return (recorded?.columns ?? []).every(column => present.has(column));
  });
}

/** What `withDepartedPluginParts` and `pluginOwnersOf` read. */
export interface PluginOwnersInput {
  /** The owners record of the snapshot the run starts from; absent on an older one. */
  previousOwners: PluginOwners | undefined;
  /** The app stream, which names the configured plugins and what each contributes. */
  tables: AppStreamTables | undefined;
}

/** The elements `input` records for plugins the configuration no longer lists. */
function departedOf(input: PluginOwnersInput): KeptElement[] {
  const configured = input.tables?.configuredPlugins;
  // Without the configuration's plugin list no plugin can be told departed, so nothing is kept.
  return configured === undefined
    ? []
    : departedElements(input.previousOwners, configured);
}

/**
 * The app stream's snapshots with every element a departed plugin added kept as the previous side
 * holds it, on the desired side and in the snapshot written. With no record to read, they are
 * returned as they are.
 */
export function withDepartedPluginParts(
  snapshots: AppStreamSnapshots,
  input: PluginOwnersInput
): AppStreamSnapshots {
  const kept = keptOf(departedOf(input), snapshots.previous, snapshots.desired);
  if (kept.length === 0) return snapshots;
  return {
    ...snapshots,
    desired: withKeptElements(snapshots.desired, snapshots.previous, kept),
    written: withKeptElements(snapshots.written, snapshots.previous, kept),
  };
}

/**
 * The owners record the snapshot `written` carries: each configured plugin's elements on entity
 * and core tables, and each departed plugin's recorded entries, each limited to the elements
 * `written` holds, so the record never names a part the snapshot does not.
 */
export function pluginOwnersOf(
  written: NextlySchemaSnapshot,
  input: PluginOwnersInput
): PluginOwners {
  const writtenTables = new Map(written.tables.map(t => [t.name, t]));
  const owners = new Map<string, Map<string, ContributedElements>>();
  for (const element of [
    ...contributedByPlugins(input.tables),
    ...departedOf(input).map(each => ({
      table: each.table,
      plugin: each.ownerId,
      kind: each.kind,
      name: each.name,
    })),
  ]) {
    if (!holds(writtenTables.get(element.table), element.kind, element.name)) {
      continue;
    }
    const byPlugin =
      owners.get(element.table) ?? new Map<string, ContributedElements>();
    owners.set(element.table, byPlugin);
    const elements = byPlugin.get(element.plugin) ?? noElements();
    byPlugin.set(element.plugin, elements);
    const names = elements[KEY[element.kind]];
    if (!names.includes(element.name)) names.push(element.name);
  }
  // `Object.fromEntries` defines each name as an entry of its own, so a table or plugin named
  // `__proto__` never becomes the record's prototype.
  return Object.fromEntries(
    [...owners].map(([table, byPlugin]) => [
      table,
      Object.fromEntries(byPlugin),
    ])
  );
}
