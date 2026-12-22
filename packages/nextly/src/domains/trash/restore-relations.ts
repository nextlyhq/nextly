/**
 * The relations a restore reconciles with what is there now, decided before
 * and checked inside its transaction.
 *
 * - Every row it puts back (the entry's own row, its rows per language, its
 *   field-group rows and theirs) may hold one id in a single relation or
 *   upload column. A target deleted since is put back as nothing, as the
 *   database's `set null` would have left it, rather than refused by the
 *   relation's foreign key on every attempt; the restore names those fields.
 * - What other entities held pointing at the entry is put back only where
 *   the field that held it still exists, under that name, and still points
 *   at this collection: a field renamed, removed or pointed elsewhere since
 *   is not written to by its old name.
 *
 * @module domains/trash/restore-relations
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type {
  IncomingSource,
  KeptIncoming,
  TrashedEntry,
} from "../../schemas/trash";
import { toColumn } from "../i18n/runtime/companion-schema-build";
import { usesJunctionTable } from "../schema/field-rules";
import { fieldsStoredOnRow } from "../schema/services/field-column-descriptor";
import type { SupportedDialect } from "../schema/services/runtime-schema-generator";

import type { CapturedField } from "./capture-entry";
import { singleRelationTarget } from "./capture-incoming";
import { keptColumn } from "./kept-values";
import { idsPresent, relationTargetsOf } from "./put-back-references";

/**
 * A relation column of a kept row: the field it stores, its target, and
 * whether the field must hold a value (its column then takes no empty one, so
 * a restore never holds it back to write later).
 */
interface RelationColumn {
  field: string;
  slug: string;
  required: boolean;
}

/**
 * The names of the fields on a row that must hold a value: read through the
 * same walk the row's columns are built from (`fieldsStoredOnRow`), so a
 * required field inside a group with no name, stored on the row, counts.
 */
export function requiredFieldsOf(
  fields: readonly { name?: unknown; required?: unknown }[]
): ReadonlySet<string> {
  return new Set(
    fieldsStoredOnRow(fields).flatMap(field =>
      field.required === true && typeof field.name === "string"
        ? [field.name]
        : []
    )
  );
}

/**
 * For each table a restore writes, its relation columns, each by the key its
 * kept rows hold it under.
 */
export type RelationColumns = Map<string, Map<string, RelationColumn>>;

/**
 * The relation columns of the entry's own table and of every field group's
 * table, each with its table of rows per language, from the definitions as
 * they are now.
 */
export function relationColumnsOf(
  collection: { tableName: string; fields: readonly CapturedField[] },
  fieldGroups: readonly {
    tableName: string;
    fields: readonly CapturedField[];
  }[]
): RelationColumns {
  const columns: RelationColumns = new Map();
  // Each table's own fields say which of its relations are required: a field
  // group's table by the group's definition, not the collection's.
  const add = (table: string, fields: readonly CapturedField[]) => {
    const targets = relationTargetsOf(fields);
    if (targets.size === 0) return;
    const required = requiredFieldsOf(fields);
    // The entity's own row keys a field by its name; its rows per language
    // by the companion column the name is stored in (`mainPage` in
    // `main_page`), so each table gets the keys its rows hold.
    const keyed = (key: (field: string) => string) =>
      new Map(
        [...targets].map(([field, slug]) => [
          key(field),
          { field, slug, required: required.has(field) },
        ])
      );
    columns.set(
      table,
      keyed(field => field)
    );
    columns.set(`${table}${STORAGE_FORMAT.companionSuffix}`, keyed(toColumn));
  };
  add(collection.tableName, collection.fields);
  for (const group of fieldGroups) add(group.tableName, group.fields);
  return columns;
}

/** Every collection the relation columns point at. */
export function targetSlugsOf(columns: RelationColumns): string[] {
  const slugs = new Set<string>();
  for (const targets of columns.values()) {
    for (const { slug } of targets.values()) slugs.add(slug);
  }
  return [...slugs];
}

/** One id a column holds, as text; undefined for nothing or not one id. */
export function idHeld(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return `${value}`;
  return undefined;
}

/** An id as the database compares it: the same key for every spelling it takes for one. */
export type IdFold = (id: string) => string;

/**
 * How `dialect` compares ids: MySQL compares text without case (its default
 * collation), so an id a relation holds in other case names the same entry
 * there; PostgreSQL and SQLite compare ids as written.
 */
export function idFolding(dialect: SupportedDialect): IdFold {
  return dialect === "mysql" ? id => id.toLowerCase() : id => id;
}

/** The key of a target id, by its collection, as the database compares the id. */
export function targetKey(slug: string, id: string, fold: IdFold): string {
  return `${slug}\u0000${fold(id)}`;
}

