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
 * - members go back in an order in which each comes after the members its
 *   required relations name, and a relation that may be empty, to a member not
 *   back yet, is written once every member is back;
 * - a link from a surviving entry is judged unchanged without the links the
 *   same delete removed.
 *
 * @module domains/trash/restore-members
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type {
  DeletedWithMember,
  KeptIncoming,
  KeptRow,
} from "../../schemas/trash";
import { expandComponentFields } from "../webhooks/expand-component-fields";
import { sensitiveFieldPaths } from "../webhooks/sensitive-fields";

import { keptColumn } from "./kept-values";
import { putBackLanguageRevisions } from "./language-revisions";
import { putBackIncoming, putBackLinks } from "./put-back-references";
import {
  clearGone,
  goneTargets,
  idHeld,
  relationColumnsOf,
  targetKey,
  type RelationColumns,
} from "./restore-relations";
import type {
  RestoreCollection,
  RestoreDeps,
  RestoreField,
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
  /** Its relation fields that must hold a value, whose column takes no empty one. */
  required: ReadonlySet<string>;
}

/** The names of `fields` that must hold a value. */
export function requiredFieldsOf(
  fields: readonly RestoreField[]
): ReadonlySet<string> {
  return new Set(
    fields.flatMap(field =>
      "required" in field &&
      field.required === true &&
      typeof field.name === "string"
        ? [field.name]
        : []
    )
  );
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
      throw NextlyError.conflict({
        message: `This entry was deleted together with an entry of "${kept.collection}", and that collection is gone, was made again, or stores its entries elsewhere now, so they cannot be restored.`,
        logContext: {
          trashId,
          member: kept.entryId,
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
      required: requiredFieldsOf(collection.fields),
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

/** The members a required relation of `member`'s own row names, by {@link targetKey}. */
function requiredTargetsOf(member: RestoreMember): string[] {
  const own = member.kept.stored.tables.find(
    kept => kept.table === member.kept.tableName
  );
  const targets = member.columns.get(member.kept.tableName);
  if (own === undefined || targets === undefined) return [];
  return own.rows.flatMap(row =>
    [...targets].flatMap(([column, { field, slug }]) => {
      const id = member.required.has(field)
        ? idHeld(keptColumn(row, column))
        : undefined;
      return id === undefined ? [] : [targetKey(slug, id)];
    })
  );
}

/**
 * `members` in an order to put them back in: each after the members its
 * required relations name, otherwise in the order found. A cycle of required
 * relations cannot have been stored, so it is not met; were it, the rest keep
 * the order found.
 */
export function inPutBackOrder(
  members: readonly RestoreMember[]
): RestoreMember[] {
  const keyOf = (member: RestoreMember) =>
    targetKey(member.slug, member.kept.entryId);
  const inGroup = new Set(members.map(keyOf));
  const needs = new Map(
    members.map(member => [
      member,
      requiredTargetsOf(member).filter(
        key => inGroup.has(key) && key !== keyOf(member)
      ),
    ])
  );
  const placed = new Set<string>();
  const order: RestoreMember[] = [];
  let left = [...members];
  while (left.length > 0) {
    const next =
      left.find(member =>
        (needs.get(member) ?? []).every(key => placed.has(key))
      ) ?? left[0];
    order.push(next);
    placed.add(keyOf(next));
    left = left.filter(member => member !== next);
  }
  return order;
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

  constructor(restoring: readonly { slug: string; id: string }[]) {
    this.notBack = new Set(
      restoring.map(entry => targetKey(entry.slug, entry.id))
    );
  }

  /** `slug`'s entry `id` is back. */
  arrived(slug: string, id: string): void {
    this.notBack.delete(targetKey(slug, id));
  }

  /** Empties, on `row` of `table`, each relation to an entry not back yet, to write later. */
  hold(
    table: string,
    row: Record<string, unknown>,
    columns: RelationColumns,
    required: ReadonlySet<string>
  ): void {
    const targets = columns.get(table);
    const rowId = row.id;
    if (targets === undefined) return;
    if (typeof rowId !== "string" && typeof rowId !== "number") return;
    for (const [column, { field, slug }] of targets) {
      const id = idHeld(row[column]);
      if (id === undefined || required.has(field)) continue;
      if (!this.notBack.has(targetKey(slug, id))) continue;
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
export function removedWithIn(
  restoring: readonly { id: string; tableName: string }[],
  tableName: string
): Set<string> {
  return new Set(
    restoring.filter(entry => entry.tableName === tableName).map(e => e.id)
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
  put(
    tx: TransactionContext,
    table: string,
    rows: Record<string, unknown>[]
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
}

/**
 * Each member's rows, in put-back order, with each relation to a target gone
 * since emptied, as the entry's own are, and each to an entry of the group not
 * back yet held back; then the relations held back. Answers the fields
 * emptied, by `<collection>.<field>`.
 */
async function putBackMemberRows(
  tx: TransactionContext,
  members: readonly RestoreMember[],
  context: MemberPutBackContext
): Promise<Set<string>> {
  const cleared = new Set<string>();
  for (const member of members) {
    const { kept, collection, columns } = member;
    const gone = await goneTargets(
      tx,
      kept.stored,
      columns,
      context.targetTables,
      context.restoring
    );
    for (const table of kept.stored.tables) {
      const rows = table.rows.map(row => {
        const back = context.writer.back(table.table, row, {
          ...collection,
          slug: member.slug,
        });
        for (const field of clearGone(table.table, back, columns, gone)) {
          cleared.add(`${member.slug}.${field}`);
        }
        context.held.hold(table.table, back, columns, member.required);
        return back;
      });
      await context.writer.put(tx, table.table, rows);
    }
    await putBackLanguageRevisions(
      tx,
      context.deps.adapter.getCapabilities().dialect,
      `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`,
      kept.stored.languageRevisions ?? []
    );
    context.held.arrived(member.slug, kept.entryId);
  }
  await context.held.write(tx);
  return cleared;
}

/**
 * Each member put back after the entry's own rows, in passes, so nothing is
 * asked of a member not back yet:
 * 1. every member's rows ({@link putBackMemberRows});
 * 2. every member's own many-to-many links;
 * 3. what other entries held pointing at each member, where that still holds.
 * Answers the fields emptied, and how many links or references could not be
 * put back.
 */
export async function putBackMembers(
  tx: TransactionContext,
  members: readonly RestoreMember[],
  context: MemberPutBackContext
): Promise<MembersPutBack> {
  const ordered = inPutBackOrder(members);
  const cleared = await putBackMemberRows(tx, ordered, context);
  let leftOut = 0;
  for (const { kept } of ordered) {
    for (const links of kept.stored.links) {
      leftOut += await putBackLinks(
        tx,
        context.deps.adapter,
        links,
        kept.entryId,
        context.targetTables.get(links.targetSlug)
      );
    }
  }
  for (const { kept, slug } of ordered) {
    const still = context.holds.get(targetKey(slug, kept.entryId));
    if (still === undefined) continue;
    leftOut += await putBackIncoming(
      tx,
      context.deps.adapter,
      othersOnly(kept.stored.incoming ?? [], kept.tableName, kept.entryId),
      kept.entryId,
      still,
      removedWithIn(context.restoring, kept.tableName)
    );
  }
  return { cleared, leftOut };
}

/**
 * The entry's own many-to-many links, and what other entries held pointing
 * at it where that still holds; answers how many could not be put back.
 */
export async function putBackEntryReferences(
  tx: TransactionContext,
  deps: Pick<RestoreDeps, "adapter">,
  record: TrashRecord,
  targetTables: ReadonlyMap<string, string | undefined>,
  holds: (kept: KeptIncoming) => boolean,
  removedWith: ReadonlySet<string>
): Promise<number> {
  let leftOut = 0;
  for (const links of record.stored.links) {
    leftOut += await putBackLinks(
      tx,
      deps.adapter,
      links,
      record.itemId,
      targetTables.get(links.targetSlug)
    );
  }
  return (
    leftOut +
    (await putBackIncoming(
      tx,
      deps.adapter,
      othersOnly(
        record.stored.incoming ?? [],
        record.stored.tables[0]?.table,
        record.itemId
      ),
      record.itemId,
      holds,
      removedWith
    ))
  );
}
