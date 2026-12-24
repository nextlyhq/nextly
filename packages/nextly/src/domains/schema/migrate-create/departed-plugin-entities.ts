/**
 * A plugin taken out of the configuration keeps its collections, Singles and field groups, and its
 * permissions, on every road that writes or checks an app migration.
 *
 * A plugin's entities are declared in the configuration like the app's own, so once the plugin is
 * gone they read as entities the app removed, and `migrate:create` would write the migration that
 * drops their tables, while `nextly migrate` and `migrate:check` refused the configuration as ahead
 * of its migrations until one was written. Nothing chose that drop. So each entity the newest
 * snapshot records for a plugin the configuration no longer lists is carried forward, exactly as
 * that snapshot records it: the next migration describes it unchanged, plans nothing against its
 * tables, and the comparison finds no difference. The plugin's own permissions are carried the
 * same way. Dropping a removed plugin's data is a choice made by its own command, never a side
 * effect of the app's migrations.
 *
 * Which plugin an entity belongs to is read from the snapshot (`RecordedEntitySettings.plugin`,
 * recorded by every run from now on), or, for a snapshot written before it was, from the
 * database's registry rows (`plugin:<name>`) where the caller can read them. With neither, the
 * entity cannot be told from the app's own and is treated as before.
 *
 * @module domains/schema/migrate-create/departed-plugin-entities
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { pluginOfSource } from "../../dynamic-collections/services/removed-from-code";
import { resolveSingleTableName } from "../../singles/services/resolve-single-table-name";
import { readRegistryEntityRows } from "../migrate/entity-coverage";
import { pluginEntitySources } from "../migrate/plugin/plugin-collection-sources";
import type { TableSpec } from "../pipeline/diff/types";
import {
  resolveCollectionTableName,
  resolveComponentTableName,
} from "../utils/resolve-table-name";

import { toMinimalEntities } from "./config-entities";
import type {
  OwnerPermissions,
  PermissionRecord,
} from "./declared-permissions";
import type {
  EntitySettingsRecord,
  RecordedEntitySettings,
  SettingsEntityKind,
} from "./entity-settings";
import type { MinimalConfigEntity } from "./generate";
import { loadLatestSnapshot } from "./snapshot-io";

/** The entities a migration is generated from, by kind, as `appMigrationInputs` holds them. */
export interface EntitiesByKind {
  collections: MinimalConfigEntity[];
  singles: MinimalConfigEntity[];
  components: MinimalConfigEntity[];
}

/** The entities the configuration declares, by kind, as far as `departedPluginEntities` reads them: their slugs. */
export type DeclaredSlugs = {
  [K in keyof EntitiesByKind]: readonly Pick<MinimalConfigEntity, "slug">[];
};

/** Which plugin each entity the database records belongs to, keyed `kind:slug`. */
export type EntityProvenance = ReadonlyMap<string, string>;

/** What a departed plugin keeps on the app's migrations. */
export interface DepartedPluginEntities extends EntitiesByKind {
  /** Each departed plugin's own permissions, as the newest snapshot records them. */
  permissions: Record<string, OwnerPermissions>;
}

/** The key `EntityProvenance` is read by. */
function provenanceKey(kind: SettingsEntityKind, slug: string): string {
  return `${kind}:${slug}`;
}

/** Where each kind sits in the entity lists and in a snapshot's record. */
const KINDS = [
  {
    kind: "collection",
    list: "collections",
    record: "collections",
    table: (e: { slug: string; dbName?: string }) =>
      resolveCollectionTableName(e.slug, e.dbName),
  },
  {
    kind: "single",
    list: "singles",
    record: "singles",
    table: (e: { slug: string; dbName?: string }) =>
      resolveSingleTableName({ slug: e.slug, dbName: e.dbName }),
  },
  {
    kind: "fieldGroup",
    list: "components",
    record: "fieldGroups",
    table: (e: { slug: string }) => resolveComponentTableName(e.slug),
  },
] as const;

/**
 * `entities` with each code-first entity a configured plugin contributes marked with that plugin
 * (`RecordedEntitySettings.plugin`), by the rule every registry writer takes a plugin entity's
 * origin by (`pluginEntitySources`), so the snapshot records whose it is.
 */
export function withPluginProvenance<T extends EntitiesByKind>(
  entities: T,
  plugins: Parameters<typeof pluginEntitySources>[0]
): T {
  const sources = pluginEntitySources(plugins);
  const bySlug = {
    collections: sources.collections,
    singles: sources.singles,
    components: sources.fieldGroups,
  } as const;
  const mark = (
    list: readonly MinimalConfigEntity[],
    owners: ReadonlyMap<string, string>
  ): MinimalConfigEntity[] =>
    list.map(entity => {
      const plugin = pluginOfSource(owners.get(entity.slug));
      if (plugin === undefined || entity.settings?.source !== "code") {
        return entity;
      }
      return { ...entity, settings: { ...entity.settings, plugin } };
    });
  return {
    ...entities,
    collections: mark(entities.collections, bySlug.collections),
    singles: mark(entities.singles, bySlug.singles),
    components: mark(entities.components, bySlug.components),
  };
}

/**
 * The entities and permissions the newest snapshot records for plugins `configured` no longer
 * lists, to generate and compare beside the configuration's own. An entity `declared` holds under
 * its kind and slug is the configuration's, and is never carried. `fromDatabase` is asked only
 * where a recorded entity the configuration no longer declares carries no provenance of its own.
 * Each carried entity's table is attached as recorded afterwards (`withRecordedTables`), once its
 * field groups are under the names the site keeps them under.
 */
