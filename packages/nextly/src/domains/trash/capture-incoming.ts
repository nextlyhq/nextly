/**
 * What other entries hold pointing at an entry being trashed, read on the
 * delete's transaction before the delete removes it: what the database then
 * removes or clears on its own, through the relations' foreign keys.
 *
 * - Each many-to-many field of another collection that targets this one
 *   keeps the entry in a junction; the database removes those rows with it.
 * - Each single relation column of another collection that targets this
 *   one holds its id; the database clears it (`set null`), or leaves it
 *   where the relation has no foreign key.
 *
 * A restore puts back the junction rows of the entries still there, and the
 * id into each column that still holds nothing (`putBackIncoming`), so a
 * person's later edit of the other entry is never undone. A relation set to
 * delete the other entries with it (`cascade`) removes them for good, as it
 * always has; nothing here brings them back.
 *
 * @module domains/trash/capture-incoming
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { readsUnderLock } from "../../database/locking-reads";
import { missingSchemaObject } from "../../database/missing-column";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type {
  IncomingSource,
  IncomingSourceKind,
  KeptIncoming,
} from "../../schemas/trash";
import { COMPANION_PARENT_COLUMN } from "../i18n/companion-columns";
import {
  relationHoldsReferenceList,
  usesJunctionTable,
} from "../schema/field-rules";
import {
  fieldsStoredOnRow,
  junctionLinkColumnsOf,
  junctionTableTo,
  toSnakeCase,
} from "../schema/services/field-column-descriptor";

import type { CapturedField } from "./capture-entry";

/**
 * The registries read here of the entities whose fields can point at an
 * entry: every collection's and every Single's. Field groups, whose rows hold
 * the values of a group inside another entry, are handed in, read by their
 * own registry service on the same transaction.
 */
const REGISTRIES = [
  { kind: "collection", table: "dynamic_collections" },
  { kind: "single", table: "dynamic_singles" },
] as const;

/** A field group's definition, as its registry service reads it. */
export interface FieldGroupDefinition {
  slug: string;
  tableName: string;
  fields: readonly unknown[];
}

/** One entity as its registry stores it. */
interface RegistryRow {
  kind: IncomingSourceKind;
  slug: string;
  tableName: string;
  fields: unknown;
  /** The registry id of a collection or Single; a field group has none here. */
  id?: unknown;
}

/** A registry row's stored fields, from either form a driver returns. */
export function storedFields(value: unknown): CapturedField[] {
  const parsed: unknown =
    typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(parsed) ? (parsed as CapturedField[]) : [];
}

/** A field's option, where it has options. */
function optionOf(field: CapturedField, name: string): unknown {
  const options = field.options;
  return typeof options === "object" && options !== null
    ? (options as Record<string, unknown>)[name]
    : undefined;
}

/**
 * The collection a single relation field points at, where it holds one id in
 * a column of its own: a many-to-many keeps a junction, and a field of many
 * or of several collections keeps a JSON value no foreign key reaches.
 */
export function singleRelationTarget(field: CapturedField): string | undefined {
  if (field.type !== "relationship" && field.type !== "upload")
    return undefined;
  const own = field as CapturedField & {
    relationTo?: unknown;
    hasMany?: unknown;
  };
  // A list of references (`hasMany`, or a many-to-many's junction) holds no
  // one id in a column, by the rule every road classifies relations by.
  if (
    relationHoldsReferenceList({
      type: field.type,
      hasMany: own.hasMany ?? optionOf(field, "hasMany"),
      options: field.options,
    })
  ) {
    return undefined;
  }
  // An upload names the media library unless it says otherwise. A target
  // that is a list (polymorphic) keeps a value no single table holds.
  const target =
    own.relationTo ??
    optionOf(field, "target") ??
    (field.type === "upload" ? "media" : undefined);
  return typeof target === "string" && target !== "" ? target : undefined;
}

/**
 * Every collection's and Single's slug, table and fields, read on the
 * transaction, and every field group's as handed in.
 */
