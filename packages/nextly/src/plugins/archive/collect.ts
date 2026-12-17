/**
 * Collecting the plugins' `contributes.archive` declarations, checked against
 * what each plugin really has, into what an archive's writer and reader need.
 *
 * What a plugin has comes from the running extension schema: its own tables,
 * with each column's key, SQL name and kind, and the columns it added to
 * core's tables. Checking a declaration against that, rather than trusting
 * it, is what turns a misspelt table or column into a refusal naming the
 * plugin, instead of an archive that quietly lacks the data.
 *
 * Every table a plugin owns ends up in exactly one place: archived through
 * its hook, declared derived, or listed as not included. The last is the
 * plugin with no hook, the plugin turned off (whose code core cannot call),
 * and the table a hook leaves out.
 *
 * Pure: it reads only what it is given.
 *
 * @module plugins/archive/collect
 */

import type { PluginReferenceShape } from "../../domains/data/references/plugin-reference-shapes";
import type {
  EntityLabels,
  RowLabel,
} from "../../domains/data/secrets/core-labels";
import type { DataLabel } from "../../domains/data/secrets/labels";
import type {
  ContributedColumn,
  OtherTable,
} from "../../domains/data/secrets/outgoing-filter";
import type { ExtensionSchema } from "../../domains/schema/extension/build-extension-schema";
import { EXTENDABLE_CORE_TABLES } from "../../domains/schema/extension/extension-columns";
import type { ExtensionTable } from "../../domains/schema/extension/types";
import type { PluginDefinition } from "../plugin-context";
import { resolvePluginSelf } from "../self";

import {
  checkLabels,
  checkRowRule,
  collectEntities,
  collectSettingsLabels,
  refuse,
  tableLabels,
  type CollectedEntities,
  type DeclaredReferenceShape,
} from "./labels";
import type { PluginArchiveDeclaration, PluginArchiveTable } from "./types";

/** What of the running extension schema the collection reads. */
export type ArchiveSchema = Pick<ExtensionSchema, "tables" | "entityColumns">;

/** One of a plugin's tables an archive carries through its hook. */
export interface CollectedArchiveTable {
  /** The name the plugin declares the table with. */
  readonly name: string;
  /** Its name in the database, which the archive and the labels use. */
  readonly table: string;
  /** Each column's SQL name, by the key the table declares it with. */
  readonly columns: ReadonlyMap<string, string>;
  readonly sameSiteOnly: boolean;
  readonly declaration: PluginArchiveTable;
}

/** One plugin's archive hook, checked. */
export interface CollectedPluginArchive {
  readonly plugin: string;
  /** Its tables, in the order an import writes them. */
  readonly tables: readonly CollectedArchiveTable[];
  /**
   * Its own collections' slugs on this site, by the slug it declares them
   * with, which an app may rename.
   */
  readonly collections: Readonly<Record<string, string>>;
  /** The declaration as the plugin wrote it, for its `rebuild`. */
  readonly declaration: PluginArchiveDeclaration;
}

/**
 * The slug this site gives `slug` when it names one of the plugin's own
 * collections as the plugin declares it, else `slug` as it is: a plugin
 * names its own collections by the slugs it declares, and an app's rename
 * must not leave those references pointing nowhere.
 */
export function siteSlugOf(
  collections: Readonly<Record<string, string>>,
  slug: string
): string {
  return Object.hasOwn(collections, slug) ? collections[slug] : slug;
}

/** Why a plugin's tables are left out of an archive. */
export type NotIncludedReason =
  /** The plugin declares no archive hook. */
  | "no-archive-hook"
  /** The plugin is turned off, so its hook cannot be called. */
  | "plugin-disabled"
  /** The plugin's hook names neither these tables nor them as derived. */
  | "not-in-archive-hook";

/** A plugin's tables an archive leaves out, and why. */
export interface PluginNotIncluded {
  readonly plugin: string;
  /** The tables, by their names in the database. */
  readonly tables: readonly string[];
  readonly reason: NotIncludedReason;
}

