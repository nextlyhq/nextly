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
 * Whether the reader holds the permission named, or any one of those listed.
 * An empty list is any one of no permissions, so nobody holds it.
 */
export function holdsAnyOf(
  required: RequiredPermission,
  can: (permission: string) => boolean
): boolean {
  return typeof required === "string"
    ? can(required)
    : required.some(permission => can(permission));
}

/** The same, where nothing required is open to everyone. */
export function holdsRequired(
  required: RequiredPermission | undefined,
  can: (permission: string) => boolean
): boolean {
  return !required || holdsAnyOf(required, can);
}
