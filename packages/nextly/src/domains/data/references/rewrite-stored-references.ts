/**
 * Every reference a site stores, rewritten by a map, so that no stored link
 * points at an id or an address the map moves.
 *
 * An import writes its entries first with their references still holding the
 * ids and addresses of the site they came from; once every entry has its new
 * id, this is the pass that points them at the new ones. So the ids the map
 * moves are ones this site does not hold: the rewrite reads every stored row,
 * and a moved id the site held itself would take the site's own links to that
 * item with it. A map moving one is refused before anything is read, and so
 * is a map moving an id in a collection the site doesn't have, which can't be
 * asked, or an address one of the site's own media items is served at.
 *
 * A reference is stored in these places, and this reads each one:
 *
 *   - each collection's and each Single's row: the fields with a column
 *     there, those of a group with no name among them, and a collection
 *     row's owner (`created_by`), a user's id that ownership rules match;
 *   - the translations table beside one, where its translatable values are;
 *   - each field group's table: an instance's own fields, and `_parent_id`
 *     when the instance belongs to a collection's entry the map moves;
 *   - `nextly_versions`: a collection's or Single's snapshot, walked as the
 *     document it is, a collection version's `entry_id`, with the
 *     working-draft key made from it, and its author (`created_by`), which an
 *     autosave is found by. A snapshot keeps the fields its
 *     document had when it was saved, so a key the schema no longer names
 *     (a field since removed or renamed, or a collection since deleted) is
 *     read without its field: an id-shaped string the map moves, in whichever
 *     collection it moves it in, and an address the map moves exactly;
 *   - `nextly_release_members`: a collection member's `entry_id`, with the
 *     member key made from it;
 *   - `nextly_version_pins`: a collection document's pin, whose `entry_id`
 *     moves with the versions it protects, with the pin key made from it.
 *
 * Values are read and rewritten by the one walk (`content-references`), so a
 * value is changed here exactly where a listing of its references shows one
 * the map names. Each table is read a page at a time, by its key after the
 * last one read, and a row is written only when something in it changed,
 * with only the columns that changed, each in the form it was read. Versions
 * of a plugin's pages (`scope_kind` "page") belong to the plugin, which takes
 * its own data through an archive, and are left as they are.
 *
 * A many-to-many junction is not read: its foreign keys hold only ids of rows
 * the site has, so no junction row can hold an id the map moves. An import
 * writes those links once both their entries exist.
 *
 * Two tables hold ids as a record of what already happened rather than as
 * content, and are left as they are too: the outbox of content events
 * (`nextly_events`), which says what each write sent or will send to
 * webhooks, and the source text translations were made from
 * (`nextly_translation_sources`), a copy of a past value named by its own
 * fingerprint.
 *
 * Everything runs on the `db` it is given, the caller's transaction, so the
 * rewrite commits or rolls back whole with the import that asked for it. Each
 * page is read with a lock, so an edit committed between its read and its
 * write waits rather than being overwritten with the value read before it.
 * A map that moves an id or an address on to one it moves again is refused,
 * so a rewrite run twice stores the same as one run once. The
 * record of which media items content uses is the caller's to rebuild once
 * the import ends (`nextly media reindex-usage` reads every document again).
 *
 * @module domains/data/references/rewrite-stored-references
 */

