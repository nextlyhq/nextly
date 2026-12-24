/**
 * The activity rows an entry's removal from the trash for good writes.
 *
 * Both are written in the transaction of the batch that removed the
 * entries (`removeFromTrash`), after its deletes: the rows commit with the
 * removal, a batch rolled back leaves none, and a row that cannot be written
 * rolls the batch back, so nothing leaves the trash unrecorded.
 *
 * - An emptying, by a person, an API key or the site's own code, records each
 *   entry it removed as a delete of that entry, as a bulk delete records each
 *   entry it deletes (`recordMutationActivity`): its actor, its collection,
 *   its id and the label the trash kept as its title, never a value it held.
 *   Each entry its deletion took with it, which goes for good with it, gets
 *   its own row too. The row's `trash` fact, `emptied`, tells it apart from
 *   the delete that moved the entry into the trash.
 * - The daily clean-up records each batch it removed as one System row
 *   (`system-run`, `trash-purge`): how many entries, counted by collection.
 *
 * @module domains/trash/trash-removal-activity
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import type { ActivityWriteDb } from "../../services/dashboard/activity-log-service";
import {
  finishSystemRun,
  openSystemRun,
  type SystemRunTarget,
} from "../audit/system-run";
import { recordEntryActivity } from "../webhooks/record-mutation-event";

import type {
  CollectionNow,
  DeletedWithEntry,
  TrashListItem,
} from "./trash-records";

/** The title the clean-up's row carries. */
const PURGE_TITLE = "Trash clean-up";

/**
 * Record the entries an emptying removed, as `actor`, on the batch's
 * transaction `tx`: one delete row per entry, as a bulk delete writes them,
 * and one for each entry its deletion took with it (`deletedWith`, by record
 * id), which goes for good with it. Who gets a row is the content trail's
 * rule, asked rather than restated: a person or a key gets their own, the
 * site's code its one System row per start, and a write inside a system run
 * is counted into the run.
 */
export async function recordEmptied(
  tx: TransactionContext,
  removed: readonly TrashListItem[],
  actor: RequestActor,
  deletedWith: ReadonlyMap<string, readonly DeletedWithEntry[]>,
  /**
   * The collection each entry is in now: a rename since the delete moved
   * that collection's activity rows to its slug now, so these join them. One
   * gone since, or not looked up, is recorded under the slug it was kept by.
   */
  collectionsNow: ReadonlyMap<
    DeletedWithEntry,
    CollectionNow | undefined
  > = new Map()
): Promise<void> {
  for (const item of removed) {
    await recordEntryActivity(tx, {
      action: "delete",
      collection: item.scopeSlug,
      entryId: item.itemId,
      // The entry is gone: its row is titled by the label the trash kept,
      // and carries none of its values.
      data: {},
      ...(item.label === null ? {} : { title: item.label }),
      trash: "emptied",
      actor,
    });
    // Each entry it took, under its collection's slug now, with no title:
    // the trash kept no label for it, and none of its values.
    for (const member of deletedWith.get(item.id) ?? []) {
      await recordEntryActivity(tx, {
        action: "delete",
        collection: collectionsNow.get(member)?.slug ?? member.collection,
        entryId: member.entryId,
        data: {},
        trash: "emptied",
        actor,
      });
    }
  }
}

/**
 * Record one batch of the daily clean-up on its transaction `tx`, as one
 * System row on `target`'s database: how many entries it removed, counted by
 * collection. A batch that removed nothing is never handed here.
 */
export async function recordPurged(
  target: SystemRunTarget,
  tx: TransactionContext,
  removed: readonly TrashListItem[]
): Promise<void> {
  const run = await openSystemRun(
    { kind: "trash-purge", title: PURGE_TITLE, actor: { kind: "system" } },
    target,
    // Its row is written in the batch's transaction or not at all, so there
    // is no run in progress to find after a death.
    { marker: "none" }
  );
  for (const item of removed) run.count("deleted", item.scopeSlug);
  await finishSystemRun(run, "finished", {
    tx: tx.getDrizzle<ActivityWriteDb>(),
    record: "if-changed",
  });
}