/** Everything the plugins declared for archives, checked. */
export interface PluginArchives {
  /** Each plugin with a hook, in plugin order. */
  readonly plugins: readonly CollectedPluginArchive[];
  /** The plugins whose tables an archive leaves out, in plugin order. */
  readonly notIncluded: readonly PluginNotIncluded[];
  /** Tables plugins rebuild rather than archive, by their names in the database. */
  readonly derivedTables: ReadonlySet<string>;
  /** Collections plugins rebuild rather than archive, by their slugs on this site. */
  readonly derivedCollections: ReadonlySet<string>;
  /** Singles plugins rebuild rather than archive, by their slugs on this site. */
  readonly derivedSingles: ReadonlySet<string>;
  /**
   * The shapes of the field types plugins add, as declared: made ready for a
   * run's walk by `prepareReferenceShapes`, which calls each `prepare`.
   */
  readonly referenceShapes: ReadonlyMap<string, DeclaredReferenceShape>;
  /**
   * The walker's shapes for fields of plugins' collections and Singles that
   * hold ids though they are not relationships, by slug on this site and
   * then by field name.
   */
  readonly fieldReferences: {
    readonly collections: ReadonlyMap<
      string,
      ReadonlyMap<string, DeclaredReferenceShape>
    >;
    readonly singles: ReadonlyMap<
      string,
      ReadonlyMap<string, DeclaredReferenceShape>
    >;
  };
  /**
   * The labels the outgoing filter reads for what plugins keep, in the
   * shape its options take: `createOutgoingFilter({ dialect, profile,
   * ...archives.labels })`.
   */
  readonly labels: {
    /** Each hooked plugin's tables, by their names in the database. */
    readonly otherTables: Readonly<Record<string, OtherTable>>;
    /** Every column a plugin added to core's tables, labelled or not. */
    readonly contributedColumns: Readonly<
      Record<string, readonly ContributedColumn[]>
    >;
    /** The collections and Singles plugins label, by slug on this site. */
    readonly entities: {
      readonly collections: Readonly<Record<string, EntityLabels>>;
      readonly singles: Readonly<Record<string, EntityLabels>>;
    };
    /** Each plugin's settings keys' labels, for the plugins that give any. */
    readonly pluginSettings: Readonly<
      Record<string, Readonly<Record<string, RowLabel>>>
    >;
  };
}

/**
 * A site where nothing declares a schema of its own has no extension schema
 * at all; for an archive that is one with no tables and no added columns.
 */
const NO_SCHEMA: ArchiveSchema = { tables: [], entityColumns: new Map() };

/** Column kinds whose values each site counts on its own. */
const NUMBER_ID_KINDS: ReadonlySet<string> = new Set([
  "serial",
  "integer",
  "bigint",
  "smallint",
]);

/** The labels that leave in an export, which a natural key must have. */
const EXPORTED_LABELS: ReadonlySet<DataLabel> = new Set([
  "content",
  "settings",
]);

/** The tables `plugin` owns in the running schema, by declared name. */
function ownTables(
  schema: ArchiveSchema,
  plugin: string
): Map<string, ExtensionTable> {
  return new Map(
    schema.tables
      .filter(
        table => table.owner.kind === "plugin" && table.owner.id === plugin
      )
      .map(table => [table.authored, table])
  );
}

/** Whether `table`'s id is a number, which each site counts on its own. */
function hasNumberId(table: ExtensionTable): boolean {
  const id = table.columns.find(column => column.primaryKey === true);
  return id !== undefined && NUMBER_ID_KINDS.has(id.kind);
}

/**
 * Refuse a natural key that is empty, or that names a column never leaving
 * in an export: an import on another site could not match by it.
 */
function checkNaturalKey(
  plugin: string,
  name: string,
  declared: PluginArchiveTable,
  key: readonly string[]
): void {
  if (key.length === 0) {
    refuse(
      plugin,
      "archive-table-key-empty",
      `table "${name}" declares an empty natural key.`,
      { table: name }
    );
  }
  for (const column of key) {
    const label = declared.labels[column];
    if (label === undefined || !EXPORTED_LABELS.has(label)) {
      refuse(
        plugin,
        "archive-table-key-not-exported",
        `table "${name}" matches rows by "${column}", which must be a column labelled content or settings, so it travels in an export.`,
        { table: name, column }
      );
    }
  }
}