import type {
  SqlParam,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";

import type { FieldConfig } from "../../../collections/fields/types";
import { NextlyError } from "../../../errors/nextly-error";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { componentFieldHasColumn } from "../../field-groups/services/field-group-utils";
import {
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
} from "../../i18n/companion-columns";
import { declaredJsonReferencesOf } from "../../media/usage/json-media-references";
import {
  MEDIA_ID_SHAPE,
  parseStoredJson,
  type DeclaredJsonReferences,
  type FieldGroupSchemas,
} from "../../media/usage/media-references";
import { releaseMemberKey } from "../../releases/release-member-key";
import { RELEASE_MEMBERS_TABLE } from "../../releases/release-tables";
import {
  fieldProducesColumn,
  fieldsStoredOnRow,
  toSnakeCase,
} from "../../schema/services/field-column-descriptor";
import { VERSION_PINS_TABLE, versionPinKey } from "../../versions/version-pins";
import { workingDraftKey } from "../../versions/working-draft-key";

import {
  addressReferenceOf,
  rewriteContentReferences,
  type ReferenceWalkContext,
} from "./content-references";
import type { PluginReferenceShapes } from "./plugin-reference-shapes";
import {
  addressMovedOnward,
  mappedId,
  mappedIdInAnyCollection,
  mappedReference,
  MEDIA_COLLECTION,
  movesAddress,
  type ReferenceMap,
} from "./reference-map";

/** One collection, Single or field group, and where its values are stored. */
export interface StoredEntity {
  slug: string;
  /** Its own table. */
  table: string;
  fields: readonly FieldConfig[];
  /**
   * The translations table beside it (`<table>_locales`), when its
   * translatable values are kept there; absent when it has none.
   */
  translationsTable?: string;
}

/** Everything a site keeps content in (`describeStoredContent`). */
export interface StoredContentSite {
  collections: readonly StoredEntity[];
  singles: readonly StoredEntity[];
  fieldGroups: readonly StoredEntity[];
}

/** The calls the rewrite makes: a transaction's. */
export type RewriteDb = Pick<TransactionContext, "select" | "update">;

/** What the rewrite reads and writes through. */
export interface RewriteStoredReferencesDeps {
  db: RewriteDb;
  site: StoredContentSite;
  /** The adapter's `maxParamsPerQuery`, which no statement passes. */
  maxParamsPerQuery: number;
  /** The shapes of the field types plugins add. */
  pluginShapes?: PluginReferenceShapes;
  /** How many rows one read pages through; 200 unless a caller says. */
  pageSize?: number;
  /**
   * The `mediaReferences` a collection's or Single's own `json` fields
   * declare; this boot's configuration's unless a caller says.
   */
  declaredJsonReferences?: (subject: {
    kind: "collection" | "single";
    slug: string;
  }) => DeclaredJsonReferences;
}

/** What a rewrite changed. */
export interface RewriteStoredReferencesResult {
  /** The rows changed, by table; a table with none is not named. */
  changedRows: Record<string, number>;
}

type Row = Record<string, unknown>;

/** How many rows one read pages through, unless the caller says. */
const PAGE = 200;

/** What every part of the rewrite shares. */
interface Pass {
  deps: RewriteStoredReferencesDeps;
  map: ReferenceMap;
  schemas: FieldGroupSchemas;
  pageSize: number;
  changed: Record<string, number>;
}

function nameOf(field: FieldConfig): string {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

/** A row's value for a column, under the column's name or the field's. */
function readColumn(row: Row, column: string, name: string): unknown {
  return row[column] !== undefined ? row[column] : row[name];
}

function countChanged(pass: Pass, table: string): void {
  pass.changed[table] = (pass.changed[table] ?? 0) + 1;
}

/**
 * Every row of `table` with `columns`, a page at a time, in the order of
 * `keys` (the table's key), each page starting after the last row read, so
 * a write to a row already read never moves another one past the reader.
 */
async function* pagesOf(
  pass: Pass,
  table: string,
  columns: readonly string[],
  keys: readonly string[],
  where?: Parameters<RewriteDb["select"]>[1]
): AsyncGenerator<Row[]> {
  let after: Row | undefined;
  for (;;) {
    const afterLast =
      after === undefined
        ? []
        : [
            {
              or: keys.map((key, index) => ({
                and: [
                  ...keys.slice(0, index).map(earlier => ({
                    column: earlier,
                    op: "=" as const,
                    value: after?.[earlier] as SqlParam,
                  })),
                  {
                    column: key,
                    op: ">" as const,
                    value: after?.[key] as SqlParam,
                  },
                ],
              })),
            },
          ];
    const conditions = [...(where?.where ? [where.where] : []), ...afterLast];
    const rows = await pass.deps.db.select<Row>(table, {
      columns: [...new Set([...keys, ...columns])],
      ...(conditions.length > 0 ? { where: { and: conditions } } : {}),
      orderBy: keys.map(column => ({ column, direction: "asc" as const })),
      limit: pass.pageSize,
      forUpdate: true,
    });
    if (rows.length > 0) yield rows;
    if (rows.length < pass.pageSize) return;
    after = rows[rows.length - 1];
  }
}

/**
 * Write `changes` to the row `key` names, in as many statements as keep each
 * one within the adapter's parameter limit.
 */
async function writeRow(
  pass: Pass,
  table: string,
  key: Row,
  changes: Row
): Promise<void> {
  const where = {
    and: Object.entries(key).map(([column, value]) => ({
      column,
      op: "=" as const,
      value: value as SqlParam,
    })),
  };
  const entries = Object.entries(changes);
  const perStatement = Math.max(
    1,
    pass.deps.maxParamsPerQuery - Object.keys(key).length
  );
  for (let at = 0; at < entries.length; at += perStatement) {
    await pass.deps.db.update(
      table,
      Object.fromEntries(entries.slice(at, at + perStatement)),
      where
    );
  }
}

/** The named fields whose columns sit on a row, by the rule given. */
function columnFields(
  fields: readonly FieldConfig[],
  hasColumn: (field: FieldConfig) => boolean
): FieldConfig[] {
  return fieldsStoredOnRow(fields).filter(
    field => nameOf(field) !== "" && hasColumn(field)
  );
}

/**
 * The columns of `onRow` that `row` holds rewritten, in the form each was
 * read; empty when nothing in them changed. The walk is given every field,
 * so a group with no name finds its fields on the row.
 */
function rewrittenColumns(
  pass: Pass,
  fields: readonly FieldConfig[],
  onRow: readonly FieldConfig[],
  row: Row,
  read: Pick<
    ReferenceWalkContext,
    "translationOverlay" | "declaredJsonReferences"
  > = {}
): Row {
  const values: Row = {};
  for (const field of onRow) {
    const name = nameOf(field);
    values[name] = readColumn(row, toSnakeCase(name), name);
  }
  const next = rewriteContentReferences(fields, values, pass.map, {
    fieldGroupSchemas: pass.schemas,
    pluginShapes: pass.deps.pluginShapes,
    ...read,
  });
  const changes: Row = {};
  if (next === values) return changes;
  for (const field of onRow) {
    const name = nameOf(field);
    if (next[name] !== values[name]) changes[toSnakeCase(name)] = next[name];
  }
  return changes;
}

/**
 * The new id of a field-group instance's parent, when its parent is an entry
 * of a collection the map moves; `undefined` otherwise.
 */
function movedParent(
  pass: Pass,
  collectionOfTable: ReadonlyMap<string, string>,
  row: Row
): string | undefined {
  const { parentId, parentTable } = STORAGE_FORMAT.columns;
  const owner = collectionOfTable.get(String(row[parentTable]));
  return owner === undefined
    ? undefined
    : mappedId(pass.map, owner, String(row[parentId]));
}

/**
 * A collection's or Single's rows, or a field group's instances: the values
 * in their columns, and for an instance its parent's id when the parent is
 * an entry of a collection the map moves.
 */
/** How one entity's rows are read beyond their fields' columns. */
interface EntityRowsOptions {
  /** For a field group: its instances' parents, by table, to move with them. */
  collectionOfTable?: ReadonlyMap<string, string>;
  declared?: DeclaredJsonReferences;
  /** For a collection: its rows' owner (`created_by`), a user's id. */
  owned?: boolean;
}

/** The system column naming a collection row's owner, a user's id. */
const OWNER_COLUMN = "created_by";

async function rewriteEntityRows(
  pass: Pass,
  entity: StoredEntity,
  hasColumn: (field: FieldConfig) => boolean,
  options: EntityRowsOptions = {}
): Promise<void> {
  const onRow = columnFields(entity.fields, hasColumn);
  const columns = rowColumns(onRow, options);
  if (columns.length === 0) return;
  for await (const rows of pagesOf(pass, entity.table, columns, ["id"])) {
    for (const row of rows) {
      const changes = entityRowChanges(pass, entity, onRow, row, options);
      if (Object.keys(changes).length === 0) continue;
      await writeRow(pass, entity.table, { id: row.id }, changes);
      countChanged(pass, entity.table);
    }
  }
  const declared = options.declared;
  if (entity.translationsTable !== undefined) {
    await rewriteTranslations(
      pass,
      entity,
      entity.translationsTable,
      onRow,
      declared
    );
  }
}

/** The columns one entity's rows are read with. */
function rowColumns(
  onRow: readonly FieldConfig[],
  { collectionOfTable, owned = false }: EntityRowsOptions
): string[] {
  const { parentId, parentTable } = STORAGE_FORMAT.columns;
  return [
    ...onRow.map(f => toSnakeCase(nameOf(f))),
    ...(collectionOfTable ? [parentId, parentTable] : []),
    ...(owned ? [OWNER_COLUMN] : []),
  ];
}

/**
 * What one row becomes: its fields' values rewritten, a field group
 * instance's parent moved with it, and a collection row's owner moved with
 * the user.
 */
function entityRowChanges(
  pass: Pass,
  entity: StoredEntity,
  onRow: readonly FieldConfig[],
  row: Row,
  { collectionOfTable, declared, owned = false }: EntityRowsOptions
): Row {
  const changes = rewrittenColumns(pass, entity.fields, onRow, row, {
    declaredJsonReferences: declared,
  });
  const moved = collectionOfTable
    ? movedParent(pass, collectionOfTable, row)
    : undefined;
  if (moved !== undefined) changes[STORAGE_FORMAT.columns.parentId] = moved;
  const owner = owned ? movedOwner(pass, row) : undefined;
  if (owner !== undefined) changes[OWNER_COLUMN] = owner;
  return changes;
}

/**
 * The translated values beside an entity, one row per document and
 * language. The table holds only the translatable fields' columns; a read
 * asks for every field's and is given those there are.
 */
async function rewriteTranslations(
  pass: Pass,
  entity: StoredEntity,
  table: string,
  onRow: readonly FieldConfig[],
  declared?: DeclaredJsonReferences
): Promise<void> {
  const columns = onRow.map(f => toSnakeCase(nameOf(f)));
  const key = [COMPANION_PARENT_COLUMN, COMPANION_LOCALE_COLUMN];
  for await (const rows of pagesOf(pass, table, columns, key)) {
    for (const row of rows) {
      // A translation row holds a repeater's rows keyed by row id.
      const changes = rewrittenColumns(pass, entity.fields, onRow, row, {
        translationOverlay: true,
        declaredJsonReferences: declared,
      });
      if (Object.keys(changes).length === 0) continue;
      await writeRow(
        pass,
        table,
        Object.fromEntries(key.map(column => [column, row[column]])),
        changes
      );
      countChanged(pass, table);
    }
  }
}

/**
 * Each version of a collection's or Single's document: the snapshot walked
 * as the document it is, field groups and many-to-many lists inline, and a
 * collection version's entry id, with the working-draft key made from it.
 */
async function rewriteVersions(pass: Pass): Promise<void> {
  const { site } = pass.deps;
  const fieldsOf: VersionFields = {
    collection: new Map(site.collections.map(c => [c.slug, c.fields])),
    single: new Map(site.singles.map(s => [s.slug, s.fields])),
  };
  const pages = pagesOf(
    pass,
    VERSIONS_TABLE,
    [
      "scopeKind",
      "scopeSlug",
      "entryId",
      "locale",
      "draftKey",
      "createdBy",
      "snapshot",
    ],
    ["id"],
    {
      where: {
        and: [
          { column: "scopeKind", op: "IN", value: ["collection", "single"] },
        ],
      },
    }
  );
  for await (const rows of pages) {
    for (const row of rows) {
      const changes = versionChanges(pass, fieldsOf, row);
      if (Object.keys(changes).length === 0) continue;
      await writeRow(pass, VERSIONS_TABLE, { id: row.id }, changes);
      countChanged(pass, VERSIONS_TABLE);
    }
  }
}

/** The `json` media declarations of a collection's or Single's fields. */
function declaredOf(
  pass: Pass,
  kind: "collection" | "single",
  slug: string
): DeclaredJsonReferences {
  const of = pass.deps.declaredJsonReferences ?? declaredJsonReferencesOf;
  return of({ kind, slug });
}

/** The fields of each collection and Single, by its slug. */
interface VersionFields {
  collection: ReadonlyMap<string, readonly FieldConfig[]>;
  single: ReadonlyMap<string, readonly FieldConfig[]>;
}

/**
 * What one version row becomes: its snapshot rewritten, and for a
 * collection's version whose entry moved, the entry's new id and, on a
 * working draft, the draft key made from it.
 */
function versionChanges(pass: Pass, fieldsOf: VersionFields, row: Row): Row {
  const scopeKind = row.scopeKind === "single" ? "single" : "collection";
  const scopeSlug = String(row.scopeSlug);
  const changes: Row = {};
  // A Single's version names its one row, which an import never moves.
  const entryId =
    scopeKind === "collection"
      ? mappedId(pass.map, scopeSlug, String(row.entryId))
      : undefined;
  const walked = rewriteSnapshot(
    pass,
    fieldsOf[scopeKind].get(scopeSlug),
    declaredOf(pass, scopeKind, scopeSlug),
    isLanguageDraft(row),
    row.snapshot,
    entryId === undefined
      ? undefined
      : { from: String(row.entryId), to: entryId }
  );
  if (walked !== row.snapshot) changes.snapshot = walked;
  const author = movedAuthor(pass, row);
  if (author !== undefined) changes.createdBy = author;
  return entryId === undefined
    ? changes
    : { ...changes, ...movedEntry(row, scopeSlug, entryId) };
}

/**
 * A collection version's entry id once its entry moved, and on a working
 * draft the draft key made from it.
 */
function movedEntry(row: Row, scopeSlug: string, entryId: string): Row {
  if (row.draftKey === null || row.draftKey === undefined) return { entryId };
  const locale = typeof row.locale === "string" ? row.locale : null;
  return {
    entryId,
    draftKey: workingDraftKey(
      { scopeKind: "collection", scopeSlug, entryId },
      locale
    ),
  };
}

/**
 * A value read without its field: each string the map moves, as an exact
 * address or as an id-shaped string it moves the same way in every
 * collection it names it in; `value` itself when none is.
 */
function rewriteLooseValue(map: ReferenceMap, value: unknown): unknown {
  if (typeof value === "string") {
    if (movesAddress(map, value)) return map.addresses?.get(value);
    return MEDIA_ID_SHAPE.test(value)
      ? (mappedIdInAnyCollection(map, value) ?? value)
      : value;
  }
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    value.forEach((item, index) => {
      const next = rewriteLooseValue(map, item);
      if (next === item) return;
      out ??= [...value];
      out[index] = next;
    });
    return out ?? value;
  }
  if (typeof value !== "object" || value === null) return value;
  return rewriteLooseKeys(map, value as Row, () => true);
}

/** `document` with each key `loose` picks read without its field. */
function rewriteLooseKeys(
  map: ReferenceMap,
  document: Row,
  loose: (key: string) => boolean
): Row {
  let out = document;
  for (const [key, child] of Object.entries(document)) {
    if (!loose(key)) continue;
    const next = rewriteLooseValue(map, child);
    if (next === child) continue;
    if (out === document) out = { ...document };
    out[key] = next;
  }
  return out;
}

/**
 * A snapshot's document with its fields walked, and every other key but its
 * own id (the version's, moved with the entry) read without its field.
 */
function rewriteSnapshotDocument(
  pass: Pass,
  fields: readonly FieldConfig[] | undefined,
  declared: DeclaredJsonReferences,
  overlay: boolean,
  document: Row
): Row {
  const unnamedKeys = (value: unknown) => rewriteLooseValue(pass.map, value);
  // A collection since deleted has no fields: every key but the document's
  // own id is read without its field.
  if (fields === undefined) {
    return rewriteLooseKeys(pass.map, document, key => key !== "id");
  }
  return rewriteContentReferences(fields, document, pass.map, {
    fieldGroupSchemas: pass.schemas,
    pluginShapes: pass.deps.pluginShapes,
    declaredJsonReferences: declared,
    unnamedKeys,
    translationOverlay: overlay,
  });
}

/**
 * A collection row owner's new id, when the map moves that user: ownership
 * rules match the row by it, so it moves with the user.
 */
function movedOwner(pass: Pass, row: Row): string | undefined {
  const owner = readColumn(row, OWNER_COLUMN, "createdBy");
  return typeof owner === "string"
    ? mappedId(pass.map, USERS_COLLECTION, owner)
    : undefined;
}

/**
 * A version's author's new id, when the map moves that user: an autosave is
 * found by its document and its author, so the author moves with the user.
 */
function movedAuthor(pass: Pass, row: Row): string | undefined {
  return typeof row.createdBy === "string"
    ? mappedId(pass.map, USERS_COLLECTION, row.createdBy)
    : undefined;
}

/**
 * Whether a version row is a language's working draft, which keeps a
 * repeater's translated rows keyed by row id (`part-drafts`), as its
 * translation row does.
 */
function isLanguageDraft(row: Row): boolean {
  return (
    row.draftKey !== null &&
    row.draftKey !== undefined &&
    typeof row.locale === "string"
  );
}

/** A snapshot rewritten, kept as a string when the dialect stored it so. */
function rewriteSnapshot(
  pass: Pass,
  fields: readonly FieldConfig[] | undefined,
  declared: DeclaredJsonReferences,
  overlay: boolean,
  snapshot: unknown,
  moved?: { from: string; to: string }
): unknown {
  // Read as every stored JSON value is: a string that is not JSON is kept.
  const parsed = parseStoredJson(snapshot);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return snapshot;
  }
  const document = parsed as Row;
  let next = rewriteSnapshotDocument(pass, fields, declared, overlay, document);
  // The snapshot keeps its document's own id beside its fields, where the walk
  // does not read: it moves with the entry the version is of.
  if (moved !== undefined && document.id === moved.from) {
    next = { ...next, id: moved.to };
  }
  if (next === document) return snapshot;
  return typeof snapshot === "string" ? JSON.stringify(next) : next;
}

