/**
 * `archiveTestKit`: a plugin's own tests run its archive hook through the
 * calls core makes, on a site `createTestNextly` booted with the plugin.
 *
 * A plugin package cannot reach core's archive code any other way: it is
 * bundled, and its pieces are not public. The kit is one small wrapper over
 * them rather than six of them made public: it collects the running
 * plugins' declarations, writes what an archive of the given profile would
 * hold of the plugins' data (their tables a page at a time, their
 * collections, Singles and settings rows) through the same outgoing filter,
 * imports table parts back with an ID map, rewrites an entry's references
 * with the walker, and asks for the rebuild. A test then scans the parts for
 * the secrets it seeded with `findSeededSecrets`.
 *
 * @experimental With the archive hook it tests.
 * @module plugins/archive/test-kit
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { getColumns, type Table } from "drizzle-orm";

import type { FieldConfig } from "../../collections/fields/types";
import { getInitializedPluginContext } from "../../di/register";
import { rewriteContentReferences } from "../../domains/data/references/content-references";
import type { ReferenceMap } from "../../domains/data/references/reference-map";
import type { OutgoingProfile } from "../../domains/data/secrets/labels";
import {
  createOutgoingFilter,
  type OutgoingEntity,
  type OutgoingFilter,
  type UnlabelledWarning,
} from "../../domains/data/secrets/outgoing-filter";
import type { SanitizedLocalizationConfig } from "../../domains/i18n/config/types";
import { declaredJsonReferencesOf } from "../../domains/media/usage/json-media-references";
import type { FieldGroupSchemas } from "../../domains/media/usage/media-references";
import { createPluginSettingsStore } from "../../domains/plugins/settings-store";
import { activeExtensionSchema } from "../../domains/schema/extension/active-schema";
import { NextlyError } from "../../errors/nextly-error";
import { pluginSettingsTables } from "../../schemas/plugin-settings";
import type { PluginDefinition } from "../plugin-context";
import { resolvePluginSelf } from "../self";
import type { TestNextly } from "../test-nextly";

import {
  exportPluginRows,
  importPluginRows,
  prepareReferenceShapes,
  rebuildPluginData,
  type PreparedReferences,
  type ImportedPluginRows,
  type PluginRebuildOutcome,
} from "./calls";
import {
  collectPluginArchives,
  type CollectedArchiveTable,
  type CollectedPluginArchive,
  type PluginArchives,
} from "./collect";
import type { PluginDataImported } from "./types";

/** @experimental One part of what an archive would hold of a plugin's data. */
export interface ArchivePart {
  /**
   * Where the part sits, for a scan's report: `table:<name>#<page>`, or
   * `collection:<slug>` with `@<language>` on a site with languages.
   */
  readonly where: string;
  /** The plugin it belongs to. */
  readonly plugin: string;
  readonly kind: "table" | "collection" | "single" | "settings";
  /** A table's declared name, a collection's or Single's slug, or "settings". */
  readonly name: string;
  /** Its rows, entries or settings rows, as the profile lets them leave. */
  readonly rows: readonly Record<string, unknown>[];
}

/** @experimental What `export` answers. */
export interface ArchiveTestExport {
  readonly parts: readonly ArchivePart[];
  /** What stayed home for want of a label. */
  readonly warnings: readonly UnlabelledWarning[];
}

/** The ids one plugin's rows have here, by declared table, then old id as text. */
type TableIds = ReadonlyMap<string, ReadonlyMap<string, string | number>>;

/** @experimental What `importTables` answers. */
export interface ArchiveTestImport {
  /**
   * The ids each table's rows have here, by plugin and then by declared
   * table name: a table's name is its plugin's own, so two plugins may each
   * have one of the same name.
   */
  readonly ids: ReadonlyMap<string, TableIds>;
  /** Tables left out, as restoring only onto their own site. */
  readonly skipped: readonly {
    readonly plugin: string;
    readonly table: string;
  }[];
}

