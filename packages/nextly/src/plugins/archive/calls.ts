/**
 * The calls core makes to a plugin's archive hook: one page of a table's rows
 * out, one batch of them back in, and the rebuild once an import ends.
 *
 * Each call is one bounded piece of work, so a long run takes them in steps
 * and stores where it got to between them: the export's cursor and the
 * import's batch are what a step starts from. Core checks what the plugin
 * answers before using it (a row with a column the table does not have, a
 * page longer than asked, a cursor that cannot be stored or does not move),
 * and turns the plugin's column keys into the table's column names and back,
 * so an archive names columns as the database does, as it does for core's
 * own tables.
 *
 * What leaves goes through the outgoing filter the caller built for the whole
 * archive, with the plugins' labels from `collectPluginArchives`, so a
 * plugin's secret column stays home from an export like core's do.
 *
 * @module plugins/archive/calls
 */

import type { JsonValue } from "../../direct-api/types/jobs";
import {
  mappedId,
  mappedReference,
  type ReferenceMap,
} from "../../domains/data/references/reference-map";
import type { OutgoingFilter } from "../../domains/data/secrets/outgoing-filter";
import { mediaIdOfCopySource } from "../../domains/media/copies/media-copies";
import { NextlyError } from "../../errors/nextly-error";
import { jsonOnly } from "../json-round-trip";
import type { PluginContext } from "../plugin-context";

import type {
  CollectedArchiveTable,
  CollectedPluginArchive,
  PluginArchives,
} from "./collect";
import type {
  PluginArchiveIds,
  PluginArchivePage,
  PluginDataImported,
} from "./types";

/** The running context of a plugin, by name; `undefined` when it is not running. */
export type PluginContextOf = (plugin: string) => PluginContext | undefined;

/** A row id, as a table stores it. */
type RowId = string | number;

function refuse(
  plugin: string,
  table: string,
  reason: string,
  context: Record<string, unknown> = {}
): NextlyError {
  // Generic in public: the detail names the plugin's tables and columns,
  // which belong in the log of the server running the archive.
  return NextlyError.internal({
    logContext: { reason, plugin, table, ...context },
  });
}

function contextFor(
  contextOf: PluginContextOf,
  plugin: string,
  table: string
): PluginContext {
  const context = contextOf(plugin);
  if (context === undefined) {
    throw refuse(plugin, table, "archive-plugin-not-running");
  }
  return context;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One page of a table's rows, as the archive carries them. */
export interface ExportedPluginRows {
  /** The table's name in the database. */
  readonly table: string;
  /** The rows by column name, with only what may leave under the filter's profile. */
  readonly rows: Record<string, unknown>[];
  /** Where the next page starts, or `null` when this was the last. */
  readonly cursor: JsonValue | null;
}

/** The cursor as it will be stored, refusing one JSON would change. */
function storableCursor(
  plugin: string,
  table: string,
  cursor: unknown
): JsonValue | null {
  if (cursor === null) return null;
  const stored = jsonOnly({ cursor });
  if (stored === undefined || !Object.hasOwn(stored, "cursor")) {
    throw refuse(plugin, table, "archive-cursor-not-json");
  }
  return stored.cursor as JsonValue;
}

/** A row under its column names, refusing a key the table does not declare. */
function byColumnName(
  plugin: string,
  table: CollectedArchiveTable,
  row: unknown
): Record<string, unknown> {
  if (!isRecord(row)) {
    throw refuse(plugin, table.name, "archive-row-not-an-object");
  }
  const named: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const name = table.columns.get(key);
    if (name === undefined) {
      throw refuse(plugin, table.name, "archive-row-unknown-column", {
        column: key,
      });
    }
    named[name] = value;
  }
  return named;
}

/**
 * One page of `table`'s rows from its plugin's `export`, checked, under its
 * column names, and filtered to what may leave.
 */
export async function exportPluginRows(args: {
  readonly archive: CollectedPluginArchive;
  readonly table: CollectedArchiveTable;
  readonly page: PluginArchivePage;
  readonly contextOf: PluginContextOf;
  readonly filter: OutgoingFilter;
}): Promise<ExportedPluginRows> {
  const { archive, table, page } = args;
  const plugin = archive.plugin;
  if (!Number.isInteger(page.limit) || page.limit < 1) {
    throw refuse(plugin, table.name, "archive-page-limit-invalid", {
      limit: page.limit,
    });
  }
  const context = contextFor(args.contextOf, plugin, table.name);
  const answer: unknown = await table.declaration.export(context, page);
  if (!isRecord(answer) || !Array.isArray(answer.rows)) {
    throw refuse(plugin, table.name, "archive-page-not-rows");
  }
  // A page longer than asked would let one step hold a whole table.
  if (answer.rows.length > page.limit) {
    throw refuse(plugin, table.name, "archive-page-over-limit", {
      limit: page.limit,
      rows: answer.rows.length,
    });
  }
  const cursor = storableCursor(plugin, table.name, answer.cursor);
  // A cursor that does not move would ask for the same page for ever.
  if (
    cursor !== null &&
    JSON.stringify(cursor) === JSON.stringify(page.cursor)
  ) {
    throw refuse(plugin, table.name, "archive-cursor-did-not-move");
  }
  const rows: unknown[] = answer.rows;
  const named = rows.map(row => byColumnName(plugin, table, row));
  return {
    table: table.table,
    rows: args.filter.rows(table.table, named),
    cursor,
  };
}