/** Each release member of a collection's entry the map moves. */
async function rewriteReleaseMembers(pass: Pass): Promise<void> {
  const pages = pagesOf(
    pass,
    RELEASE_MEMBERS_TABLE,
    ["releaseId", "scopeKind", "scopeSlug", "entryId", "locale"],
    ["id"],
    { where: { and: [{ column: "scopeKind", op: "=", value: "collection" }] } }
  );
  for await (const rows of pages) {
    for (const row of rows) {
      const scopeSlug = String(row.scopeSlug);
      const entryId = mappedId(pass.map, scopeSlug, String(row.entryId));
      if (entryId === undefined) continue;
      const locale = typeof row.locale === "string" ? row.locale : null;
      await writeRow(
        pass,
        RELEASE_MEMBERS_TABLE,
        { id: row.id },
        {
          entryId,
          // The key is made from the entry's id, so it moves with it.
          memberKey: releaseMemberKey(String(row.releaseId), {
            scopeKind: "collection",
            scopeSlug,
            entryId,
            locale,
          }),
        }
      );
      countChanged(pass, RELEASE_MEMBERS_TABLE);
    }
  }
}

/**
 * The rows one read pages through: a positive whole number, since a page of
 * none would read the same empty page for ever.
 */
function pageSizeOf(deps: RewriteStoredReferencesDeps): number {
  const size = deps.pageSize ?? PAGE;
  if (Number.isInteger(size) && size > 0) return size;
  throw NextlyError.internal({
    logContext: {
      reason: "a reference rewrite's page size is not a positive whole number",
      pageSize: size,
    },
  });
}

