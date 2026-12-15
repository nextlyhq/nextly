/**
 * The entries a delete takes with the entry it moves to the trash: those of collections whose
 * relation deletes its entries with their target (`cascade`), at every depth, read on the
 * delete's transaction before it removes anything.
 *
 * Only a relation the database itself deletes through counts: its foreign key is read from the
 * catalogue (`cascadingKeys`), as the database will act on it, so a relation that says `cascade`
 * but has no key (a code-first collection's) takes nothing, and nothing is kept that the delete
 * leaves standing. A key from a table that is no collection's own (an entry's rows per language,
 * a junction) is the entry's own record's, kept with it already.
 *
 * Each entry is kept whole, as the trashed entry is (`captureEntry`), in the order found, and its
 * row is locked for update as it is found, so a save of it waits for the delete. A cycle is followed once. A delete that would
 * take more than `MAX_MEMBERS` entries, or reach deeper than `MAX_DEPTH`, is refused before
 * anything is removed, rather than keeping only part of it.
 *
 * @module domains/trash/capture-deleted-with
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { NextlyError } from "../../errors/nextly-error";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { DeletedWithMember } from "../../schemas/trash";
import { cascadingKeys } from "../collections/services/entry-still-referenced";
import { querySqlRows } from "../schema/pipeline/classifier/count-helpers";
import type { SupportedDialect } from "../schema/services/runtime-schema-generator";

import { captureEntry, type CaptureEntryInput } from "./capture-entry";
import { storedFields } from "./capture-incoming";
import { holdsPendingEdits } from "./pending-edits";

/** The most entries one delete may take with it into the trash. */
const MAX_MEMBERS = 500;

/**
 * The deepest a delete may follow relations that delete with their target.
 * MySQL deletes through a chain of at most 14 foreign keys, and each entry's
 * rows per language and links are one more below it, so 13 is the deepest
 * every database deletes through: deeper is refused on each alike, before
 * anything is removed, rather than failing on MySQL alone.
 */
const MAX_DEPTH = 13;

/** A collection, as the walk reads it: by its own table. */
interface CollectionAtTable {
  slug: string;
  id: string | undefined;
  fields: CaptureEntryInput["fields"];
}

/** Every collection, by its own table, read on `tx`. */
async function collectionsByTable(
  tx: TransactionContext
): Promise<Map<string, CollectionAtTable>> {
  const rows = await tx.select<{
    id: string | number | null;
    slug: string;
    tableName: string;
    fields: unknown;
  }>("dynamic_collections", {
    columns: ["id", "slug", "tableName", "fields"],
  });
  return new Map(
    rows.map(row => [
      row.tableName,
      {
        slug: row.slug,
        id: row.id === null ? undefined : String(row.id),
        fields: storedFields(row.fields),
      },
    ])
  );
}

/** An entry the walk has reached: its table and id. */
interface Reached {
  tableName: string;
  entryId: string;
}

/** What the capture reads besides the transaction. */
type CaptureContext = Pick<
  CaptureEntryInput,
  "fieldGroupTables" | "fieldGroups" | "tableExists"
> & { dialect: SupportedDialect };

/**
 * The lock a cascade's rows are found under, held to the end of the delete's
 * transaction: on PostgreSQL and MySQL each row is locked for update as it is
 * found, so a save of it waits for the delete rather than committing after
 * its copy is taken and before the database deletes it, which would lose the
 * save. On MySQL a locking read also reads the rows as they stand, not the
 * transaction's first snapshot. SQLite runs one writing transaction at a
 * time, so no save can come between.
 */
function lockForUpdate(dialect: SupportedDialect): SQL {
  return dialect === "sqlite" ? sql`` : sql` FOR UPDATE`;
}

/** The ids of `key.table`'s rows pointing at `parent` through `key.column`, each locked. */
async function rowsPointingAt(
  reads: TransactionContext,
  dialect: SupportedDialect,
  key: { table: string; column: string },
  parent: Reached
): Promise<string[]> {
  const rows = await querySqlRows<{ id: string | number }>(
    reads.getDrizzle(),
    dialect,
    sql`SELECT ${sql.identifier("id")} FROM ${sql.identifier(key.table)}
        WHERE ${sql.identifier(key.column)} = ${parent.entryId}${lockForUpdate(dialect)}`
  );
  return rows.map(row => String(row.id));
}

/**
 * The member `entryId` of `child`'s table, kept whole as the trashed entry is:
 * only the rows the database removes with it (its own row, its rows per
 * language, its links). Its field-group rows and its records in core tables
 * (media usage, pins, version marks) have no key, stay where they are, and
 * are not put back; whether it held unpublished edits is noted instead.
 * Undefined where its row cannot be read.
 */