/**
 * Refuse a table whose rows cannot be matched across sites as declared: a
 * number id with neither a natural key nor `sameSiteOnly`, both at once, or
 * a natural key an import could not match by.
 */
function checkMatching(
  plugin: string,
  name: string,
  table: ExtensionTable,
  declared: PluginArchiveTable
): void {
  const key = declared.naturalKey;
  const sameSite = declared.sameSiteOnly === true;
  if (key !== undefined && sameSite) {
    refuse(
      plugin,
      "archive-table-key-and-same-site",
      `table "${name}" declares both a natural key and sameSiteOnly; it is one or the other.`,
      { table: name }
    );
  }
  if (key === undefined && !sameSite && hasNumberId(table)) {
    refuse(
      plugin,
      "archive-table-number-id-unmatched",
      `table "${name}" has a number id, which each site counts on its own, so it declares the natural key that matches its rows on any site, or sameSiteOnly.`,
      { table: name }
    );
  }
  if (key !== undefined) checkNaturalKey(plugin, name, declared, key);
}

/** One declared table, checked against the table the plugin has. */
function collectTable(
  plugin: string,
  name: string,
  declared: PluginArchiveTable,
  own: ReadonlyMap<string, ExtensionTable>
): CollectedArchiveTable {
  const table = own.get(name);
  if (table === undefined) {
    refuse(
      plugin,
      "archive-table-unknown",
      `it names the table "${name}", which is not one of its own tables.`,
      { table: name }
    );
  }
  if (
    typeof declared.export !== "function" ||
    typeof declared.import !== "function"
  ) {
    refuse(
      plugin,
      "archive-table-without-calls",
      `table "${name}" needs both an export and an import function.`,
      { table: name }
    );
  }
  // Typed as required, but a plugin written in JavaScript can leave it out,
  // and every later read of the labels assumes an object.
  if (typeof declared.labels !== "object" || declared.labels === null) {
    refuse(
      plugin,
      "archive-table-without-labels",
      `table "${name}" needs its columns' labels.`,
      { table: name }
    );
  }
  // Rows and labels travel as plain objects, here and in the outgoing filter,
  // where a property by this name sets the prototype rather than a value:
  // such a column would be dropped without a word, so it is refused.
  const unsupported = table.columns.find(
    column => column.key === "__proto__" || column.name === "__proto__"
  );
  if (unsupported !== undefined) {
    refuse(
      plugin,
      "archive-column-name-unsupported",
      `table "${name}" has a column named "__proto__", which an archive cannot carry.`,
      { table: name }
    );
  }
  const columns = new Map(
    table.columns.map(column => [column.key, column.name])
  );
  checkLabels(
    plugin,
    `table "${name}"`,
    declared.labels,
    new Set(columns.keys())
  );
  checkRowRule(plugin, name, declared, new Set(columns.keys()));
  checkMatching(plugin, name, table, declared);
  return {
    name,
    table: table.name,
    columns,
    sameSiteOnly: declared.sameSiteOnly === true,
    declaration: declared,
  };
}

/** The slugs on this site of the collections or Singles a plugin names. */
function resolvedSlugs(
  plugin: string,
  kind: "collections" | "singles",
  declared: readonly string[],
  own: Readonly<Record<string, string>>
): string[] {
  return declared.map(slug => {
    if (!Object.hasOwn(own, slug)) {
      refuse(
        plugin,
        "archive-derived-unknown-entity",
        `it declares the ${kind === "collections" ? "collection" : "Single"} "${slug}" derived, which it does not contribute.`,
        { kind, slug }
      );
    }
    return own[slug];
  });
}

/** What one plugin declares derived, as names on this site. */
interface DerivedOfPlugin {
  tables: string[];
  collections: string[];
  singles: string[];
}