/** The table media items are stored in, and the column of each one's address. */
const MEDIA_TABLE = "media";
const MEDIA_ADDRESS_COLUMN = "url";

/** The built-in table of users, which a relationship to users points into. */
const USERS_COLLECTION = "users";

/**
 * A row of `table` whose `column` holds one of `values`, read with its id, or
 * `undefined` when none does. Asked a parameter limit's worth of values at a
 * time, so ids and addresses alike are looked up by this one query.
 */
async function firstHeld(
  pass: Pass,
  table: string,
  column: string,
  values: readonly string[]
): Promise<Row | undefined> {
  const perQuery = Math.max(1, pass.deps.maxParamsPerQuery - 1);
  for (let at = 0; at < values.length; at += perQuery) {
    const held = await pass.deps.db.select<Row>(table, {
      columns: [...new Set(["id", column])],
      where: {
        and: [{ column, op: "IN", value: values.slice(at, at + perQuery) }],
      },
      limit: 1,
    });
    if (held.length > 0) return held[0];
  }
  return undefined;
}

/**
 * Refuses, changing nothing, a map that moves an id the site holds itself, in
 * a collection, the users' table or the media library: every stored link to
 * that item, the site's own among them, would be pointed at the new one. A
 * collection the site doesn't have has no table to ask, so a map moving an id
 * in one is refused rather than trusted; one keeping every id there as it is
 * moves nothing, and goes ahead.
 */
