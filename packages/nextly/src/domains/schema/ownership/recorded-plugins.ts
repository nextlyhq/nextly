/**
 * Which plugins a database records, and which of them the configuration no
 * longer lists.
 *
 * A plugin taken out of the configuration by any road keeps its tables, its
 * collections, Singles and field groups, the columns it added to other
 * owners' tables and its settings. Nothing then names it in the code, so the
 * database's own records are what say it was there. Three records can, and
 * they are read in this order:
 *
 * 1. its lifecycle record (`plugin-lifecycle-state.ts`): `installed`. Any
 *    other recorded state decides the question the other way: an uninstall,
 *    finished or not, or a removal already recorded, is not a plugin to
 *    record again;
 * 2. with no lifecycle record, an active owner row naming it: a table or an
 *    element its modules or the push made, on a site set up before lifecycle
 *    records were written;
 * 3. with neither, a registry row recorded for it (`plugin:<name>`): a
 *    collection, Single or field group it contributed, on a site where it
 *    owns no table and was never installed by the command.
 *
 * One definition, so `nextly migrate`, which records the plugins the
 * configuration no longer lists, and every reader of that record agree on
 * which plugins there were.
 *
 * @module domains/schema/ownership/recorded-plugins
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { SCHEMA_OWNERS_TABLE } from "../../../schemas/schema-owners";
import { pluginOfSource } from "../../dynamic-collections/services/removed-from-code";
import { SchemaEventsRepository } from "../events/schema-events-repository";
import { readRegistryEntityRows } from "../migrate/entity-coverage";
import { introspectTableNames } from "../pipeline/diff/introspect-live";

import type { OwnerRecord } from "./owner-registry";
import {
  readPluginLifecycle,
  recordPluginLifecycle,
  type PluginLifecycleRecord,
} from "./plugin-lifecycle-state";
import {
  SchemaOwnersRepository,
  schemaOwnersTableExists,
} from "./schema-owners-repository";

/** Which record says the database holds a plugin (see the module note). */
export type RecordedBy = "lifecycle" | "owner-rows" | "registry-rows";

/** What `recordedPlugins` reads. */
export interface RecordedPluginSources {
  /** Each plugin's lifecycle record (`readPluginLifecycle`). */
  lifecycle: ReadonlyMap<string, PluginLifecycleRecord>;
  /** Every owner row, tables and elements alike. */
  owners: readonly Pick<OwnerRecord, "ownerKind" | "ownerId" | "state">[];
  /** The `source` of every registry row: collections, Singles and field groups. */
  registrySources: readonly unknown[];
}

/**
 * Every plugin the database records as present, by name, with the record
 * that says so, in the module note's order.
 */
export function recordedPlugins(
  sources: RecordedPluginSources
): Map<string, RecordedBy> {
  const recorded = new Map<string, RecordedBy>();
  for (const [name, record] of sources.lifecycle) {
    if (record.state === "installed") recorded.set(name, "lifecycle");
  }
  // A lifecycle record decides, whatever it says: the rows an uninstall or a
  // removal leaves behind say nothing more about the plugin.
  const undecided = (name: string) =>
    !sources.lifecycle.has(name) && !recorded.has(name);
  for (const row of sources.owners) {
    if (row.ownerKind !== "plugin" || row.state !== "active") continue;
    if (undecided(row.ownerId)) recorded.set(row.ownerId, "owner-rows");
  }
  for (const source of sources.registrySources) {
    const name =
      typeof source === "string" ? pluginOfSource(source) : undefined;
    if (name !== undefined && name.length > 0 && undecided(name)) {
      recorded.set(name, "registry-rows");
    }
  }
  return recorded;
}

/**
 * The recorded plugins the configuration no longer lists, by name, in a
 * stable order. `configured` is every plugin the configuration lists, a
 * disabled one included: its schema stays.
 */
export function pluginsRemovedFromCode(
  recorded: ReadonlyMap<string, RecordedBy>,
  configured: ReadonlySet<string>
): string[] {
  return [...recorded.keys()].filter(name => !configured.has(name)).sort();
}

/**
 * Every plugin taken out of the configuration whose data the database keeps, by name: each
 * recorded removed from code (`removed-from-code`), and each the database records as present
 * (`recordedPlugins`) that `configured` no longer lists, which no `nextly migrate` has recorded
 * yet, as on a site without migration files. An uninstalled plugin is not among them: its own
 * uninstall decided what became of its data.
 */
export function departedPlugins(
  sources: RecordedPluginSources,
  configured: ReadonlySet<string>
): Set<string> {
  const out = new Set(
    pluginsRemovedFromCode(recordedPlugins(sources), configured)
  );
  for (const [name, record] of sources.lifecycle) {
    if (record.state === "removed-from-code" && !configured.has(name)) {
      out.add(name);
    }
  }
  return out;
}

/** The parts of an adapter the database reads below need. */
export interface RecordedPluginsAdapter {
  getDrizzle<T = unknown>(): T;
  listTables(): Promise<string[]>;
}

