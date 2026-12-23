/**
 * Move an entry to the trash, on the delete's own transaction: every row it
 * stores is copied into one trash record before the delete removes them, so
 * the delete goes on exactly as before and every read path, which reads the
 * entry's tables, finds it gone without a filter it could forget.
 *
 * A database that has no trash table yet (`nextly migrate` creates it) keeps
 * deletes permanent, as they were, and says so once. The entries such a
 * delete takes with the entry are still found, asked about and locked as the
 * trash finds them, so the delete sweeps them as it would have, with nothing
 * kept.
 *
 * @module domains/trash/move-to-trash
 */
import { randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { lockingReads } from "../../database/locking-reads";
import { getService } from "../../di/service-access";
import type { RevalidationIntent } from "../../revalidation/types";
import {
  TRASH_TABLE,
  type DeletedWithMember,
  type KeptRow,
} from "../../schemas/trash";
import { mergeIntents } from "../data/held-effects/held-writes";
import type { FieldGroupRegistryService } from "../field-groups/services/field-group-registry-service";
import type { SupportedDialect } from "../schema/services/runtime-schema-generator";
import {
  sweepDeletedDocument,
  type DashboardTables,
} from "../versions/entity-teardown";
import { VersionsRepository } from "../versions/versions-repository";
import { sanitizedChange } from "../webhooks/envelope";
import {
  sensitiveFieldPaths,
  type SensitiveFieldSource,
} from "../webhooks/sensitive-fields";
import { removeDeletedDocumentReviewStates } from "../workflows/review-state-cleanup";

import { captureDeletedWith } from "./capture-deleted-with";
import { captureEntry, type CapturedField } from "./capture-entry";
import { fieldHasReadRule } from "./field-read-rule";
import { idChunks } from "./id-chunks";
import { keptColumn } from "./kept-values";
import { requiredTargets } from "./put-back-order";
import { referrerIntents, registryLookup } from "./referrers";
import { idFolding, idHeld, relationColumnsOf } from "./restore-relations";
import { trashActorColumns } from "./trash-actor";

/** How long an item stays in the trash before it leaves for good. */
export const TRASH_KEEP_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest a list's label is kept, in characters. */
const MAX_LABEL = 255;

/** The fields a list's label is taken from, the first with a value. */
export const TRASH_LABEL_FIELDS = ["title", "name", "slug"] as const;

/** Whether a core table is in the database, asked on a transaction. */
export interface TrashTableProbe {
  tableExistsThrough(tx: TransactionContext, table: string): Promise<boolean>;
  getCapabilities(): { dialect: SupportedDialect };
}

/** Where the once-only notice of a database without the trash goes. */
export interface TrashLogger {
  warn(message: string, context?: Record<string, unknown>): void;
}

/** What one entry's move to the trash needs to know. */
export interface MoveEntryToTrashInput {
  collection: string;
  tableName: string;
  entryId: string;
  fields: readonly CapturedField[];
  /**
   * The schema with its field groups expanded, as the deleted event reads it:
   * the document is kept without the values it strips (hidden and password
   * fields, at any depth), so a restore's event can never carry them.
   */
  sensitiveFields: readonly SensitiveFieldSource[];
  /** The entry in the shape a read gives it, as its deleted event carries it. */
  document: Record<string, unknown>;
  /** The collection's registry id, which a restore checks it still has. */
  collectionId?: string;
  /** Who deleted it, as the delete records it. */
  actor: RequestActor;
  /** The person's name, where a person deleted it. */
  actorName?: string | null;
  /** When it was deleted; now unless a test fixes the clock. */
  now?: Date;
  /**
   * Whether the caller may delete `entryIds` of `collection`, each in the
   * languages it holds, asked of the entries the delete takes as they are
   * found: one it may not delete is refused before anything is written
   * (`captureDeletedWith`). Left out for trusted code, which is not asked.
   */
  mayDeleteWith?: (
    collection: string,
    entryIds: readonly string[]
  ) => Promise<boolean>;
}

/** Whether the entry went to the trash, and its record's id when it did. */
export type MoveEntryToTrashResult =
  | {
      trashed: true;
      trashId: string;
      /**
       * The cached reads of the entries the delete takes with it, for the
       * delete to drop once it commits, as it drops the entry's own.
       */
      deletedWithRevalidation?: RevalidationIntent;
      /**
       * The entries the delete takes with it, for the delete to sweep as it
       * sweeps the entry (`sweepTaken`) once its own row is gone.
       */
      taken: TakenEntry[];
    }
  | {
      trashed: false;
      /** As for a trashed entry: the cached reads to drop, where any. */
      deletedWithRevalidation?: RevalidationIntent;
      /**
       * As for a trashed entry: the entries the delete takes with it, which
       * the delete sweeps, and whose lives end with it, since nothing keeps
       * them. Empty where the entry's row is not there.
       */
      taken: TakenEntry[];
    };

/** An entry a delete took with it: its collection, its id, and its field-group rows by table. */
export interface TakenEntry {
  collection: string;
  entryId: string;
  groupRows: { table: string; ids: string[] }[];
}

/**
 * Sweeps each entry a delete took with it as the delete sweeps the entry: its
 * field-group rows (nothing deletes them through a key, and a unique value in
 * one would stay taken), its unpublished versions (working drafts and
 * recovery points, which no prune of durable versions reaches), its version
 * pins and markers, readers' dashboard pins
 * of it, its record of the media it used (`sweepDeletedDocument`), its
 * review state, and its translation records (`forgetTranslations`), so no
 * list, count, stage or unique value holds an entry that is gone, and no
 * deleted text outlives the trash record. Each is kept in the record and put
 * back by a restore, but for translation suggestions, which the delete of an
 * entry forgets too. Called once the delete's own row is gone, beside the
 * entry's own sweep, so a delete refused after the copy leaves them all.
 */
export async function sweepTaken(
  tx: TransactionContext,
  taken: readonly TakenEntry[],
  tables: DashboardTables,
  /**
   * Removes what is recorded of an entry's translations on `tx`: the delete's
   * own teardown of the entry, handed in so the two are one.
   */
  forgetTranslations: (collection: string, entryId: string) => Promise<void>
): Promise<void> {
  for (const each of taken) {
    // Exactly the rows kept for it, by id.
    for (const { table, ids } of each.groupRows) {
      for (const part of idChunks(ids)) {
        await tx.delete(table, {
          and: [{ column: "id", op: "IN", value: part }],
        });
      }
    }
    const ref = {
      scopeKind: "collection" as const,
      scopeSlug: each.collection,
      entryId: each.entryId,
    };
    // Its unpublished versions, as the delete removes the entry's own.
    const versions = new VersionsRepository(tx);
    await versions.deleteAllWorkingDrafts(ref);
    await versions.deleteAutosaves(ref);
    await sweepDeletedDocument(tx, ref, tables);
    await removeDeletedDocumentReviewStates(tx, ref);
    await forgetTranslations(each.collection, each.entryId);
  }
}

let warnedNoTrash = false;

/**
 * What a list names the item by, and the field it came from: its title,
 * else its name, else its slug, as text, cut to the column's length. A field
 * with a read rule of its own is passed over: the list is shown to whoever
 * may read the collection, and the rule cannot be judged for a row that is
 * gone. The field is kept, so a list judges the label again under the
 * field's rules as they are when it is read. Exported for a restore's
 * refusal, which names an entry by the same rule a list does.
 */
export function trashLabelOf(
  collection: string,
  document: Record<string, unknown>,
  fields: readonly CapturedField[]
): { label: string; field: string } | undefined {
  for (const key of TRASH_LABEL_FIELDS) {
    if (fieldHasReadRule(collection, key, fields)) continue;
    const value = document[key];
    if (typeof value === "string" && value.trim() !== "") {
      return {
        label: value.length > MAX_LABEL ? value.slice(0, MAX_LABEL) : value,
        field: key,
      };
    }
  }
  return undefined;
}

/**
 * Copy every row of `input.entryId` into a trash record on `tx`, before the
 * delete removes them. Answers `trashed: false`, with nothing written, where
 * the database has no trash table yet, and where the entry's row is not there.
 * The entries the delete takes with it, through relations the database deletes
 * with their target, are kept in the same record (`captureDeletedWith`);
 * where the caller may not delete one of their collections
 * (`input.mayDeleteWith`), the delete is refused, with nothing written. With
 * no trash table they are found, asked about and locked all the same, and
 * answered as `taken`, though nothing keeps them.
 */
export async function moveEntryToTrash(
  tx: TransactionContext,
  db: TrashTableProbe,
  input: MoveEntryToTrashInput,
  logger?: TrashLogger
): Promise<MoveEntryToTrashResult> {
  // A catalogue read on the delete's own connection: a statement against a
  // missing table would abort the transaction on PostgreSQL.
  const keeps = await db.tableExistsThrough(tx, TRASH_TABLE);
  if (!keeps) warnNoTrashOnce(logger);
  // Every field group's table and definition, read on the delete's
  // transaction as the delete's own walk reads the tables.
  const registry: FieldGroupRegistryService = getService(
    "fieldGroupRegistryService"
  );
  const fieldGroups = await registry.getAllDefinitionsOn(tx.getDrizzle());
  // The rows as they stand now, which the delete removes: on MySQL a plain
  // read answers from the transaction's first snapshot, and would keep an
  // older copy than the one deleted if a save committed since.
  const reads = lockingReads(tx, db.getCapabilities().dialect);
  const captured = await captureEntry(reads, {
    collection: input.collection,
    tableName: input.tableName,
    entryId: input.entryId,
    fields: input.fields,
    fieldGroupTables: fieldGroups.map(group => group.tableName),
    fieldGroups,
    tableExists: table => db.tableExistsThrough(tx, table),
    dialect: db.getCapabilities().dialect,
  });
  if (captured === undefined) return { trashed: false, taken: [] };
  // What the delete takes with the entry, through relations the database
  // deletes with their target, kept whole beside it, so one restore brings
  // them all back. Read before anything is removed; refused, before then,
  // where it is more than the trash keeps whole.
  const own = captured.tables.find(kept => kept.table === input.tableName);
  // The id as the row stores it, not as the delete was asked: where the
  // database compares ids without case (MySQL), the walk finds rows by their
  // stored spelling and would otherwise take the entry for one of the entries
  // deleted with it, and a restore would not know a relation to it for one
  // to the group.
  const entryId = storedId(own) ?? input.entryId;
  const { members: deletedWith, revalidation } = await captureDeletedWith(
    tx,
    reads,
    {
      tableName: input.tableName,
      entryId,
      slug: input.collection,
      // What the entry's own required relations name, which a restore puts
      // back before it.
      needs: requiredTargets(
        own,
        relationColumnsOf(
          { tableName: input.tableName, fields: input.fields },
          []
        ),
        idFolding(db.getCapabilities().dialect)
      ),
    },
    {
      fieldGroupTables: fieldGroups.map(group => group.tableName),
      fieldGroups,
      tableExists: table => db.tableExistsThrough(tx, table),
      dialect: db.getCapabilities().dialect,
      // Each other collection it reaches is asked as it is found, before any
      // of its entries is read or named.
      ...(input.mayDeleteWith === undefined
        ? {}
        : { mayDeleteWith: input.mayDeleteWith }),
      // With nothing kept, only to ask and lock.
      ...(keeps ? {} : { askOnly: true }),
    }
  );
  // Every other entry whose reference to the entry, or to one deleted with
  // it, the delete clears or removes: its cached reads drop with the
  // delete's, once it commits. Read through the delete's own transaction, as
  // current rows like the capture's: a link committed after a MySQL
  // transaction's snapshot is one the capture found, and the entry holding it
  // must be judged on the same rows, registry included.
  const referrers = await referrerIntents(
    reads,
    [
      ...(captured.incoming ?? []),
      ...deletedWith.flatMap(member => member.stored.incoming ?? []),
    ],
    await registryLookup(reads, table => db.tableExistsThrough(tx, table))
  );
  const dropped = mergeIntents([revalidation, ...referrers]);
  const found = {
    ...(dropped === undefined ? {} : { deletedWithRevalidation: dropped }),
    taken: takenOf(
      deletedWith,
      new Set(fieldGroups.map(group => group.tableName))
    ),
  };
  if (!keeps) return { trashed: false, ...found };
  const trashedAt = input.now ?? new Date();
  const trashId = randomUUID();
  // Hidden and password values left out, as every delivery leaves them out:
  // the copy kept, and the label a list shows, are both taken from it.
  const document = sanitizedChange({
    data: input.document,
    sensitiveFields: sensitiveFieldPaths(input.sensitiveFields),
  }).data;
  const labelled = trashLabelOf(input.collection, document, input.fields);
  await tx.insert(TRASH_TABLE, {
    id: trashId,
    kind: "entry",
    scopeSlug: input.collection,
    collectionId: input.collectionId ?? null,
    itemId: entryId,
    label: labelled?.label ?? null,
    stored: {
      ...captured,
      ...(deletedWith.length === 0 ? {} : { deletedWith }),
      ...(input.collectionId === undefined
        ? {}
        : { collectionId: input.collectionId }),
      ...(labelled === undefined ? {} : { labelField: labelled.field }),
      document,
    },
    storageKey: null,
    madePrivate: false,
    ...trashActorColumns(input.actor, input.actorName ?? null),
    // Set once the delete records its history event, below the copy.
    deletedEventId: null,
    trashedAt,
    purgeAt: new Date(trashedAt.getTime() + TRASH_KEEP_DAYS * DAY_MS),
  });
  return { trashed: true, trashId, ...found };
}

/**
 * Says once per process that this database's deletes are permanent: it has
 * no trash table yet.
 */
function warnNoTrashOnce(logger: TrashLogger | undefined): void {
  if (warnedNoTrash) return;
  warnedNoTrash = true;
  logger?.warn(
    "Deleted entries are removed for good: this database has no trash yet. Run `nextly migrate` to keep them in the trash for 30 days.",
    { table: TRASH_TABLE }
  );
}

/**
 * Each entry the walk found, as the delete sweeps it: its collection, its id,
 * and the ids of its rows in each field group's table (`groupTables`).
 */
function takenOf(
  deletedWith: readonly DeletedWithMember[],
  groupTables: ReadonlySet<string>
): TakenEntry[] {
  return deletedWith.map(member => ({
    collection: member.collection,
    entryId: member.entryId,
    groupRows: member.stored.tables
      .filter(kept => groupTables.has(kept.table))
      .map(kept => ({
        table: kept.table,
        ids: kept.rows.flatMap(row => {
          const id = idHeld(keptColumn(row, "id"));
          return id === undefined ? [] : [id];
        }),
      })),
  }));
}

/** The id an entry's own kept row stores, as text. */
function storedId(
  own: { rows: readonly KeptRow[] } | undefined
): string | undefined {
  const row = own?.rows.at(0);
  return row === undefined ? undefined : idHeld(keptColumn(row, "id"));
}

/**
 * Record on the trash record `trashId` the history event that recorded its
 * entry's deletion, on the delete's own transaction: the life a restore goes
 * on with, and whose history retention keeps while the entry is in the trash.
 */
export async function noteTrashedEntryDeletion(
  tx: TransactionContext,
  trashId: string,
  deletedEventId: string
): Promise<void> {
  await tx.update(
    TRASH_TABLE,
    { deletedEventId },
    { and: [{ column: "id", op: "=", value: trashId }] }
  );
}

/**
 * Takes back the trash copy a delete made, on the delete's own transaction,
 * where the delete then removed nothing: the entry was not deleted, so it
 * is not in the trash either.
 */
export async function withdrawTrashCopy(
  tx: TransactionContext,
  trashId: string
): Promise<void> {
  await tx.delete(TRASH_TABLE, {
    and: [{ column: "id", op: "=", value: trashId }],
  });
}