async function assertMovedIdsAreNotHeld(pass: Pass): Promise<void> {
  const tables = new Map<string, string>([
    [USERS_COLLECTION, USERS_COLLECTION],
    ...pass.deps.site.collections.map(c => [c.slug, c.table] as const),
    [MEDIA_COLLECTION, MEDIA_TABLE],
  ]);
  for (const [collection, moves] of pass.map.ids ?? []) {
    const moved = [...moves.keys()].filter(
      id => mappedId(pass.map, collection, id) !== undefined
    );
    if (moved.length === 0) continue;
    const table = tables.get(collection);
    if (table === undefined) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "These references can't be rewritten: the import moves ids in a collection this site doesn't have.",
        logContext: { collection, id: moved[0] },
      });
    }
    const held = await firstHeld(pass, table, "id", moved);
    if (held !== undefined) {
      throw NextlyError.conflict({
        reason: "state",
        message:
          "These references can't be rewritten: an id the import moves still belongs to an item on this site, whose own links would move with it.",
        logContext: { collection, id: String(held.id) },
      });
    }
  }
}

/**
 * Refuses, changing nothing, a map that moves an address a media item on this
 * site still has: the item keeps serving it, and every stored link to it, the
 * site's own among them, would be pointed elsewhere.
 */
async function assertMovedAddressesAreNotHeld(pass: Pass): Promise<void> {
  const moved = [...(pass.map.addresses?.keys() ?? [])].filter(url =>
    movesAddress(pass.map, url)
  );
  const held = await firstHeld(pass, MEDIA_TABLE, MEDIA_ADDRESS_COLUMN, moved);
  if (held !== undefined) refuseHeldAddress(String(held.id));
  await assertLooselyMovedAddressesAreNotHeld(pass);
}