export async function departedPluginEntities(args: {
  recorded: EntitySettingsRecord | undefined;
  permissions: PermissionRecord | undefined;
  declared: DeclaredSlugs;
  configured: ReadonlySet<string>;
  fromDatabase?: () => Promise<EntityProvenance | undefined>;
}): Promise<DepartedPluginEntities> {
  // Built with `Object.fromEntries`, which defines each name as an entry of its own: assigning
  // into a plain object would set its prototype for a plugin named `__proto__`.
  const out: DepartedPluginEntities = {
    collections: [],
    singles: [],
    components: [],
    permissions: Object.fromEntries(
      Object.entries(args.permissions?.plugins ?? {}).filter(
        ([plugin]) => !args.configured.has(plugin)
      )
    ),
  };
  const candidates = KINDS.flatMap(kind => {
    const declared = new Set(args.declared[kind.list].map(e => e.slug));
    return Object.entries(args.recorded?.[kind.record] ?? {})
      .filter(([slug, entry]) => entry.source === "code" && !declared.has(slug))
      .map(([slug, entry]) => ({ kind, slug, entry }));
  });
  if (candidates.length === 0) return out;
  const database = candidates.some(({ entry }) => entry.plugin === undefined)
    ? await args.fromDatabase?.()
    : undefined;
  for (const { kind, slug, entry } of candidates) {
    const plugin =
      entry.plugin ?? database?.get(provenanceKey(kind.kind, slug));
    if (plugin === undefined || args.configured.has(plugin)) continue;
    out[kind.list].push(carried(entry, kind.table, plugin));
  }
  return out;
}

/**
 * The collections the app's migration history carries for plugins `configured` no longer lists, by
 * slug, each with its plugin: those `departedPluginEntities` carries from the newest snapshot in
 * `metaDir`, the question `migrate:create` and `migrate:check` ask. Every later migration describes
 * them whatever the plugin's lifecycle state, so their tables are part of the history. `undefined`
 * where the folder holds no snapshot, as on a site that keeps no migration files.
 */
export async function collectionsCarriedForPlugins(args: {
  metaDir: string;
  declared: DeclaredSlugs;
  configured: ReadonlySet<string>;
  fromDatabase?: () => Promise<EntityProvenance | undefined>;
}): Promise<Map<string, string> | undefined> {
  const latest = await loadLatestSnapshot(args.metaDir);
  if (latest === null) return undefined;
  const departed = await departedPluginEntities({
    recorded: latest.data.entities,
    permissions: undefined,
    declared: args.declared,
    configured: args.configured,
    ...(args.fromDatabase === undefined
      ? {}
      : { fromDatabase: args.fromDatabase }),
  });
  const carried = new Map<string, string>();
  for (const collection of departed.collections) {
    const plugin = collection.settings?.plugin;
    if (plugin !== undefined) carried.set(collection.slug, plugin);
  }
  return carried;
}

/**
 * The entity as its record declares it, reduced as the configuration's own are
 * (`toMinimalEntities`), with its record kept whole and naming its plugin.
 */
function carried(
  entry: RecordedEntitySettings,
  table: (e: { slug: string; dbName?: string }) => string,
  plugin: string
): MinimalConfigEntity {
  const [entity] = toMinimalEntities([entry.settings], table);
  return { ...entity, settings: { ...entry, plugin } };
}

/**
 * `entities` with each one's table as `tables` records it (`MinimalConfigEntity.recordedTable`),
 * where they record one of its name. The whole table is the departed plugin's: what its hooks and
 * the app's added there, and its own field types' storage, are described as recorded. Asked once
 * each field group is under the name the site keeps it under (`withFieldGroupTables`), since the
 * snapshot records the table by that name: a group on the current names is `fg_<slug>` there,
 * not the `comp_<slug>` its slug derives.
 */
export function withRecordedTables<T extends EntitiesByKind>(
  entities: T,
  tables: readonly TableSpec[] | undefined
): T {
  if (tables === undefined || tables.length === 0) return entities;
  const byName = new Map(tables.map(spec => [spec.name, spec]));
  const attach = (list: readonly MinimalConfigEntity[]) =>
    list.map(entity => {
      const recordedTable = byName.get(entity.tableName);
      return recordedTable === undefined
        ? entity
        : { ...entity, recordedTable };
    });
  return {
    ...entities,
    collections: attach(entities.collections),
    singles: attach(entities.singles),
    components: attach(entities.components),
  };
}

/** `record` with each departed plugin's permissions kept as the newest snapshot records them. */
export function withKeptPluginPermissions(
  record: PermissionRecord,
  kept: Record<string, OwnerPermissions>
): PermissionRecord {
  if (Object.keys(kept).length === 0) return record;
  return { ...record, plugins: { ...kept, ...record.plugins } };
}

/**
 * Which plugin each collection, Single and field group the database's registries record belongs
 * to (`plugin:<name>`), keyed as `departedPluginEntities` reads it. `undefined` where the
 * registries cannot be read: no entity is then taken for a plugin's on the database's word.
 */
export async function readEntityProvenance(
  db: unknown,
  dialect: SupportedDialect
): Promise<EntityProvenance | undefined> {
  const rows = await readRegistryEntityRows(db, dialect);
  if (rows === undefined) return undefined;
  const out = new Map<string, string>();
  for (const row of rows) {
    const plugin =
      typeof row.source === "string" ? pluginOfSource(row.source) : undefined;
    if (plugin !== undefined)
      out.set(provenanceKey(row.kind, row.slug), plugin);
  }
  return out;
}
