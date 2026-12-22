/**
 * The entries a cascade deleted with a trashed entry, put back with it in one
 * restore.
 *
 * The trash record keeps each such entry (a member) beside the entry deleted.
 * A restore puts the whole group back or none of it:
 * - each member's collection is found as it is now, by the registry id it was
 *   kept with, so a rename since still finds it;
 * - a relation to any entry of the group is never taken for one to an entry
 *   deleted since, though that entry is not back yet when it is asked;
 * - the entry and its members go back in the order {@link putBackOrder}
 *   answers, each after the entries its required relations name, and a
 *   relation that may be empty, to an entry not back yet, is written once
 *   every one is back;
 * - a link from a surviving entry is judged unchanged without the links the
 *   same delete removed.
 *
 * @module domains/trash/restore-members
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { isUniqueViolation } from "../../database/errors";
import { NextlyError } from "../../errors";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type {
  DeletedWithMember,
  KeptIncoming,
  KeptRow,
  TrashedEntry,
} from "../../schemas/trash";
import { expandComponentFields } from "../webhooks/expand-component-fields";
import { sensitiveFieldPaths } from "../webhooks/sensitive-fields";

import { putBackLanguageRevisions } from "./language-revisions";
import {
  putBackOrder,
  requiredTargets,
  type PutBackNode,
} from "./put-back-order";
import { putBackIncoming, putBackLinks } from "./put-back-references";
import {
  danglingJsonReferences,
  jsonRelationColumnsOf,
  type JsonRelationColumns,
} from "./restore-json-relations";
import {
  clearGone,
  goneTargets,
  idHeld,
  relationColumnsOf,
  targetKey,
  type IdFold,
  type RelationColumns,
} from "./restore-relations";
import type {
  RestoreCollection,
  RestoreDeps,
  RestoreFieldGroup,
} from "./restore-types";
import type { TrashRecord } from "./trash-records";

/** An entry the deletion took with the trashed one, and its collection as it is now. */
export interface RestoreMember {
  kept: DeletedWithMember;
  /** Its collection's slug now: the new one where it was renamed since the delete. */
  slug: string;
  collection: RestoreCollection;
  /** Its fields' hidden and password paths, which a conflict never shows the value of. */
  sensitive: ReadonlySet<string>;
  /** Its relation columns, by table, as its collection has them now. */
  columns: RelationColumns;
  /** Its relations kept as a JSON list of ids, by table, as its collection has them now. */
  jsonColumns: JsonRelationColumns;
}

/**
 * The entries `record`'s deletion took with it, each with its collection as it
 * is now: refused, writing nothing, where one's collection is gone, was made
 * again, or stores its entries elsewhere, as the entry's own is, since putting
 * back only part of what was deleted together would leave relations pointing
 * at nothing.
 */
export async function membersOf(
  collectionOf: RestoreDeps["collectionOf"],
  record: TrashRecord,
  groups: readonly RestoreFieldGroup[],
  trashId: string
): Promise<RestoreMember[]> {
  const members: RestoreMember[] = [];
  for (const kept of record.stored.deletedWith ?? []) {
    const collection = await collectionOf(kept.collection, kept.collectionId);
    const same =
      collection !== undefined &&
      collection.tableName === kept.tableName &&
      (kept.collectionId === undefined ||
        collection.id === undefined ||
        collection.id === kept.collectionId);
    if (!same) {
      // The collection is not named: a gone one is asked no permission
      // before this, so the caller may not be allowed to read it.
      throw NextlyError.conflict({
        message:
          "This entry was deleted together with entries of another collection, and that collection is gone, was made again, or stores its entries elsewhere now, so they cannot be restored.",
        logContext: {
          trashId,
          member: kept.entryId,
          collection: kept.collection,
          reason: "restore-member-collection-changed",
        },
      });
    }
    const fields = await expandComponentFields(collection.fields, slug =>
      Promise.resolve(groups.find(group => group.slug === slug)?.fields ?? null)
    );
    members.push({
      kept,
      slug: collection.slug,
      collection,
      sensitive: new Set(sensitiveFieldPaths(fields)),
      columns: relationColumnsOf(collection, groups),
      jsonColumns: jsonRelationColumnsOf(
        collection,
        groups,
        STORAGE_FORMAT.companionSuffix
      ),
    });
  }
  return members;
}

/**
 * The collections of `members` the caller may not read, asked on the pool
 * before the restore's transaction: a value of theirs is never shown.
 */
export async function membersUnread(
  deps: Pick<RestoreDeps, "mayReadDeleted">,
  members: readonly RestoreMember[]
): Promise<Set<string>> {
  const unread = new Set<string>();
  for (const member of members) {
    if (deps.mayReadDeleted && !(await deps.mayReadDeleted(member.slug))) {
      unread.add(member.slug);
    }
  }
  return unread;
}

