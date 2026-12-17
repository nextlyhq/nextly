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
 * The seeder files each one it creates under the trash's own group
 * (`TRASH_PERMISSION_GROUP`), and only a row so filed is the trash's: a row
 * of the same name made any other way (by hand through the permissions API,
 * or by a review workflow's step before the trash existed) keeps its grants,
 * and the trash refuses that collection until it is renamed or deleted.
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

/**
 * The group the seeder files the trash's own permissions under: the mark that
 * tells one it made from a row of the same name made any other way.
 */
export const TRASH_PERMISSION_GROUP = "trash";

/** Whether a stored permission row is one the trash's own seeding made. */
export function isTrashSeededRow(permission: {
  owner: string | null;
  group: string | null;
}): boolean {
  return (
    permission.owner === null && permission.group === TRASH_PERMISSION_GROUP
  );
}