/** The ids the kept rows hold in relation columns, by target collection. */
function targetIdsHeld(
  stored: Pick<TrashedEntry, "tables">,
  columns: RelationColumns
): Map<string, Set<string>> {
  const asked = new Map<string, Set<string>>();
  const ask = (slug: string, id: string) => {
    const ids = asked.get(slug) ?? new Set<string>();
    ids.add(id);
    asked.set(slug, ids);
  };
  for (const kept of stored.tables) {
    const targets = columns.get(kept.table);
    if (targets === undefined) continue;
    for (const row of kept.rows) {
      for (const [column, { slug }] of targets) {
        const id = idHeld(keptColumn(row, column));
        if (id !== undefined) ask(slug, id);
      }
    }
  }
  return asked;
}

/**
 * The targets the kept rows name that are gone now, each by
 * {@link targetKey}: asked of each target's table in bounded statements,
 * a table this process does not hold reading as holding nothing. An entry
 * being restored (`restoring`: the trashed entry, and every entry deleted
 * with it) is never gone: it is asked before all of them are back, and a
 * relation to one of them is put back with them.
 */
export async function goneTargets(
  tx: TransactionContext,
  stored: Pick<TrashedEntry, "tables">,
  columns: RelationColumns,
  targetTables: ReadonlyMap<string, string | undefined>,
  restoring: readonly { slug: string; id: string }[],
  fold: IdFold
): Promise<Set<string>> {
  const back = new Set(
    restoring.map(entry => targetKey(entry.slug, entry.id, fold))
  );
  const gone = new Set<string>();
  for (const [slug, held] of targetIdsHeld(stored, columns)) {
    const ids = [...held].filter(id => !back.has(targetKey(slug, id, fold)));
    if (ids.length === 0) continue;
    const table = targetTables.get(slug);
    // As the database spells them; compared as it compares them.
    const present = new Set(
      table === undefined
        ? []
        : [...(await idsPresent(tx, table, ids))].map(fold)
    );
    for (const id of ids) {
      if (!present.has(fold(id))) gone.add(targetKey(slug, id, fold));
    }
  }
  return gone;
}

/**
 * Empties, on a row about to be put back, each relation column whose target
 * is gone; answers the fields it emptied.
 */
export function clearGone(
  table: string,
  row: Record<string, unknown>,
  columns: RelationColumns,
  gone: ReadonlySet<string>,
  fold: IdFold
): string[] {
  const targets = columns.get(table);
  if (targets === undefined) return [];
  const cleared: string[] = [];
  for (const [column, { field, slug }] of targets) {
    const id = idHeld(row[column]);
    if (id !== undefined && gone.has(targetKey(slug, id, fold))) {
      row[column] = null;
      // Named by its field, whichever table's column held it.
      cleared.push(field);
    }
  }
  return cleared;
}

/**
 * The fields of the entity a kept reference came from, as its definition is
 * now: found by its registry id where the reference kept one, so a rename
 * since still finds it, and by its slug otherwise; undefined where gone. The
 * caller looks each entity up once, however many references it kept.
 */
export type EntityFieldsOf = (
  source: IncomingSource
) => Promise<readonly CapturedField[] | undefined>;

/**
 * A kept reference by where it is written, the same on every read of one
 * trash record: the decision is made from one read and applied to the read
 * the transaction locks, so it cannot go by the object.
 */
function incomingKey(kept: KeptIncoming): string {
  const column = kept.kind === "links" ? kept.sourceColumn : kept.column;
  return `${kept.kind}\u0000${kept.table}\u0000${column}`;
}

/**
 * Whether each kept reference from another entity still holds: the field
 * that held it is still there, under that name, and still points at the
 * collection `slug` the entry is restored into, the same way it did. Decided
 * before the transaction, from the definitions as they are now; a reference
 * kept before its source was recorded holds as it was kept.
 */
export async function incomingStillHolding(
  incoming: readonly KeptIncoming[],
  slug: string,
  fieldsOf: EntityFieldsOf
): Promise<(kept: KeptIncoming) => boolean> {
  const holding = new Set<string>();
  for (const kept of incoming) {
    if (kept.source === undefined) {
      holding.add(incomingKey(kept));
      continue;
    }
    const fields = await fieldsOf(kept.source);
    const field = fieldsStoredOnRow(fields ?? []).find(
      each => each.name === kept.source?.field
    );
    if (field === undefined) continue;
    const points =
      kept.kind === "links"
        ? usesJunctionTable(field) &&
          (field.options as { target?: unknown } | undefined)?.target === slug
        : singleRelationTarget(field) === slug;
    if (points) holding.add(incomingKey(kept));
  }
  return kept => holding.has(incomingKey(kept));
}
