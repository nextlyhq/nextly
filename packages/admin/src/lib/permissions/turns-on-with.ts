/**
 * The role editor's answer to a permission given: the permissions that turn
 * on with it, as their declarations say (`turnsOnWith`). A plugin permission
 * that narrows what a role may do with a collection (a page editor's switch)
 * is on for a role an admin raises to Can edit, as it was for every role that
 * could edit when it first appeared; the admin can turn it off after.
 *
 * Only a permission the change GIVES turns another on, and only one the role
 * did not hold before: taking a permission away turns nothing off, and a
 * switch the admin turned off stays off while other changes are made.
 *
 * @module lib/permissions/turns-on-with
 */
import type { Permission } from "@admin/types/ui/form";

/** A permission as the server spells it: `<action>-<resource>`. */
function storedSlug(
  permission: Pick<Permission, "action" | "resource">
): string {
  return `${permission.action}-${permission.resource}`;
}

/**
 * `next`, with every permission turned on that a permission given between
 * `previous` and `next` turns on, and that `previous` did not hold.
 */
export function withTurnedOn(
  permissions: readonly Permission[],
  previous: readonly string[],
  next: readonly string[]
): string[] {
  const before = new Set(previous);
  const given = new Set(
    permissions
      .filter(
        permission => next.includes(permission.id) && !before.has(permission.id)
      )
      .map(storedSlug)
  );
  if (given.size === 0) return [...next];
  const result = new Set(next);
  for (const permission of permissions) {
    if (before.has(permission.id) || result.has(permission.id)) continue;
    if (permission.turnsOnWith?.some(slug => given.has(slug))) {
      result.add(permission.id);
    }
  }
  return [...result];
}