async function entitiesOn(
  tx: TransactionContext,
  fieldGroups: readonly FieldGroupDefinition[]
): Promise<RegistryRow[]> {
  const entities: RegistryRow[] = [];
  for (const registry of REGISTRIES) {
    const rows = await tx.select<Omit<RegistryRow, "kind">>(registry.table, {
      columns: ["id", "slug", "tableName", "fields"],
    });
    for (const row of rows) entities.push({ ...row, kind: registry.kind });
  }
  for (const group of fieldGroups) {
    entities.push({ ...group, kind: "fieldGroup" });
  }
  return entities;
}

/** Where a kept reference came from: the entity and its field. */
function sourceOf(source: RegistryRow, field: string): IncomingSource {
  return {
    kind: source.kind,
    slug: source.slug,
    field,
    // Kept so a restore finds the entity again after a rename, which keeps
    // its id and moves its slug.
    ...(typeof source.id === "string" ? { id: source.id } : {}),
  };
}

/** The junction rows from other entries of `source` to the entry. */
/** The most ids one statement of {@link otherLinksOf} names. */
const LINK_CHUNK = 200;

/**
 * What each of `sourceIds` links in a junction besides `entryId`, by its
 * id, each list sorted: a source linking nothing else has an empty one. The
 * one reading of a source's links the capture keeps and a restore compares
 * against, so the two are read alike. A junction row is matched to its
 * source as the database compares ids (`fold`, the dialect's `idFolding`):
 * on MySQL a row may spell the source's id in another case.
 */
export async function otherLinksOf(
  tx: TransactionContext,
  junction: { table: string; sourceColumn: string; targetColumn: string },
  sourceIds: readonly string[],
  entryId: string,
  fold: (id: string) => string
): Promise<Map<string, string[]>> {
  const links = new Map<string, string[]>(sourceIds.map(id => [id, []]));
  // Each source's list, by its folded id, so a row in any spelling of it
  // lands in the list kept under the spelling asked for.
  const byFold = new Map(
    [...links].map(([id, list]) => [fold(id), list] as const)
  );
  const source = sql.identifier(junction.sourceColumn);
  const target = sql.identifier(junction.targetColumn);
  for (let at = 0; at < sourceIds.length; at += LINK_CHUNK) {
    const ids = sourceIds.slice(at, at + LINK_CHUNK);
    const rows = await tx.queryStatement<{
      source_id: unknown;
      target_id: unknown;
    }>(
      sql`SELECT ${source} AS source_id, ${target} AS target_id FROM ${sql.identifier(junction.table)} WHERE ${source} IN (${sql.join(
        ids.map(id => sql`${id}`),
        sql`, `
      )}) AND ${target} <> ${entryId}${currentReadLock(tx)}`
    );
    for (const row of rows) {
      byFold.get(fold(String(row.source_id)))?.push(String(row.target_id));
    }
  }
  for (const list of links.values()) list.sort();
  return links;
}

async function incomingLinks(
  tx: TransactionContext,
  source: RegistryRow,
  field: CapturedField,
  target: { slug: string; entryId: string },
  input: Pick<IncomingInput, "tableExists" | "fold">
): Promise<KeptIncoming | undefined> {
  const { tableExists } = input;
  const table = junctionTableTo(source.tableName, target.slug, field);
  if (!(await tableExists(table))) return undefined;
  const { sourceColumn, targetColumn } = junctionLinkColumnsOf(
    source.tableName,
    target.slug
  );
  // Read as the relationship service reads a junction: it is not a
  // registered table.
  const rows = await tx.queryStatement<{ source_id: unknown }>(
    sql`SELECT ${sql.identifier(sourceColumn)} AS source_id FROM ${sql.identifier(table)} WHERE ${sql.identifier(targetColumn)} = ${target.entryId}${currentReadLock(tx)}`
  );
  if (rows.length === 0) return undefined;
  const sourceIds = rows.map(row => String(row.source_id));
  // What else each source links, so a restore can tell a set an editor
  // replaced since from one the delete alone changed.
  const others = await otherLinksOf(
    tx,
    { table, sourceColumn, targetColumn },
    sourceIds,
    target.entryId,
    input.fold
  );
  return {
    kind: "links",
    table,
    sourceColumn,
    targetColumn,
    sourceTable: source.tableName,
    sourceIds,
    othersBySource: Object.fromEntries(others),
    source: sourceOf(source, String(field.name)),
  };
}