/** Refuse a map that moves an address a media item on this site holds. */
function refuseHeldAddress(id: string): never {
  throw NextlyError.conflict({
    reason: "state",
    message:
      "These references can't be rewritten: an address the import moves still belongs to a media item on this site, whose own links would move with it.",
    logContext: { id },
  });
}

/** How many of this site's media records one read of the loose check asks. */
const LOOSE_PAGE = 100;

/**
 * The patterns that find every media record whose address the map moves
 * other than by naming it exactly (`mappedReference`): each one on a site
 * the map moves, and each one with a query or a fragment, which moves as
 * the address before it does when the map names that (`/a.svg?download=1`).
 */
function looselyMovedPatterns(map: ReferenceMap): string[] {
  const patterns = [...(map.origins?.keys() ?? [])].map(origin => `${origin}%`);
  if ((map.addresses?.size ?? 0) > 0) patterns.push("%?%", "%#%");
  return patterns;
}

/**
 * Refuses, before anything is read for the rewrite, a map that moves one of
 * this site's own media records' addresses other than by naming it exactly:
 * one on a site the map moves, or one with a query or a fragment after an
 * address the map names. The record would stay where it is while every link
 * to it moved where no file was put. Read by those patterns a page at a
 * time, each row then asked whether the map moves its address, as the
 * rewrite would (`mappedReference`), so a pattern the database matches
 * loosely (a `_`, a case) decides nothing alone.
 */