/** @experimental The kit `archiveTestKit` hands a test. */
export interface ArchiveTestKit {
  /** The running plugins' archive declarations, collected and checked. */
  readonly archives: PluginArchives;
  /**
   * What an archive of `profile` would hold of the plugins' data: each
   * hooked plugin's tables, `limit` rows a page; each plugin's collections
   * and Singles that are not derived; and its settings rows.
   */
  export(
    profile: OutgoingProfile,
    options?: { limit?: number }
  ): Promise<ArchiveTestExport>;
  /**
   * Hand the table parts to their plugins' imports, in order, one batch a
   * part, with `references` for entries' and media's new ids and addresses.
   */
  importTables(
    parts: readonly ArchivePart[],
    options: { sameSite: boolean; references?: ReferenceMap }
  ): Promise<ArchiveTestImport>;
  /**
   * An entry's values with its references rewritten by `map`, as an import's
   * second pass does. The plugins' reference shapes are made ready once, at
   * the first call, as a run makes them ready once.
   */
  rewriteEntry(
    entity: OutgoingEntity,
    values: Record<string, unknown>,
    map: ReferenceMap
  ): Promise<Record<string, unknown>>;
  /** Ask each plugin to rebuild, as an import or restore ends. */
  rebuild(imported: PluginDataImported): Promise<PluginRebuildOutcome>;
}

/** The longest list one read of entries asks for. */
const ENTRY_PAGE = 100;

/** The site the kit reads: its plugins, and its database through the adapter. */
interface Site {
  readonly plugins: readonly PluginDefinition[];
  readonly adapter: DrizzleAdapter;
  readonly localization: SanitizedLocalizationConfig | undefined;
}

function siteOf(t: TestNextly): Site {
  const config = t.getService("config");
  return {
    plugins: config.plugins ?? [],
    adapter: t.getService("adapter"),
    localization: config.localization,
  };
}

/** Each page of each hooked plugin's tables, in import order. */
async function tableParts(
  archives: PluginArchives,
  filter: OutgoingFilter,
  limit: number
): Promise<ArchivePart[]> {
  const parts: ArchivePart[] = [];
  for (const archive of archives.plugins) {
    for (const table of archive.tables) {
      let cursor: Awaited<ReturnType<typeof exportPluginRows>>["cursor"] = null;
      let page = 0;
      do {
        const answer = await exportPluginRows({
          archive,
          table,
          page: { cursor, limit },
          contextOf: getInitializedPluginContext,
          filter,
        });
        parts.push({
          where: `table:${table.name}#${String(page)}`,
          plugin: archive.plugin,
          kind: "table",
          name: table.name,
          rows: answer.rows,
        });
        cursor = answer.cursor;
        page += 1;
      } while (cursor !== null);
    }
  }
  return parts;
}

/**
 * How the kit reads an entity: in every lifecycle state, drafts included, as
 * an archive carries them; and on a site with languages, in one language at a
 * time with no fallback, so a value stored only in another language is read
 * in that language rather than missed.
 */
function readOf(locale: string | undefined) {
  return {
    depth: 0,
    status: "all" as const,
    ...(locale === undefined ? {} : { locale, fallbackLocale: false as const }),
  };
}

/** Every entry of one collection in one language, through the filter. */
async function collectionRows(
  t: TestNextly,
  filter: OutgoingFilter,
  slug: string,
  locale: string | undefined
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let page = 1; ; page += 1) {
    const found = await t.nextly.find({
      collection: slug,
      limit: ENTRY_PAGE,
      page,
      ...readOf(locale),
    });
    for (const item of found.items) {
      const kept = filter.entry({ kind: "collection", slug }, item);
      if (kept !== null) rows.push(kept);
    }
    if (found.items.length < ENTRY_PAGE) return rows;
  }
}