/** The rows of `source`'s own table whose column `name` holds the entry's id. */
async function incomingOwnRows(
  tx: TransactionContext,
  source: RegistryRow,
  name: string,
  entryId: string
): Promise<string[]> {
  // A built statement, as a junction is read: a column the table does not
  // have is then the database's own answer, which `tolerantly` knows.
  const rows = await tx.queryStatement<{ id: unknown }>(
    sql`SELECT ${sql.identifier("id")} AS id FROM ${sql.identifier(source.tableName)} WHERE ${sql.identifier(name)} = ${entryId}${currentReadLock(tx)}`
  );
  return rows.map(row => String(row.id));
}

/**
 * The rows per language of `source` whose column `name` holds the entry's
 * id: where a translated relation keeps its value. None where there is no
 * such table, or it has no such column.
 */
async function incomingLanguageRows(
  tx: TransactionContext,
  source: RegistryRow,
  name: string,
  entryId: string,
  tableExists: (table: string) => Promise<boolean>
): Promise<{ parent: string; locale: string }[]> {
  const companion = `${source.tableName}${STORAGE_FORMAT.companionSuffix}`;
  if (!(await tableExists(companion))) return [];
  const rows = await tx.queryStatement<{ parent: unknown; locale: unknown }>(
    sql`SELECT ${sql.identifier(COMPANION_PARENT_COLUMN)} AS parent, ${sql.identifier("_locale")} AS locale FROM ${sql.identifier(companion)} WHERE ${sql.identifier(name)} = ${entryId}${currentReadLock(tx)}`
  );
  return rows.map(row => ({
    parent: String(row.parent),
    locale: String(row.locale),
  }));
}

/**
 * The lock a built statement of the capture ends with: a shared lock where
 * the transaction is a locking view (`lockingReads`, on MySQL), so the rows
 * it reads are those standing now, as the view's own reads are; none
 * elsewhere, where every read is current already.
 */
export function currentReadLock(tx: TransactionContext): SQL {
  return readsUnderLock(tx.getDrizzle()) ? sql` FOR SHARE` : sql``;
}

/** The savepoint a read of another collection runs under. */
const SAVEPOINT = "nextly_trash_incoming";

/**
 * `read`, under a savepoint where the database keeps one: another
 * collection's table that is not in step with its definition (a table or a
 * column not migrated yet) fails its read, which on PostgreSQL would
 * otherwise abort the delete's whole transaction. Such a read keeps nothing
 * of that collection and the delete goes on, as it would have before the
 * trash; any other failure is the delete's.
 */
export async function tolerantly<T>(
  tx: TransactionContext,
  read: () => Promise<T | undefined>
): Promise<T | undefined> {
  if (
    tx.savepoint === undefined ||
    tx.rollbackToSavepoint === undefined ||
    tx.releaseSavepoint === undefined
  ) {
    // No savepoints (TiDB's, through the MySQL adapter): a failed statement
    // there undoes only itself, so the same failures are passed over
    // without one, and the transaction goes on.
    try {
      return await read();
    } catch (error) {
      if (missingSchemaObject(error) === undefined) throw error;
      return undefined;
    }
  }
  await tx.savepoint(SAVEPOINT);
  try {
    const value = await read();
    await tx.releaseSavepoint(SAVEPOINT);
    return value;
  } catch (error) {
    await tx.rollbackToSavepoint(SAVEPOINT);
    await tx.releaseSavepoint(SAVEPOINT);
    // Only a table or column the database does not have is passed over;
    // any other failure fails the delete, rather than leave what other
    // entries held to it unkept without a word.
    if (missingSchemaObject(error) === undefined) throw error;
    return undefined;
  }
}

/**
 * How a field of another collection can point at the entry: through a
 * junction, through a column of its own, or not at all. The entry's own
 * collection's junctions to itself are the entry's own record's.
 */