function collectDerived(
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration,
  own: ReadonlyMap<string, ExtensionTable>
): DerivedOfPlugin {
  const plugin = definition.name;
  const derived = archive.derived ?? {};
  const tables = (derived.tables ?? []).map(name => {
    const table = own.get(name);
    if (table === undefined) {
      refuse(
        plugin,
        "archive-derived-unknown-table",
        `it declares the table "${name}" derived, which is not one of its own tables.`,
        { table: name }
      );
    }
    if (archive.tables !== undefined && Object.hasOwn(archive.tables, name)) {
      refuse(
        plugin,
        "archive-table-archived-and-derived",
        `table "${name}" is both archived and derived; a derived table is rebuilt, never archived.`,
        { table: name }
      );
    }
    return table.name;
  });
  const self = resolvePluginSelf(definition);
  const collections = resolvedSlugs(
    plugin,
    "collections",
    derived.collections ?? [],
    self.collections
  );
  const singles = resolvedSlugs(
    plugin,
    "singles",
    derived.singles ?? [],
    self.singles
  );
  const any = tables.length + collections.length + singles.length > 0;
  if (any && typeof archive.rebuild !== "function") {
    refuse(
      plugin,
      "archive-derived-without-rebuild",
      "it declares something derived and no rebuild function to make it again after a restore.",
      {}
    );
  }
  return { tables, collections, singles };
}

/** The reference shapes a plugin declares, for field types it adds. */
function collectReferences(
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration,
  collections: Readonly<Record<string, string>>
): Array<[string, PluginReferenceShape]> {
  const own = new Set(
    (definition.contributes?.fieldTypes ?? []).map(type => type.type)
  );
  return Object.entries(archive.references ?? {}).map(([type, shape]) => {
    if (!own.has(type)) {
      refuse(
        definition.name,
        "archive-reference-unknown-field-type",
        `it declares the references of the field type "${type}", which it does not add.`,
        { fieldType: type }
      );
    }
    if (typeof shape?.visit !== "function") {
      refuse(
        definition.name,
        "archive-reference-without-visit",
        `the references of the field type "${type}" need a visit function.`,
        { fieldType: type }
      );
    }
    return [type, withSiteSlugs(shape, collections)];
  });
}

/**
 * The shape with each reference it reports to one of the plugin's own
 * collections named as this site names it. The visit has no context to
 * resolve a renamed slug itself, and the walker looks the reference up in
 * the import's map by the site's slug.
 */
function withSiteSlugs(
  shape: PluginReferenceShape,
  collections: Readonly<Record<string, string>>
): PluginReferenceShape {
  return {
    // Its preparation, when it has one, as declared: called on the shape, so
    // one written as a class keeps its `this`.
    ...(shape.prepare === undefined
      ? {}
      : { prepare: async ctx => shape.prepare?.(ctx) }),
    visit: (value, at, lookups) =>
      shape.visit(
        value,
        reference =>
          "collection" in reference
            ? at({
                ...reference,
                collection: siteSlugOf(collections, reference.collection),
              })
            : at(reference),
        lookups
      ),
  };
}

/** The columns `plugin` added to the core table `table`, by key. */
function addedColumns(
  schema: ArchiveSchema,
  table: string,
  plugin: string
): Map<string, string> {
  return new Map(
    (schema.entityColumns.get(table) ?? [])
      .filter(
        column =>
          column.contributedBy?.kind === "plugin" &&
          column.contributedBy.id === plugin
      )
      .map(column => [column.key, column.name])
  );
}

/** Refuse labels for core columns a plugin did not add, or on a table that takes none. */
function checkColumnLabels(
  schema: ArchiveSchema,
  plugin: string,
  archive: PluginArchiveDeclaration
): void {
  for (const [table, labels] of Object.entries(archive.columns ?? {})) {
    if (!EXTENDABLE_CORE_TABLES.has(table)) {
      refuse(
        plugin,
        "archive-columns-not-a-core-table",
        `it labels columns of "${table}", which is not a core table plugins add columns to.`,
        { table }
      );
    }
    checkLabels(
      plugin,
      `the core table "${table}"`,
      labels,
      new Set(addedColumns(schema, table, plugin).keys())
    );
  }
}

