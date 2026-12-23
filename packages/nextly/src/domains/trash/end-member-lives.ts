/**
 * The history of each entry a trashed entry's deletion took with it, ended
 * when the trash removes it for good.
 *
 * The delete records its deletion for the trashed entry alone. The entries
 * its database took with it (`TrashedEntry.deletedWith`) keep their history
 * open while they are in the trash, so a restore, which puts them back with
 * the group, needs nothing of it, and retention keeps it whatever the
 * activity log's window. Once the trash removes the record for good, by an
 * emptying or the daily clean-up, those entries are gone for good with it,
 * and their lives end there: each gets a `deleted` event, recorded as core
 * records any deletion (`recordWriteEvent`), which stamps every event of
 * that life, so retention removes them once the window has passed, as it
 * does a deleted entry's (`pruneContentEventsSafely`).
 *
 * A delete on a database with no trash table yet keeps nothing, so the
 * entries it takes are gone for good at once: their lives end in the
 * delete's own transaction, by the same record (`recordLivesEnded`).
 *
 * @module domains/trash/end-member-lives
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { recordWriteEvent } from "../content-events/write-event";

import { idsPresent } from "./put-back-references";
import { idFolding, type IdFold } from "./restore-relations";
import type {
  DeletedWithEntry,
  RemovedMembers,
  TrashListItem,
} from "./trash-records";

/** Who removed the records, as the removal's activity rows name them. */
export interface MemberLivesEndedBy {
  actor: RequestActor;
  /** The person's display name, where the removal has one. */
  personName?: string | null;
}

/**
 * Those of `entries` whose id a row of their collection holds again now: an
 * entry made since under the id lives a life of its own, which a deletion
 * recorded now would end with the earlier one. One of a collection gone
 * since has no row to hold it. Read a table at a time, ids compared as the
 * database compares them (`fold`): on MySQL an entry made since under the id
 * in other case holds it, and its read answers its own spelling.
 */
async function heldAgain(
  tx: TransactionContext,
  entries: readonly DeletedWithEntry[],
  collectionsNow: RemovedMembers["collectionsNow"],
  fold: IdFold
): Promise<Set<DeletedWithEntry>> {
  const byTable = new Map<string, DeletedWithEntry[]>();
  for (const entry of entries) {
    const table = collectionsNow.get(entry)?.tableName;
    if (table === undefined) continue;
    byTable.set(table, [...(byTable.get(table) ?? []), entry]);
  }
  const held = new Set<DeletedWithEntry>();
  for (const [table, inTable] of byTable) {
    const present = new Set(
      [
        ...(await idsPresent(
          tx,
          table,
          inTable.map(entry => entry.entryId)
        )),
      ].map(fold)
    );
    for (const entry of inTable) {
      if (present.has(fold(entry.entryId))) held.add(entry);
    }
  }
  return held;
}

/**
 * End the life of each entry `removed`'s records took with them at their
 * deletion, on `tx`, the transaction that removed the records, after its
 * deletes: the events commit or roll back with the removal, and one that
 * cannot be written rolls the removal back, so no entry leaves the trash
 * with its history open.
 *
 * Each is recorded as `by`, under its collection's slug now
 * (`members.collectionsNow`), where a rename since the delete moved its
 * history; one gone since keeps the slug the trash kept. One whose id an
 * entry holds again now is left as it is (`heldAgain`).
 */
export async function endMemberLives(
  tx: TransactionContext,
  adapter: Pick<DrizzleAdapter, "getCapabilities">,
  removed: readonly TrashListItem[],
  members: RemovedMembers,
  by: MemberLivesEndedBy
): Promise<void> {
  const ending = removed.flatMap(
    item => members.deletedWith.get(item.id) ?? []
  );
  if (ending.length === 0) return;
  const held = await heldAgain(
    tx,
    ending,
    members.collectionsNow,
    idFolding(adapter.getCapabilities().dialect)
  );
  await recordLivesEnded(
    tx,
    adapter,
    ending
      .filter(member => !held.has(member))
      .map(member => ({
        slug: members.collectionsNow.get(member)?.slug ?? member.collection,
        entryId: member.entryId,
      })),
    by
  );
}

/**
 * End the life of each of `entries`, gone for good, on `tx`: one `deleted`
 * event each, as `by`, recorded as core records any deletion
 * (`recordWriteEvent`), which stamps every event of that life. One that
 * cannot be written fails the transaction, so nothing goes for good with its
 * history open.
 */
export async function recordLivesEnded(
  tx: TransactionContext,
  adapter: Pick<DrizzleAdapter, "getCapabilities">,
  entries: readonly { slug: string; entryId: string }[],
  by: MemberLivesEndedBy
): Promise<void> {
  for (const entry of entries) {
    await recordWriteEvent(
      tx,
      { adapter },
      {
        subject: { kind: "collection", slug: entry.slug, id: entry.entryId },
        kind: "deleted",
        actor: by.actor,
        personName: by.personName ?? null,
      }
    );
  }
}
