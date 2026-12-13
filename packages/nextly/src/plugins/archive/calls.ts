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
  prepareReferenceShape,
  type PluginReferenceShapes,
  type PreparedReferenceShape,
} from "../../domains/data/references/plugin-reference-shapes";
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

import {
  siteSlugOf,
  type CollectedArchiveTable,
  type CollectedPluginArchive,
  type PluginArchives,
} from "./collect";
import type { DeclaredReferenceShape } from "./labels";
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

/**
 * A JSON value written with every object's keys in order, so two values
 * that differ only in key order are written alike. Array order is kept.
 */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(
          Object.keys(inner)
            .sort()
            .map(key => [key, inner[key]])
        )
      : inner
  );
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
  /** Where the page starts and how long it may be. */
  readonly page: Omit<PluginArchivePage, "profile">;
  readonly contextOf: PluginContextOf;
  /** The filter the archive's rows go through, built for its profile. */
  readonly filter: OutgoingFilter;
}): Promise<ExportedPluginRows> {
  const { archive, table } = args;
  // The hook is told the profile the filter applies, so the two cannot
  // disagree about where the rows are going.
  const page: PluginArchivePage = {
    ...args.page,
    profile: args.filter.profile,
  };
  const plugin = archive.plugin;
  if (!Number.isInteger(page.limit) || page.limit < 1) {
    throw refuse(plugin, table.name, "archive-page-limit-invalid", {
      limit: page.limit,
    });
  }
  const context = contextFor(args.contextOf, plugin, table.name);
  // Taken before the hook runs: a hook may advance the cursor object it was
  // handed and answer that same object.
  const asked = canonicalJson(page.cursor);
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
  // A cursor that does not move would ask for the same page for ever, and
  // the same keys in another order do not move it.
  if (cursor !== null && canonicalJson(cursor) === asked) {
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

/**
 * The lookups `import` is handed, over the import's maps. A collection the
 * plugin contributes may be named by the slug it declares; it is looked up
 * by the slug this site gives it.
 */
function archiveIds(
  ids: PluginImportIds,
  collections: Readonly<Record<string, string>>
): PluginArchiveIds {
  return {
    id: (collection, id) =>
      mappedId(ids.references, siteSlugOf(collections, collection), id) ?? id,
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

/**
 * A row under the keys its table declares; a column it no longer has keeps
 * its name. A row where a column it no longer has is named as one of its
 * keys is refused, since one value would hide the other.
 */
function byColumnKey(
  plugin: string,
  table: CollectedArchiveTable,
  row: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const keys = new Map(
    [...table.columns].map(([key, name]) => [name, key] as const)
  );
  const out = new Map<string, unknown>();
  for (const [name, value] of Object.entries(row)) {
    const key = keys.get(name) ?? name;
    if (out.has(key)) {
      throw refuse(plugin, table.name, "archive-row-key-collision", {
        column: name,
      });
    }
    out.set(key, value);
  }
  return Object.fromEntries(out);
}

/** The pairs `import` answered, checked. */
function reportedIds(
  plugin: string,
  table: string,
  answer: unknown
): Array<[RowId, RowId]> {
  // Nothing, or a report: any other answer (an id on its own, say) would
  // read as "no ids changed" and leave later batches unmapped.
  if (answer === undefined) return [];
  if (!isRecord(answer)) {
    throw refuse(plugin, table, "archive-import-answer-invalid");
  }
  if (answer.ids === undefined) return [];
  if (!Array.isArray(answer.ids)) {
    throw refuse(plugin, table, "archive-import-ids-invalid");
  }
  const pairs: Array<[RowId, RowId]> = [];
  // A loop over the values rather than `map`, which skips the holes of a
  // sparse list and would pass them on unchecked.
  const reported: unknown[] = answer.ids;
  for (const pair of reported) pairs.push(checkedPair(plugin, table, pair));
  return pairs;
}

/** One reported `[id in archive, id here]` pair, or a refusal. */
function checkedPair(
  plugin: string,
  table: string,
  pair: unknown
): [RowId, RowId] {
  const [from, to]: unknown[] = Array.isArray(pair) ? pair : [];
  if (!Array.isArray(pair) || pair.length !== 2 || !isId(from) || !isId(to)) {
    throw refuse(plugin, table, "archive-import-ids-invalid");
  }
  return [from, to];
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
    rows: args.rows.map(row => byColumnKey(archive.plugin, table, row)),
    ids: archiveIds(args.ids, archive.collections),
  });
  return {
    written: true,
    ids: reportedIds(archive.plugin, table.name, answer),
  };
}

/**
 * What a failed rebuild threw, in words. A thrown value that cannot be
 * turned into text (an object with no prototype) is named by a fixed reason,
 * so it cannot keep the other plugins from rebuilding.
 */
function failureReason(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "the rebuild failed with a value that is not an error";
  }
}

/** The shapes a run's walk reads, each made ready for that run. */
export interface PreparedReferences {
  /** By the field type a plugin adds. */
  readonly fieldTypes: PluginReferenceShapes;
  /** By slug on this site, then by field name. */
  readonly fields: {
    readonly collections: ReadonlyMap<string, PluginReferenceShapes>;
    readonly singles: ReadonlyMap<string, PluginReferenceShapes>;
  };
}

/** One declared shape made ready, its plugin's context asked for only when it prepares. */
function prepareOne(
  declared: DeclaredReferenceShape,
  contextOf: PluginContextOf
): Promise<PreparedReferenceShape> {
  return prepareReferenceShape(declared.shape, () =>
    contextFor(contextOf, declared.plugin, "references")
  );
}

/** Each declared shape of a map made ready, by the same key. */
async function prepareAll(
  shapes: ReadonlyMap<string, DeclaredReferenceShape>,
  contextOf: PluginContextOf
): Promise<Map<string, PreparedReferenceShape>> {
  const prepared = new Map<string, PreparedReferenceShape>();
  for (const [key, declared] of shapes) {
    prepared.set(key, await prepareOne(declared, contextOf));
  }
  return prepared;
}

/** Each entity's field shapes made ready, by slug. */
async function prepareEntities(
  entities: ReadonlyMap<string, ReadonlyMap<string, DeclaredReferenceShape>>,
  contextOf: PluginContextOf
): Promise<Map<string, PluginReferenceShapes>> {
  const prepared = new Map<string, PluginReferenceShapes>();
  for (const [slug, fields] of entities) {
    prepared.set(slug, await prepareAll(fields, contextOf));
  }
  return prepared;
}

/**
 * Make every reference shape plugins declare ready for one run's walk: each
 * `prepare` is called here, once, with its plugin's context, before any value
 * is visited, and its answer handed to every visit. A run calls this once
 * and walks with what it answers; a shape with no `prepare` needs no context.
 */
export async function prepareReferenceShapes(args: {
  readonly archives: PluginArchives;
  readonly contextOf: PluginContextOf;
}): Promise<PreparedReferences> {
  const { archives, contextOf } = args;
  return {
    fieldTypes: await prepareAll(archives.referenceShapes, contextOf),
    fields: {
      collections: await prepareEntities(
        archives.fieldReferences.collections,
        contextOf
      ),
      singles: await prepareEntities(
        archives.fieldReferences.singles,
        contextOf
      ),
    },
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
      failed.push({ plugin: archive.plugin, reason: failureReason(error) });
    }
  }
  return { rebuilt, failed };
}
