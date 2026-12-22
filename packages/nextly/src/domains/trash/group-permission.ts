/**
 * The one rule a group in the trash is judged by: an entry and the entries a
 * relation deletes with it are deleted, restored and removed for good
 * together, so a caller may do any of the three only where they may do it to
 * every collection the group holds. Each act asks its own question of each
 * collection (a delete the collection's delete gate, a restore or an emptying
 * the trash's permission), and this module refuses alike for all three:
 * before anything is written, the whole group, naming no collection in the
 * answer.
 *
 * @module domains/trash/group-permission
 */
import { NextlyError } from "../../errors/nextly-error";

/** What is done to a group. */
export type TrashGroupAction = "delete" | "restore" | "empty";

/**
 * Refuses `action` on a group, before anything is written, where the caller
 * may not do it to one of `collections`: each asked once (`mayAct`), however
 * many of its entries the group holds. The refusal names none of them, one
 * of which the caller may not be allowed to read; those lacking go to the
 * log, under `logContext`.
 */
export async function requireGroupGranted(
  action: TrashGroupAction,
  collections: Iterable<string>,
  mayAct: (collection: string) => Promise<boolean>,
  logContext: Record<string, unknown>
): Promise<void> {
  const lacking: string[] = [];
  for (const collection of new Set(collections)) {
    if (!(await mayAct(collection))) lacking.push(collection);
  }
  if (lacking.length === 0) return;
  throw NextlyError.trashGroupNotGranted({
    action,
    logContext: {
      ...logContext,
      reason: `${action}-group-not-granted`,
      lacking,
    },
  });
}
