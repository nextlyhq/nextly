/**
 * The trash's two permission actions on every collection: bringing a
 * deleted entry back (`restore-<collection>`) and removing deleted entries
 * for good (`empty-<collection>`).
 *
 * Named once, for each place that must agree on them: the seeder that
 * creates them, the workflow validator that keeps a review step from making
 * a permission under the same name, and the trash service that asks them.
 * Light on purpose: it imports nothing, so a workflow definition can read it.
 *
 * @module domains/trash/trash-actions
 */

/** The action of `restore-<collection>`. */
export const TRASH_RESTORE_ACTION = "restore";

/** The action of `empty-<collection>`. */
export const TRASH_EMPTY_ACTION = "empty";

/** Both, as a workflow step may not ask for either. */
export const TRASH_ACTIONS: ReadonlySet<string> = new Set([
  TRASH_RESTORE_ACTION,
  TRASH_EMPTY_ACTION,
]);