/** A Single's values in one language, through the filter, as a list of none or one. */
async function singleRows(
  t: TestNextly,
  filter: OutgoingFilter,
  slug: string,
  locale: string | undefined
): Promise<Record<string, unknown>[]> {
  // Asked not to create one: a Single nothing was written to is archived as
  // nothing, and reading it for an archive writes nothing either.
  const values = await t.nextly.findSingle({
    slug,
    createIfMissing: false,
    ...readOf(locale),
  });
  const kept =
    values === null ? null : filter.entry({ kind: "single", slug }, values);
  return kept === null ? [] : [kept];
}

/** A plugin's collections and Singles that are not derived. */
function entitiesOf(
  plugin: PluginDefinition,
  archives: PluginArchives
): OutgoingEntity[] {
  const self = resolvePluginSelf(plugin);
  return [
    ...Object.values(self.collections)
      .filter(slug => !archives.derivedCollections.has(slug))
      .map(slug => ({ kind: "collection" as const, slug })),
    ...Object.values(self.singles)
      .filter(slug => !archives.derivedSingles.has(slug))
      .map(slug => ({ kind: "single" as const, slug })),
  ];
}

/** The languages entries are read in: each the site has, or none named. */
function languagesOf(site: Site): readonly (string | undefined)[] {
  const codes = site.localization?.locales.map(locale => locale.code) ?? [];
  return codes.length === 0 ? [undefined] : codes;
}

/**
 * Each plugin's collections and Singles that are not derived, through the
 * filter, a part for each language the site has.
 */
async function entityParts(
  t: TestNextly,
  site: Site,
  archives: PluginArchives,
  filter: OutgoingFilter
): Promise<ArchivePart[]> {
  const parts: ArchivePart[] = [];
  for (const plugin of site.plugins) {
    for (const { kind, slug } of entitiesOf(plugin, archives)) {
      for (const locale of languagesOf(site)) {
        parts.push({
          where: `${kind}:${slug}${locale === undefined ? "" : `@${locale}`}`,
          plugin: plugin.name,
          kind,
          name: slug,
          rows:
            kind === "collection"
              ? await collectionRows(t, filter, slug, locale)
              : await singleRows(t, filter, slug, locale),
        });
      }
    }
  }
  return parts;
}

/** Each plugin's settings rows, under their column names, through the filter. */
async function settingsParts(
  site: Site,
  filter: OutgoingFilter
): Promise<ArchivePart[]> {
  const { dialect } = site.adapter;
  const table = pluginSettingsTables(dialect).nextlyPluginSettings as Table;
  // The column names come from the table itself, so the rows reach the
  // filter as an archive carries them.
  const names = Object.entries(getColumns(table)).map(
    ([key, column]) => [key, column.name] as const
  );
  const store = createPluginSettingsStore(site.adapter.getDrizzle(), dialect);
  const parts: ArchivePart[] = [];
  for (const plugin of site.plugins) {
    const stored = await store.read(plugin.name);
    const rows = stored.map(row =>
      Object.fromEntries(
        names.map(([key, name]) => [
          name,
          (row as unknown as Record<string, unknown>)[key],
        ])
      )
    );
    parts.push({
      where: `settings:${plugin.name}`,
      plugin: plugin.name,
      kind: "settings",
      name: "settings",
      rows: filter.rows("nextly_plugin_settings", rows),
    });
  }
  return parts;
}

/** The fields of a collection or Single, as the running site declares them. */
function fieldsOf(t: TestNextly, entity: OutgoingEntity): FieldConfig[] {
  const config = t.getService("config");
  const entities =
    entity.kind === "collection" ? config.collections : config.singles;
  const found = (entities ?? []).find(each => each.slug === entity.slug);
  if (found === undefined) {
    // A test asking for an entity its site does not have: the test's own
    // mistake, said in the log rather than as a missing record.
    throw NextlyError.internal({
      logContext: { reason: "archive-kit-unknown-entity", ...entity },
    });
  }
  return found.fields;
}

/** The hooked table a table part names, with its plugin's archive. */
function hookedTable(
  archives: PluginArchives,
  part: ArchivePart
):
  | { archive: CollectedPluginArchive; table: CollectedArchiveTable }
  | undefined {
  if (part.kind !== "table") return undefined;
  const archive = archives.plugins.find(each => each.plugin === part.plugin);
  const table = archive?.tables.find(each => each.name === part.name);
  return archive === undefined || table === undefined
    ? undefined
    : { archive, table };
}