/** A member as a record of its own, for the checks a record is asked. */
export function memberRecord(
  record: TrashRecord,
  member: RestoreMember
): TrashRecord {
  return {
    ...record,
    scopeSlug: member.slug,
    itemId: member.kept.entryId,
    // Only its rows are asked of; it carries no document or references of its own.
    stored: { ...member.kept.stored, incoming: [], document: {} },
  };
}

/** Every entry one restore brings back: the trashed entry, then each deleted with it. */
export function restoringOf(
  record: TrashRecord,
  members: readonly RestoreMember[]
): { slug: string; id: string; tableName: string }[] {
  return [
    {
      slug: record.scopeSlug,
      id: record.itemId,
      tableName: record.stored.tables[0]?.table ?? "",
    },
    ...members.map(member => ({
      slug: member.slug,
      id: member.kept.entryId,
      tableName: member.kept.tableName,
    })),
  ];
}

/** `member` as an entry of the group to order: its key, and what its required relations name. */
function memberNode(
  member: RestoreMember,
  fold: IdFold
): PutBackNode<RestoreMember> {
  return {
    item: member,
    key: targetKey(member.slug, member.kept.entryId, fold),
    needs: requiredTargets(
      member.kept.stored.tables.find(
        kept => kept.table === member.kept.tableName
      ),
      member.columns,
      fold
    ),
  };
}

/** A relation written once every member is back: the row, its column and the id. */
interface HeldBack {
  table: string;
  rowId: string | number;
  column: string;
  value: string;
}

/**
 * The relations to entries of the group not back yet, held back as each row is
 * put back and written once they all are. Only a row with its own id holds a
 * relation with a foreign key (a collection's own row), and only a relation
 * that may be empty is held back; a required one is met by the order.
 */
export class HeldRelations {
  private readonly notBack: Set<string>;
  private readonly held: HeldBack[] = [];

  /** `fold` is how the database compares ids, so any spelling of one is known. */
  constructor(
    restoring: readonly { slug: string; id: string }[],
    private readonly fold: IdFold
  ) {
    this.notBack = new Set(
      restoring.map(entry => targetKey(entry.slug, entry.id, fold))
    );
  }

  /** `slug`'s entry `id` is back. */
  arrived(slug: string, id: string): void {
    this.notBack.delete(targetKey(slug, id, this.fold));
  }

  /** Empties, on `row` of `table`, each relation to an entry not back yet, to write later. */
  hold(
    table: string,
    row: Record<string, unknown>,
    columns: RelationColumns
  ): void {
    const targets = columns.get(table);
    const rowId = row.id;
    if (targets === undefined) return;
    if (typeof rowId !== "string" && typeof rowId !== "number") return;
    for (const [column, { slug, required }] of targets) {
      const id = idHeld(row[column]);
      if (id === undefined || required) continue;
      if (!this.notBack.has(targetKey(slug, id, this.fold))) continue;
      this.held.push({ table, rowId, column, value: id });
      row[column] = null;
    }
  }

  /** Writes every relation held back. */
  async write(tx: TransactionContext): Promise<void> {
    for (const each of this.held) {
      await tx.update(
        each.table,
        { [each.column]: each.value },
        { and: [{ column: "id", op: "=", value: each.rowId }] }
      );
    }
  }
}

/**
 * The ids of the entries of `tableName` the restore brings back: links to them
 * from a surviving entry were removed by the same delete, not by an editor.
 */
function removedWithIn(
  restoring: readonly { id: string; tableName: string }[],
  tableName: string | undefined,
  fold: IdFold
): Set<string> {
  return new Set(
    restoring
      .filter(entry => entry.tableName === tableName)
      .map(entry => fold(entry.id))
  );
}

/**
 * What other entries held pointing at the entry, without the entry's own
 * rows: a relation of the entry to itself is in its own kept rows, put back
 * with them, so it is neither written again nor counted as not put back.
 */
function othersOnly(
  incoming: readonly KeptIncoming[],
  ownTable: string | undefined,
  entryId: string
): KeptIncoming[] {
  return incoming.flatMap(kept => {
    if (kept.kind !== "column" || kept.table !== ownTable) return [kept];
    const ids = kept.ids.filter(id => id !== entryId);
    const languageRows = (kept.languageRows ?? []).filter(
      row => row.parent !== entryId
    );
    if (ids.length === 0 && languageRows.length === 0) return [];
    const { languageRows: _kept, ...rest } = kept;
    return [
      {
        ...rest,
        ids,
        ...(languageRows.length === 0 ? {} : { languageRows }),
      },
    ];
  });
}