async function assertLooselyMovedAddressesAreNotHeld(
  pass: Pass
): Promise<void> {
  const patterns = looselyMovedPatterns(pass.map);
  if (patterns.length === 0) return;
  for (let offset = 0; ; offset += LOOSE_PAGE) {
    const rows = await pass.deps.db.select<Row>(MEDIA_TABLE, {
      columns: ["id", MEDIA_ADDRESS_COLUMN],
      where: {
        or: patterns.map(value => ({
          column: MEDIA_ADDRESS_COLUMN,
          op: "LIKE" as const,
          value,
        })),
      },
      orderBy: [{ column: "id", direction: "asc" }],
      limit: LOOSE_PAGE,
      offset,
    });
    const held = rows.find(row => {
      const url = row[MEDIA_ADDRESS_COLUMN];
      return (
        typeof url === "string" && storedForAddress(pass.map, url) !== undefined
      );
    });
    if (held !== undefined) refuseHeldAddress(String(held.id));
    if (rows.length < LOOSE_PAGE) break;
  }
}

/**
 * What the rewrite stores for a stored address, or `undefined` to keep it:
 * the question the walk asks of every address (`addressReferenceOf`,
 * `mappedReference`), asked here by the checks of what the rewrite would
 * move.
 */
function storedForAddress(map: ReferenceMap, url: string): string | undefined {
  return mappedReference(map, addressReferenceOf(url, ""));
}

