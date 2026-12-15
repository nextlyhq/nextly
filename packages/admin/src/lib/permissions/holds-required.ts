/**
 * Whether the reader holds what a plugin's menu item or page requires: the one
 * reading of `requiredPermission` every link to one and every landing on one
 * shares with the page's own guard (`PermissionGuard`), so none of them offers
 * what the page would refuse.
 *
 * @module lib/permissions/holds-required
 */

/** One permission, or a list of which any one is enough. */
export type RequiredPermission = string | string[];

/**
 * Nothing required is open to everyone. An empty list is not that: it is any
 * one of no permissions, so it is closed, as the guard reads it.
 */
export function holdsRequired(
  required: RequiredPermission | undefined,
  can: (permission: string) => boolean
): boolean {
  if (!required) return true;
  return typeof required === "string"
    ? can(required)
    : required.some(permission => can(permission));
}