/** How the restore writes a kept row: made ready, then put in its table. */
export interface RowWriter {
  back(
    table: string,
    row: KeptRow,
    collection: RestoreCollection & { slug: string }
  ): Record<string, unknown>;
  /**
   * Puts `rows` back into `table`. `own` marks the entry's own table, whose
   * row is never passed over as there already: another save under its id
   * then fails the write, and the whole restore with it.
   */
  put(
    tx: TransactionContext,
    table: string,
    rows: Record<string, unknown>[],
    own: boolean
  ): Promise<void>;
}

/** What putting the members back did: the relation fields it emptied, and what it left out. */
export interface MembersPutBack {
  cleared: Set<string>;
  leftOut: number;
}

/** What putting the members back reads besides them. */
export interface MemberPutBackContext {
  deps: Pick<RestoreDeps, "adapter">;
  writer: RowWriter;
  targetTables: ReadonlyMap<string, string | undefined>;
  /** Whether each reference to a member still holds, by {@link targetKey} of the member. */
  holds: ReadonlyMap<string, (kept: KeptIncoming) => boolean>;
  restoring: readonly { slug: string; id: string; tableName: string }[];
  held: HeldRelations;
  /** How the database compares ids ({@link idFolding}). */
  fold: IdFold;
  /** The members' collections the caller may not read ({@link membersUnread}), never named. */
  unread: ReadonlySet<string>;
}

/** What a field of an entry the deletion took is labelled under, where its collection is not named. */
const DELETED_WITH_LABEL = "deletedWith";

/**
 * How a restore's answer names a field of an entry the deletion took: under
 * its collection's slug where the caller may read that collection, and under
 * `deletedWith` where it may not, so no answer names a collection the caller
 * may not read.
 */
export function memberFieldLabel(
  slug: string,
  unread: ReadonlySet<string>
): (field: string) => string {
  const under = unread.has(slug) ? DELETED_WITH_LABEL : slug;
  return field => `${under}.${field}`;
}

/**
 * An entry put back by {@link putBackKept}: the deleted entry itself, whose
 * rows a restore writes as it writes each member's.
 */
export interface EntryPutBack {
  slug: string;
  id: string;
  collection: RestoreCollection;
  stored: Pick<
    TrashedEntry,
    "tables" | "languageRevisions" | "links" | "incoming"
  >;
  columns: RelationColumns;
  jsonColumns: JsonRelationColumns;
  /** Whether each reference to it that another entry held still holds; undefined puts none back. */
  holds: ((kept: KeptIncoming) => boolean) | undefined;
}

/**
 * One step of the put-back: its own table, and how a field it empties is
 * named (a member's under its collection).
 */
type PutBackStep = EntryPutBack & {
  ownTable: string | undefined;
  label: (field: string) => string;
  /** Whether a refusal may name its collection: the caller may read it. */
  named: boolean;
};

/** `member` as a step of the put-back. */
function memberStep(
  member: RestoreMember,
  context: MemberPutBackContext
): PutBackStep {
  return {
    slug: member.slug,
    id: member.kept.entryId,
    collection: member.collection,
    stored: member.kept.stored,
    columns: member.columns,
    jsonColumns: member.jsonColumns,
    holds: context.holds.get(
      targetKey(member.slug, member.kept.entryId, context.fold)
    ),
    ownTable: member.kept.tableName,
    label: memberFieldLabel(member.slug, context.unread),
    named: !context.unread.has(member.slug),
  };
}

/**
 * `step`'s rows, each as the writer gives it, with each relation to a target
 * gone since emptied and each to an entry not back yet held back; then each
 * language's counter, changer and change time, which its rows were put back
 * without. Adds the fields emptied to `cleared`.
 */
async function putBackKept(
  tx: TransactionContext,
  step: PutBackStep,
  context: MemberPutBackContext,
  cleared: Set<string>
): Promise<void> {
  const { stored, collection, columns } = step;
  const gone = await goneTargets(
    tx,
    stored,
    columns,
    context.targetTables,
    context.restoring,
    context.fold
  );
  for (const table of stored.tables) {
    const rows = table.rows.map(row => {
      const back = context.writer.back(table.table, row, {
        ...collection,
        slug: step.slug,
      });
      for (const field of clearGone(
        table.table,
        back,
        columns,
        gone,
        context.fold
      )) {
        cleared.add(step.label(field));
      }
      context.held.hold(table.table, back, columns);
      return back;
    });
    const own = table.table === step.ownTable;
    try {
      await context.writer.put(tx, table.table, rows, own);
    } catch (error) {
      // The checks found the id free, so an entry saved under it since (or
      // with a unique value it holds) committed between them and this write:
      // refused as a conflict, and the transaction undoes what was written.
      if (
        own &&
        isUniqueViolation(context.deps.adapter.getCapabilities().dialect, error)
      ) {
        throw savedMeanwhile(step);
      }
      throw error;
    }
  }
  await putBackLanguageRevisions(
    tx,
    context.deps.adapter.getCapabilities().dialect,
    `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`,
    stored.languageRevisions ?? []
  );
}