/** Add what an import reported to its table's map, by the old id as text. */
function addIds(
  rows: Map<string, Map<string, string | number>>,
  table: string,
  reported: ImportedPluginRows["ids"]
): void {
  const own = rows.get(table) ?? new Map<string, string | number>();
  for (const [from, to] of reported) own.set(String(from), to);
  rows.set(table, own);
}

/**
 * The site's field groups by slug, from its registry, so a field group
 * instance in an entry is walked by its group's fields, as the rewrite of a
 * site's stored content walks it.
 */
async function fieldGroupSchemasOf(t: TestNextly): Promise<FieldGroupSchemas> {
  const groups = await t
    .getService("fieldGroupRegistryService")
    .getAllComponents();
  return new Map(
    groups.map(group => [group.slug, { fields: [...group.fields] }])
  );
}

/**
 * @experimental The archive kit over a site `createTestNextly` booted with
 * the plugins under test. Collects their declarations once.
 */
export function archiveTestKit(t: TestNextly): ArchiveTestKit {
  const site = siteOf(t);
  // A site whose plugins keep no tables has no extension schema, which the
  // collection reads as an empty one. A site that never booted has no config
  // service, and reading it above has already refused.
  const archives = collectPluginArchives({
    plugins: site.plugins,
    schema: activeExtensionSchema(),
  });
  let prepared: Promise<PreparedReferences> | undefined;
  return {
    archives,
    async export(profile, options = {}) {
      const filter = createOutgoingFilter({
        dialect: site.adapter.dialect,
        profile,
        ...archives.labels,
      });
      const parts = [
        ...(await tableParts(archives, filter, options.limit ?? 100)),
        ...(await entityParts(t, site, archives, filter)),
        ...(await settingsParts(site, filter)),
      ];
      return { parts, warnings: filter.warnings() };
    },
    async importTables(parts, options) {
      // Each plugin's own maps, handed only to its own imports, as a run
      // hands a plugin the ids of its own rows.
      const ids = new Map<string, Map<string, Map<string, string | number>>>();
      const skipped = new Map<string, { plugin: string; table: string }>();
      for (const part of parts) {
        const found = hookedTable(archives, part);
        if (found === undefined) continue;
        const { archive, table } = found;
        const rows = ids.get(archive.plugin) ?? new Map();
        ids.set(archive.plugin, rows);
        const done: ImportedPluginRows = await importPluginRows({
          archive,
          table,
          rows: part.rows,
          ids: { references: options.references ?? {}, rows },
          sameSite: options.sameSite,
          contextOf: getInitializedPluginContext,
        });
        if (!done.written) {
          const left = { plugin: archive.plugin, table: table.name };
          skipped.set(JSON.stringify(left), left);
        }
        addIds(rows, table.name, done.ids);
      }
      return { ids, skipped: [...skipped.values()] };
    },
    async rewriteEntry(entity, values, map) {
      // The kit is one run: its shapes are made ready once, for every entry.
      prepared ??= prepareReferenceShapes({
        archives,
        contextOf: getInitializedPluginContext,
      });
      const shapes = await prepared;
      const byKind =
        entity.kind === "collection"
          ? shapes.fields.collections
          : shapes.fields.singles;
      return rewriteContentReferences(fieldsOf(t, entity), values, map, {
        fieldGroupSchemas: await fieldGroupSchemasOf(t),
        // The ids its own `json` fields declare, as the stored rewrite reads.
        declaredJsonReferences: declaredJsonReferencesOf(entity),
        pluginShapes: shapes.fieldTypes,
        fieldShapes: byKind.get(entity.slug),
      });
    },
    rebuild(imported) {
      return rebuildPluginData({
        archives,
        imported,
        contextOf: getInitializedPluginContext,
      });
    },
  };
}