/** The ledger table the lifecycle records are kept in. */
const LIFECYCLE_RECORDS_TABLE = "nextly_schema_events";

/**
 * The three records, read from the database. `undefined` where one that is
 * there cannot be read: a record left unread could be the one that names a
 * plugin, so nothing is decided from the others alone. A database without
 * the ledger, the owner registry or a registry holds none of that record.
 */
async function readRecordedPluginSources(
  adapter: RecordedPluginsAdapter,
  dialect: SupportedDialect
): Promise<RecordedPluginSources | undefined> {
  const db = adapter.getDrizzle();
  try {
    const tables = new Set(await adapter.listTables());
    const owners = (await schemaOwnersTableExists(adapter))
      ? await new SchemaOwnersRepository(db, dialect).read()
      : [];
    const lifecycle = await readPluginLifecycle(
      tables.has(LIFECYCLE_RECORDS_TABLE)
        ? new SchemaEventsRepository(db, dialect)
        : { listPluginLifecycle: () => Promise.resolve([]) },
      owners
    );
    const registry = await readRegistryEntityRows(db, dialect);
    if (registry === undefined) return undefined;
    return {
      lifecycle,
      owners,
      registrySources: registry.map(row => row.source),
    };
  } catch {
    return undefined;
  }
}

/**
 * Records "removed from code, data kept" for every plugin the database
 * records that `configured` no longer lists, and returns their names. Writes
 * only the lifecycle record: the plugin's tables, rows, owner rows,
 * permissions and settings are left exactly as they are. A plugin already
 * recorded that way, or uninstalled, is not recorded again. Nothing is
 * written where the records cannot be read.
 *
 * Called by `nextly migrate` under its lock, so no install or uninstall
 * changes a plugin's record between this read and the write.
 */
export async function recordPluginsRemovedFromCode(args: {
  adapter: RecordedPluginsAdapter;
  dialect: SupportedDialect;
  configured: ReadonlySet<string>;
}): Promise<string[]> {
  const sources = await readRecordedPluginSources(args.adapter, args.dialect);
  if (sources === undefined) return [];
  const removed = pluginsRemovedFromCode(
    recordedPlugins(sources),
    args.configured
  );
  if (removed.length === 0) return [];
  const events = new SchemaEventsRepository(
    args.adapter.getDrizzle(),
    args.dialect
  );
  for (const name of removed) {
    await recordPluginLifecycle(events, name, { state: "removed-from-code" });
  }
  return removed;
}

/**
 * The departed plugins (`departedPlugins`), read from the database. `undefined` where the records
 * cannot be read, so a caller keeps every plugin's data rather than take none for departed.
 */
export async function readDepartedPlugins(args: {
  adapter: RecordedPluginsAdapter;
  dialect: SupportedDialect;
  configured: ReadonlySet<string>;
}): Promise<Set<string> | undefined> {
  const sources = await readRecordedPluginSources(args.adapter, args.dialect);
  return sources === undefined
    ? undefined
    : departedPlugins(sources, args.configured);
}

/**
 * The plugins whose lifecycle record says a full uninstall finished (`uninstalled`), by name, read
 * from the database. `undefined` where the records cannot be read.
 */
export async function readUninstalledPlugins(args: {
  adapter: RecordedPluginsAdapter;
  dialect: SupportedDialect;
}): Promise<Set<string> | undefined> {
  const sources = await readRecordedPluginSources(args.adapter, args.dialect);
  if (sources === undefined) return undefined;
  const out = new Set<string>();
  for (const [name, record] of sources.lifecycle) {
    if (record.state === "uninstalled") out.add(name);
  }
  return out;
}

/** An element an owner row records on another owner's table, for a plugin no longer listed. */
export interface KeptPluginElement {
  table: string;
  elementKind: "column" | "index" | "fk" | "check";
  elementName: string;
}

/**
 * The elements the owner rows record for plugins `configured` no longer lists, on tables another
 * owner declares: what a plugin taken out of the config added there, which no road drops. Read on
 * the caller's connection. A database without the owner registry records none; one whose registry
 * is there and cannot be read refuses, never read as recording none.
 */
export async function readKeptPluginElements(
  db: unknown,
  dialect: SupportedDialect,
  configured: ReadonlySet<string>
): Promise<KeptPluginElement[]> {
  const present = await introspectTableNames(db, dialect, [
    SCHEMA_OWNERS_TABLE,
  ]);
  if (present.length === 0) return [];
  const rows = await new SchemaOwnersRepository(db, dialect).read();
  return rows.flatMap(row => {
    const kind = row.elementKind ?? "table";
    if (kind === "table" || row.ownerKind !== "plugin") return [];
    if (row.state !== "active" || configured.has(row.ownerId)) return [];
    return [
      {
        table: row.tableName,
        elementKind: kind,
        elementName: row.elementName ?? "",
      },
    ];
  });
}