function pointsBy(
  source: RegistryRow,
  field: CapturedField,
  input: { collection: string; tableName: string }
): "links" | "column" | undefined {
  if (usesJunctionTable(field)) {
    // A field group keeps a many-to-many as a list on its own row, which no
    // foreign key reaches: the delete leaves it as it is.
    if (source.kind === "fieldGroup") return undefined;
    if (optionOf(field, "target") !== input.collection) return undefined;
    // A collection's junction to itself holds the entry on both sides; its
    // own side is the entry's own record's. Only where the two link columns
    // are one name (a table named as its slug) is there no other side.
    const { sourceColumn, targetColumn } = junctionLinkColumnsOf(
      source.tableName,
      input.collection
    );
    return source.tableName === input.tableName && sourceColumn === targetColumn
      ? undefined
      : "links";
  }
  return singleRelationTarget(field) === input.collection
    ? "column"
    : undefined;
}

/** What a capture of the references to one entry is given. */
interface IncomingInput {
  collection: string;
  tableName: string;
  entryId: string;
  tableExists: (table: string) => Promise<boolean>;
  /** Every field group's definition, read on the transaction. */
  fieldGroups: readonly FieldGroupDefinition[];
  /** How the database compares ids (`idFolding`), which junction rows are matched by. */
  fold: (id: string) => string;
}

/** One field of another entity that can point at the entry, and how. */
interface PointingField {
  field: CapturedField;
  /** The field's name, which the definitions know it by. */
  name: string;
  /** Its column, which a statement names: the name in snake case. */
  column: string;
  by: "links" | "column";
}

/** The fields of `source` that can point at the entry; none read yet. */
function pointingFieldsOf(
  source: RegistryRow,
  input: IncomingInput
): PointingField[] {
  return fieldsStoredOnRow(storedFields(source.fields)).flatMap(field => {
    const by =
      typeof field.name === "string"
        ? pointsBy(source, field, input)
        : undefined;
    if (by === undefined) return [];
    const name = String(field.name);
    return [{ field, name, column: toSnakeCase(name), by }];
  });
}

/**
 * The rows of `source` whose single relation column `name` holds the entry:
 * on the entity's own rows, or, translated, on its rows per language. Each
 * is read under its own savepoint, so the one that has no such column costs
 * the other nothing.
 */
async function incomingColumn(
  tx: TransactionContext,
  source: RegistryRow,
  pointing: Pick<PointingField, "name" | "column">,
  input: IncomingInput
): Promise<KeptIncoming | undefined> {
  const { name, column } = pointing;
  const ids =
    (await tolerantly(tx, () =>
      incomingOwnRows(tx, source, column, input.entryId)
    )) ?? [];
  const languageRows =
    (await tolerantly(tx, () =>
      incomingLanguageRows(tx, source, column, input.entryId, input.tableExists)
    )) ?? [];
  if (ids.length === 0 && languageRows.length === 0) return undefined;
  // The column is what a restore's statement names; the field, what it is
  // checked against in the definitions then.
  return {
    kind: "column",
    table: source.tableName,
    column,
    ids,
    ...(languageRows.length === 0 ? {} : { languageRows }),
    source: sourceOf(source, name),
  };
}

/** What one field of `source` holds pointing at the entry. */
function incomingThrough(
  tx: TransactionContext,
  source: RegistryRow,
  pointing: PointingField,
  input: IncomingInput
): Promise<KeptIncoming | undefined> {
  if (pointing.by === "column") {
    return incomingColumn(tx, source, pointing, input);
  }
  return tolerantly(tx, () =>
    incomingLinks(
      tx,
      source,
      pointing.field,
      { slug: input.collection, entryId: input.entryId },
      input
    )
  );
}

/**
 * What every other entry holds pointing at `entryId` of `collection`, whose
 * own table is `tableName`.
 */
export async function captureIncoming(
  tx: TransactionContext,
  input: IncomingInput
): Promise<KeptIncoming[]> {
  const kept: KeptIncoming[] = [];
  for (const source of await entitiesOn(tx, input.fieldGroups)) {
    // Only the fields that can point at the entry are read, and only an
    // entity with one is asked whether its table is there: a delete costs a
    // query per relation to this collection, not one per collection.
    const pointing = pointingFieldsOf(source, input);
    if (pointing.length === 0) continue;
    // An entity whose table is not there yet holds nothing.
    if (!(await input.tableExists(source.tableName))) continue;
    for (const each of pointing) {
      const found = await incomingThrough(tx, source, each, input);
      if (found !== undefined) kept.push(found);
    }
  }
  return kept;
}