/** The tables a plugin owns that its hook neither archives nor derives. */
function leftOut(
  own: ReadonlyMap<string, ExtensionTable>,
  archive: PluginArchiveDeclaration
): string[] {
  const covered = new Set([
    ...Object.keys(archive.tables ?? {}),
    ...(archive.derived?.tables ?? []),
  ]);
  return [...own.entries()]
    .filter(([name]) => !covered.has(name))
    .map(([, table]) => table.name);
}

/**
 * The label a plugin gave a column it added to a core table. Read as own
 * keys only: a column keyed like an `Object.prototype` member (`toString`)
 * must find no label, not the inherited function.
 */
function ownLabel(
  columns: PluginArchiveDeclaration["columns"],
  table: string,
  key: string
): DataLabel | undefined {
  if (columns === undefined || !Object.hasOwn(columns, table)) return undefined;
  const labels = columns[table];
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

/**
 * Every column a plugin added to a core table, labelled by its enabled
 * plugin's declaration or left unlabelled, so the outgoing filter keeps an
 * unlabelled one home and says so.
 */
function contributedColumns(
  schema: ArchiveSchema,
  plugins: readonly PluginDefinition[]
): Record<string, ContributedColumn[]> {
  const declared = new Map(
    plugins
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => [plugin.name, plugin.contributes?.archive?.columns ?? {}])
  );
  const out: Record<string, ContributedColumn[]> = {};
  for (const [table, columns] of schema.entityColumns) {
    if (!EXTENDABLE_CORE_TABLES.has(table)) continue;
    const added = columns.flatMap(column => {
      const owner = column.contributedBy;
      if (owner?.kind !== "plugin") return [];
      const label = ownLabel(declared.get(owner.id), table, column.key);
      return [
        label === undefined
          ? { name: column.name }
          : { name: column.name, label },
      ];
    });
    if (added.length > 0) out[table] = added;
  }
  return out;
}

/** One enabled plugin with a hook, checked, with what it adds to the whole. */
function collectPlugin(
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration,
  schema: ArchiveSchema,
  own: ReadonlyMap<string, ExtensionTable>
): {
  collected: CollectedPluginArchive;
  derived: DerivedOfPlugin;
  references: Array<[string, PluginReferenceShape]>;
  leftOut: string[];
} {
  const tables = Object.entries(archive.tables ?? {}).map(([name, table]) =>
    collectTable(definition.name, name, table, own)
  );
  checkColumnLabels(schema, definition.name, archive);
  const { collections } = resolvePluginSelf(definition);
  return {
    collected: {
      plugin: definition.name,
      tables,
      collections,
      declaration: archive,
    },
    derived: collectDerived(definition, archive, own),
    references: collectReferences(definition, archive, collections),
    leftOut: leftOut(own, archive),
  };
}

/** What the collection gathers across plugins, as it goes. */
interface Gathered {
  hooked: CollectedPluginArchive[];
  notIncluded: PluginNotIncluded[];
  derivedTables: Set<string>;
  derivedCollections: Set<string>;
  derivedSingles: Set<string>;
  referenceShapes: Map<string, DeclaredReferenceShape>;
  otherTables: Record<string, OtherTable>;
  collections: CollectedEntities;
  singles: CollectedEntities;
  pluginSettings: Record<string, Readonly<Record<string, RowLabel>>>;
}

/** Nothing labelled yet, of one kind of entity. */
function noEntities(): CollectedEntities {
  return { labels: {}, references: new Map() };
}

/**
 * What a plugin labels: its collections, Singles and settings keys. Read for
 * a plugin turned off too, since its data stays on the site and is archived
 * like any other, and its labels are what keep personal values in their
 * place.
 */