/**
 * Refuses, changing nothing, a map that moves an id or an address on to one
 * it moves again: one pass would store the middle value and a second the
 * last, so a rewrite run again would not store what it stored the first time.
 * An address is asked as the rewrite asks it (`storedForAddress`), so one it
 * moves by the address before its query or fragment, or by a site it moves,
 * is judged by where it really goes (`addressMovedOnward`). A map keeping a
 * value as it is moves nothing on.
 */
function assertMapIsOneStep(map: ReferenceMap): void {
  for (const [collection, moves] of map.ids ?? []) {
    const again = movedOnward(moves);
    if (again !== undefined) refuseOnwardMove({ collection, id: again });
  }
  const again = addressMovedOnward(map, url => storedForAddress(map, url));
  if (again !== undefined) refuseOnwardMove({ url: again });
}

/** A value `moves` moves something to and then moves on, if there is one. */
function movedOnward(moves: ReadonlyMap<string, string>): string | undefined {
  for (const [from, to] of moves) {
    if (from === to) continue;
    const next = moves.get(to);
    if (next !== undefined && next !== to) return to;
  }
  return undefined;
}

function refuseOnwardMove(detail: Record<string, string>): never {
  throw NextlyError.conflict({
    reason: "state",
    message:
      "These references can't be rewritten: the import moves a value to one it also moves elsewhere.",
    logContext: detail,
  });
}

/**
 * Each version pin of a collection's document the map moves: the pin
 * follows the versions it protects, so retention still sees it.
 */
async function rewriteVersionPins(pass: Pass): Promise<void> {
  const pages = pagesOf(
    pass,
    VERSION_PINS_TABLE,
    ["scopeKind", "scopeSlug", "entryId", "holder", "slot"],
    ["id"],
    { where: { and: [{ column: "scopeKind", op: "=", value: "collection" }] } }
  );
  for await (const rows of pages) {
    for (const row of rows) {
      const scopeSlug = String(row.scopeSlug);
      const entryId = mappedId(pass.map, scopeSlug, String(row.entryId));
      if (entryId === undefined) continue;
      await writeRow(
        pass,
        VERSION_PINS_TABLE,
        { id: row.id },
        {
          entryId,
          // The key is made from the entry's id, so it moves with it.
          pinKey: versionPinKey(
            { scopeKind: "collection", scopeSlug, entryId },
            String(row.holder),
            String(row.slot)
          ),
        }
      );
      countChanged(pass, VERSION_PINS_TABLE);
    }
  }
}

/**
 * Rewrite every reference the site stores by `map`, on `deps.db`. A
 * reference the map does not name is kept as it is.
 */
export async function rewriteStoredReferences(
  deps: RewriteStoredReferencesDeps,
  map: ReferenceMap
): Promise<RewriteStoredReferencesResult> {
  const { site } = deps;
  const pass: Pass = {
    deps,
    map,
    schemas: new Map(
      site.fieldGroups.map(g => [g.slug, { fields: [...g.fields] }])
    ),
    pageSize: pageSizeOf(deps),
    changed: {},
  };
  assertMapIsOneStep(map);
  await assertMovedIdsAreNotHeld(pass);
  await assertMovedAddressesAreNotHeld(pass);
  for (const collection of site.collections) {
    await rewriteEntityRows(pass, collection, fieldProducesColumn, {
      declared: declaredOf(pass, "collection", collection.slug),
      owned: true,
    });
  }
  for (const single of site.singles) {
    await rewriteEntityRows(pass, single, fieldProducesColumn, {
      declared: declaredOf(pass, "single", single.slug),
    });
  }
  // An instance's parent is named by its table; the map moves a collection's.
  const collectionOfTable = new Map(
    site.collections.map(c => [c.table, c.slug])
  );
  for (const group of site.fieldGroups) {
    await rewriteEntityRows(pass, group, componentFieldHasColumn, {
      collectionOfTable,
    });
  }
  await rewriteVersions(pass);
  await rewriteVersionPins(pass);
  await rewriteReleaseMembers(pass);
  return { changedRows: pass.changed };
}