/** The refusal of a restore whose entry, or one deleted with it, was saved again while it ran. */
function savedMeanwhile(step: PutBackStep): NextlyError {
  return NextlyError.conflict({
    // An entry of a collection the caller may not read is not named, nor is
    // its id; the log keeps both.
    message: step.named
      ? `An entry was saved in "${step.slug}" under the id "${step.id}", or with a unique value it holds, while it was being restored, so nothing was restored. Restore it again to see what is in the way.`
      : "An entry was saved under the id of an entry deleted together with this one, or with a unique value it holds, while they were being restored, so nothing was restored. Restore it again to see what is in the way.",
    logContext: {
      entryId: step.id,
      collection: step.slug,
      reason: "restore-id-taken",
    },
  });
}

/**
 * The deleted entry and its members, in the order {@link putBackOrder}
 * answers, each marked back once its rows are; then the relations held back.
 * Refused, writing nothing the transaction keeps, where required relations of
 * the group name each other, which no order can put back: the delete refuses
 * such a group, so only a record kept before it did, or a group whose
 * collections were made to require each other since, can meet this.
 */
async function putBackRows(
  tx: TransactionContext,
  members: readonly RestoreMember[],
  context: MemberPutBackContext,
  entry: EntryPutBack
): Promise<{ cleared: Set<string>; ordered: PutBackStep[] }> {
  const placed = putBackOrder<{ step: PutBackStep }>([
    {
      item: {
        step: {
          ...entry,
          ownTable: entry.stored.tables[0]?.table,
          label: field => field,
          // The collection the caller asked to restore from.
          named: true,
        },
      },
      key: targetKey(entry.slug, entry.id, context.fold),
      needs: requiredTargets(
        entry.stored.tables.find(
          kept => kept.table === entry.collection.tableName
        ),
        entry.columns,
        context.fold
      ),
    },
    ...members.map(member => ({
      ...memberNode(member, context.fold),
      item: { step: memberStep(member, context) },
    })),
  ]);
  if ("cycle" in placed) {
    throw NextlyError.conflict({
      message:
        "This entry and entries deleted with it each require another of them, so no order can put them back.",
      logContext: {
        entryId: entry.id,
        reason: "restore-required-cycle",
        cycle: placed.cycle.map(({ step }) => step.id),
      },
    });
  }
  const cleared = new Set<string>();
  for (const { step } of placed.order) {
    await putBackKept(tx, step, context, cleared);
    context.held.arrived(step.slug, step.id);
  }
  await context.held.write(tx);
  return { cleared, ordered: placed.order.map(({ step }) => step) };
}

/**
 * The deleted entry and each member put back, in passes, so nothing is asked
 * of an entry not back yet:
 * 1. every row, the entry's own and its members' ({@link putBackRows});
 * 2. every entry's own many-to-many links;
 * 3. what other entries held pointing at each, where that still holds: asked
 *    once every link is back, so a link the same restore puts back is never
 *    taken for one an editor removed;
 * 4. every reference kept in a JSON list whose target is gone since, put back
 *    as it was and counted.
 * Answers the fields emptied, a member's under its collection where the
 * caller may read it ({@link memberFieldLabel}), and how many links or
 * references could not be put back.
 */
export async function putBackMembers(
  tx: TransactionContext,
  members: readonly RestoreMember[],
  context: MemberPutBackContext,
  entry: EntryPutBack
): Promise<MembersPutBack> {
  const { cleared, ordered } = await putBackRows(tx, members, context, entry);
  const adapter = context.deps.adapter;
  let leftOut = 0;
  for (const step of ordered) {
    for (const links of step.stored.links) {
      leftOut += await putBackLinks(
        tx,
        adapter,
        links,
        step.id,
        context.targetTables.get(links.targetSlug),
        context.fold
      );
    }
  }
  for (const step of ordered) {
    if (step.holds === undefined) continue;
    leftOut += await putBackIncoming(
      tx,
      adapter,
      othersOnly(step.stored.incoming ?? [], step.ownTable, step.id),
      step.id,
      step.holds,
      removedWithIn(context.restoring, step.ownTable, context.fold),
      context.fold
    );
  }
  for (const step of ordered) {
    leftOut += await danglingJsonReferences(
      tx,
      step.stored,
      step.jsonColumns,
      context.targetTables,
      context.fold
    );
  }
  return { cleared, leftOut };
}