function addLabels(
  gathered: Gathered,
  definition: PluginDefinition,
  archive: PluginArchiveDeclaration
): void {
  const { collections } = resolvePluginSelf(definition);
  const siteSlugs = (shape: PluginReferenceShape): PluginReferenceShape =>
    withSiteSlugs(shape, collections);
  for (const kind of ["collections", "singles"] as const) {
    const each = collectEntities(definition, archive, kind, siteSlugs);
    Object.assign(gathered[kind].labels, each.labels);
    for (const [slug, fields] of each.references) {
      gathered[kind].references.set(slug, fields);
    }
  }
  const settings = collectSettingsLabels(definition, archive);
  if (settings !== undefined) {
    gathered.pluginSettings[definition.name] = settings;
  }
}

/**
 * A plugin whose hook core does not call: none declared, or the plugin is
 * turned off. Its tables, if it keeps any, are not included.
 */
function addUnhooked(
  gathered: Gathered,
  definition: PluginDefinition,
  own: ReadonlyMap<string, ExtensionTable>
): void {
  const tables = [...own.values()].map(table => table.name);
  if (tables.length === 0) return;
  gathered.notIncluded.push({
    plugin: definition.name,
    tables,
    reason:
      definition.enabled === false ? "plugin-disabled" : "no-archive-hook",
  });
}

/** A hooked plugin, checked, added to the whole. */
function addHooked(
  gathered: Gathered,
  plugin: string,
  each: ReturnType<typeof collectPlugin>
): void {
  gathered.hooked.push(each.collected);
  for (const table of each.collected.tables) {
    gathered.otherTables[table.table] = tableLabels(
      plugin,
      table.declaration,
      table.columns
    );
  }
  for (const name of each.derived.tables) gathered.derivedTables.add(name);
  for (const slug of each.derived.collections) {
    gathered.derivedCollections.add(slug);
  }
  for (const slug of each.derived.singles) gathered.derivedSingles.add(slug);
  for (const [type, shape] of each.references) {
    gathered.referenceShapes.set(type, { plugin, shape });
  }
  if (each.leftOut.length > 0) {
    gathered.notIncluded.push({
      plugin,
      tables: each.leftOut,
      reason: "not-in-archive-hook",
    });
  }
}

/**
 * Collect and check every plugin's archive declaration against the running
 * schema.
 *
 * @throws {NextlyError} `PLUGIN_RESOLUTION_ERROR`, naming the plugin, for a
 *   declaration that names a table, column, collection, Single or field type
 *   the plugin does not have, gives a value that is no label, leaves a
 *   number-id table unmatched, or declares something derived with no rebuild.
 */
export function collectPluginArchives(input: {
  readonly plugins: readonly PluginDefinition[];
  /**
   * The running extension schema: `null` where nothing declares a schema of
   * its own, which is read as one with no tables.
   */
  readonly schema: ArchiveSchema | null;
}): PluginArchives {
  const { plugins } = input;
  const schema = input.schema ?? NO_SCHEMA;
  const gathered: Gathered = {
    hooked: [],
    notIncluded: [],
    derivedTables: new Set(),
    derivedCollections: new Set(),
    derivedSingles: new Set(),
    referenceShapes: new Map(),
    otherTables: {},
    collections: noEntities(),
    singles: noEntities(),
    // Keyed by plugin name, which anyone may choose: without a prototype, a
    // plugin named `__proto__` is an own key like any other, so the filter
    // finds its labels.
    pluginSettings: Object.create(null) as Gathered["pluginSettings"],
  };
  for (const definition of plugins) {
    const own = ownTables(schema, definition.name);
    const archive = definition.contributes?.archive;
    if (archive !== undefined) addLabels(gathered, definition, archive);
    // A turned-off plugin's code is never called, so its hook is not read.
    if (definition.enabled === false || archive === undefined) {
      addUnhooked(gathered, definition, own);
      continue;
    }
    addHooked(
      gathered,
      definition.name,
      collectPlugin(definition, archive, schema, own)
    );
  }
  const { hooked, otherTables, collections, singles, pluginSettings, ...rest } =
    gathered;
  return {
    plugins: hooked,
    ...rest,
    fieldReferences: {
      collections: collections.references,
      singles: singles.references,
    },
    labels: {
      otherTables,
      contributedColumns: contributedColumns(schema, plugins),
      entities: { collections: collections.labels, singles: singles.labels },
      pluginSettings,
    },
  };
}