/** The ids an import has given things so far. */
export interface PluginImportIds {
  /** What the import gave entries and media items, and media files. */
  readonly references: ReferenceMap;
  /**
   * The ids this plugin's own rows have on this site, by declared table and
   * then by the id in the archive written as text, as its `import` reported
   * them earlier in this import.
   */
  readonly rows: ReadonlyMap<string, ReadonlyMap<string, RowId>>;
}

/** The lookups `import` is handed, over the import's maps. */
function archiveIds(ids: PluginImportIds): PluginArchiveIds {
  return {
    id: (collection, id) => mappedId(ids.references, collection, id) ?? id,
    address: url => {
      // A path naming one of this site's media items by its route moves
      // with the item's id, as the walker reads such an address.
      const mediaId = mediaIdOfCopySource({ url });
      return (
        mappedReference(ids.references, {
          kind: "address",
          fieldPath: "",
          url,
          ...(mediaId === undefined ? {} : { mediaId }),
        }) ?? url
      );
    },
    row: (table, id) => ids.rows.get(table)?.get(String(id)),
  };
}

/** A row under the keys its table declares; a column it no longer has keeps its name. */
function byColumnKey(
  table: CollectedArchiveTable,
  row: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const keys = new Map(
    [...table.columns].map(([key, name]) => [name, key] as const)
  );
  return Object.fromEntries(
    Object.entries(row).map(([name, value]) => [keys.get(name) ?? name, value])
  );
}

/** The pairs `import` answered, checked. */
function reportedIds(
  plugin: string,
  table: string,
  answer: unknown
): Array<[RowId, RowId]> {
  if (answer === undefined || answer === null) return [];
  const ids = isRecord(answer) ? answer.ids : undefined;
  if (ids === undefined) return [];
  if (!Array.isArray(ids)) {
    throw refuse(plugin, table, "archive-import-ids-invalid");
  }
  const pairs: unknown[] = ids;
  return pairs.map((pair): [RowId, RowId] => {
    const [from, to]: unknown[] = Array.isArray(pair) ? pair : [];
    if (!Array.isArray(pair) || pair.length !== 2 || !isId(from) || !isId(to)) {
      throw refuse(plugin, table, "archive-import-ids-invalid");
    }
    return [from, to];
  });
}

function isId(value: unknown): value is RowId {
  return typeof value === "string" || typeof value === "number";
}

/** What one batch of an import did. */
export interface ImportedPluginRows {
  /**
   * `false` when the table restores only onto the site it came from and
   * this is another, so the batch was left out.
   */
  readonly written: boolean;
  /** The ids its rows have on this site where they differ from the archive's. */
  readonly ids: ReadonlyArray<readonly [RowId, RowId]>;
}

/**
 * Hand one batch of `table`'s archived rows, under its column keys, to its
 * plugin's `import`, with the import's ids. A table that restores only onto
 * its own site is left out on another.
 */
export async function importPluginRows(args: {
  readonly archive: CollectedPluginArchive;
  readonly table: CollectedArchiveTable;
  /** The rows as the archive holds them, by column name. */
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly ids: PluginImportIds;
  /** Whether the archive was made on this same site. */
  readonly sameSite: boolean;
  readonly contextOf: PluginContextOf;
}): Promise<ImportedPluginRows> {
  const { archive, table } = args;
  if (table.sameSiteOnly && !args.sameSite) return { written: false, ids: [] };
  const context = contextFor(args.contextOf, archive.plugin, table.name);
  const answer: unknown = await table.declaration.import(context, {
    rows: args.rows.map(row => byColumnKey(table, row)),
    ids: archiveIds(args.ids),
  });
  return {
    written: true,
    ids: reportedIds(archive.plugin, table.name, answer),
  };
}

/** How the plugins' rebuilds went. */
export interface PluginRebuildOutcome {
  readonly rebuilt: readonly string[];
  readonly failed: ReadonlyArray<{ plugin: string; reason: string }>;
}

/**
 * Ask every plugin that declares a `rebuild` to make again what it derives,
 * once, when an import or restore ends. One plugin's failure does not stop
 * the others': each is reported, for the run's result to say what is stale.
 */
export async function rebuildPluginData(args: {
  readonly archives: PluginArchives;
  readonly imported: PluginDataImported;
  readonly contextOf: PluginContextOf;
}): Promise<PluginRebuildOutcome> {
  const rebuilt: string[] = [];
  const failed: Array<{ plugin: string; reason: string }> = [];
  for (const archive of args.archives.plugins) {
    const declaration = archive.declaration;
    if (typeof declaration.rebuild !== "function") continue;
    const context = args.contextOf(archive.plugin);
    if (context === undefined) {
      failed.push({
        plugin: archive.plugin,
        reason: "the plugin is not running",
      });
      continue;
    }
    try {
      await declaration.rebuild(context, args.imported);
      rebuilt.push(archive.plugin);
    } catch (error) {
      failed.push({
        plugin: archive.plugin,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { rebuilt, failed };
}
