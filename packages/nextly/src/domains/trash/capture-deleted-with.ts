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
 * Each entry is kept whole, as the trashed entry is (`captureEntry`), in the order found, so a
 * restore puts each back after what it points at. A cycle is followed once. A delete that would
 * take more than `MAX_MEMBERS` entries, or reach deeper than `MAX_DEPTH`, is refused before
 * anything is removed, rather than keeping only part of it.
 *
 * @module domains/trash/capture-deleted-with
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";

import { NextlyError } from "../../errors/nextly-error";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { DeletedWithMember } from "../../schemas/trash";
import { cascadingKeys } from "../collections/services/entry-still-referenced";
import { querySqlRows } from "../schema/pipeline/classifier/count-helpers";
import type { SupportedDialect } from "../schema/services/runtime-schema-generator";

import { captureEntry, type CaptureEntryInput } from "./capture-entry";
import { currentReadLock, storedFields } from "./capture-incoming";

/** The most entries one delete may take with it into the trash. */
export const MAX_MEMBERS = 500;

/** The deepest a delete may follow relations that delete with their target. */
export const MAX_DEPTH = 15;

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

/**
 * The entries deleting `root` takes with it, each kept whole, in the order found. `reads` is the
 * view the delete's capture reads through (current rows, on MySQL too).
 */
export async function captureDeletedWith(
  tx: TransactionContext,
  reads: TransactionContext,
  root: Reached,
  context: Pick<
    CaptureEntryInput,
    "fieldGroupTables" | "fieldGroups" | "tableExists"
  > & { dialect: SupportedDialect }
): Promise<DeletedWithMember[]> {
  const members: DeletedWithMember[] = [];
  const seen = new Set([`${root.tableName}\u0000${root.entryId}`]);
  let collections: Map<string, CollectionAtTable> | undefined;
  let level: Reached[] = [root];
  for (let depth = 1; level.length > 0; depth += 1) {
    const next: Reached[] = [];
    for (const parent of level) {
      const keys = await cascadingKeys(
        tx.getDrizzle(),
        context.dialect,
        parent.tableName
      );
      for (const key of keys) {
        collections ??= await collectionsByTable(tx);
        const child = collections.get(key.table);
        if (child === undefined) continue;
        const rows = await querySqlRows<{ id: string | number }>(
          reads.getDrizzle(),
          context.dialect,
          // A current read, locked on MySQL as the rest of the capture is: a
          // row moved under the parent since the transaction's snapshot is
          // still one the cascade will delete, and must be found and kept.
          sql`SELECT ${sql.identifier("id")} FROM ${sql.identifier(key.table)}
              WHERE ${sql.identifier(key.column)} = ${parent.entryId}${currentReadLock(reads)}`
        );
        for (const row of rows) {
          const entryId = String(row.id);
          const seenKey = `${key.table}\u0000${entryId}`;
          if (seen.has(seenKey)) continue;
          seen.add(seenKey);
          // Asked only of an entry not reached yet, so a cycle closing, or a
          // last level with nothing below it, never counts as one too deep.
          if (depth > MAX_DEPTH) throw tooMuch(root, members.length, depth);
          if (members.length >= MAX_MEMBERS) {
            throw tooMuch(root, members.length + 1, depth);
          }
          const captured = await captureEntry(reads, {
            ...context,
            collection: child.slug,
            tableName: key.table,
            entryId,
            fields: child.fields,
          });
          if (captured === undefined) continue;
          // Only the rows the database removes with it: its own row and its
          // rows per language, and its links (junction rows). Its field-group
          // rows and its records in core tables (media usage, pins, version
          // marks) have no key, stay where they are, and are not put back.
          const removed = new Set([
            key.table,
            `${key.table}${STORAGE_FORMAT.companionSuffix}`,
          ]);
          members.push({
            collection: child.slug,
            ...(child.id === undefined ? {} : { collectionId: child.id }),
            tableName: key.table,
            entryId,
            stored: {
              tables: captured.tables.filter(kept => removed.has(kept.table)),
              links: captured.links,
              languageRevisions: captured.languageRevisions,
              // What other entries held pointing at it, which the delete
              // cleared or removed: put back as the entry's own is.
              incoming: captured.incoming,
            },
          });
          next.push({ tableName: key.table, entryId });
        }
      }
    }
    level = next;
  }
  return members;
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