async function captureMember(
  reads: TransactionContext,
  context: CaptureContext,
  child: CollectionAtTable & { tableName: string },
  entryId: string
): Promise<DeletedWithMember | undefined> {
  const captured = await captureEntry(reads, {
    ...context,
    collection: child.slug,
    tableName: child.tableName,
    entryId,
    fields: child.fields,
  });
  if (captured === undefined) return undefined;
  const removed = new Set([
    child.tableName,
    `${child.tableName}${STORAGE_FORMAT.companionSuffix}`,
  ]);
  return {
    collection: child.slug,
    ...(child.id === undefined ? {} : { collectionId: child.id }),
    tableName: child.tableName,
    entryId,
    stored: {
      tables: captured.tables.filter(kept => removed.has(kept.table)),
      links: captured.links,
      languageRevisions: captured.languageRevisions,
      // What other entries held pointing at it, which the delete cleared or
      // removed: put back as the entry's own is.
      incoming: captured.incoming,
      ...(holdsPendingEdits(captured) ? { pendingEdits: true as const } : {}),
    },
  };
}

/** The walk's state: what it has kept, and every entry it has reached. */
interface Walk {
  root: Reached;
  depth: number;
  members: DeletedWithMember[];
  seen: Set<string>;
}

/**
 * Marks `entryId` of `table` reached; false where it was already. Refuses a
 * new entry past the walk's bounds: asked only of an entry not reached yet,
 * so a cycle closing, or a last level with nothing below it, never counts
 * as one too deep.
 */
function reach(walk: Walk, table: string, entryId: string): boolean {
  const seenKey = `${table}\u0000${entryId}`;
  if (walk.seen.has(seenKey)) return false;
  walk.seen.add(seenKey);
  if (walk.depth > MAX_DEPTH) {
    throw tooMuch(walk.root, walk.members.length, walk.depth);
  }
  if (walk.members.length >= MAX_MEMBERS) {
    throw tooMuch(walk.root, walk.members.length + 1, walk.depth);
  }
  return true;
}

/**
 * The entries deleting `root` takes with it, each kept whole, in the order
 * found, so each comes after what it is deleted with. `reads` is the view the
 * delete's capture reads through (current rows, on MySQL too).
 */
export async function captureDeletedWith(
  tx: TransactionContext,
  reads: TransactionContext,
  root: Reached,
  context: CaptureContext
): Promise<DeletedWithMember[]> {
  const walk: Walk = {
    root,
    depth: 1,
    members: [],
    seen: new Set([`${root.tableName}\u0000${root.entryId}`]),
  };
  let collections: Map<string, CollectionAtTable> | undefined;
  for (let level = [root]; level.length > 0; walk.depth += 1) {
    const next: Reached[] = [];
    for (const parent of level) {
      for (const key of await cascadingKeys(
        tx.getDrizzle(),
        context.dialect,
        parent.tableName
      )) {
        collections ??= await collectionsByTable(tx);
        const child = collections.get(key.table);
        if (child === undefined) continue;
        next.push(
          ...(await takeChildren(walk, reads, context, {
            child: { ...child, tableName: key.table },
            key,
            parent,
          }))
        );
      }
    }
    level = next;
  }
  return walk.members;
}

/**
 * The entries of `child`'s table pointing at `parent` through `key`, each
 * reached for the first time kept on the walk; answers them, to walk on from.
 */
async function takeChildren(
  walk: Walk,
  reads: TransactionContext,
  context: CaptureContext,
  at: {
    child: CollectionAtTable & { tableName: string };
    key: { table: string; column: string };
    parent: Reached;
  }
): Promise<Reached[]> {
  const taken: Reached[] = [];
  for (const entryId of await rowsPointingAt(
    reads,
    context.dialect,
    at.key,
    at.parent
  )) {
    if (!reach(walk, at.key.table, entryId)) continue;
    const member = await captureMember(reads, context, at.child, entryId);
    // Found and locked, so the cascade deletes it; a row the trash cannot
    // read is never deleted for good in its place.
    if (member === undefined) throw notReadable(walk.root, at.child.slug);
    walk.members.push(member);
    taken.push({ tableName: at.key.table, entryId });
  }
  return taken;
}

/** The refusal of a delete that would take an entry the trash cannot read. */
function notReadable(root: Reached, collection: string): NextlyError {
  return NextlyError.conflict({
    message: `Deleting this entry would also delete an entry of "${collection}" that the trash cannot read, so nothing was deleted.`,
    logContext: {
      reason: "trash-deleted-with-unreadable",
      table: root.tableName,
      entryId: root.entryId,
      collection,
    },
  });
}

/** The refusal of a delete that would take more into the trash than it keeps whole. */
function tooMuch(root: Reached, count: number, depth: number): NextlyError {
  return NextlyError.conflict({
    message: `Deleting this entry would also delete more than ${MAX_MEMBERS} other entries, or entries more than ${MAX_DEPTH} relations away, which the trash does not keep whole. Delete some of them first.`,
    logContext: {
      reason: "trash-deleted-with-too-many",
      table: root.tableName,
      entryId: root.entryId,
      count,
      depth,
    },
  });
}
