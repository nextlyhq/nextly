/**
 * What a role based on a built-in preset holds (`PluginRole.basedOn`).
 *
 * Pure: the seeder reads the preset role's stored permissions and every
 * stored permission's id, and this decides the role's set from them. Kept
 * apart from the seeder so the one property that makes such a role safe to
 * keep in step at every start, that it never holds more than the preset plus
 * what it names, is decided in one place and tested without a database.
 *
 * @module plugins/roles/derive-role
 */

import type { PluginRoleExclusion } from "../contributions";

/** A permission a role holds, as the role-permission service lists it. */
export interface HeldPermission {
  id: string;
  action: string;
  resource: string;
}

/** What a role based on a preset changes about it. */
export interface PresetNarrowing {
  without: readonly PluginRoleExclusion[];
  /** Added after `without`: `${action}-${resource}` slugs. */
  permissionSlugs: readonly string[];
}

/**
 * Whether `exclusions` leave `permission` out: one naming its resource, and
 * either no actions or its action among them. Compared without case, as the
 * presets judge a plugin's spelling and as MySQL compares stored slugs.
 */
function leftOut(
  permission: Pick<HeldPermission, "action" | "resource">,
  exclusions: readonly PluginRoleExclusion[]
): boolean {
  const resource = permission.resource.toLowerCase();
  const action = permission.action.toLowerCase();
  return exclusions.some(
    exclusion =>
      exclusion.resource.toLowerCase() === resource &&
      (exclusion.actions === undefined ||
        exclusion.actions.some(named => named.toLowerCase() === action))
  );
}

/**
 * The ids of the permissions a role based on a preset holds: each of
 * `preset`'s that `narrowing.without` does not leave out, then each of
 * `narrowing.permissionSlugs` that `stored` (slug to id) knows, each once.
 * A slug no permission is stored under adds nothing, so the role is never
 * given a grant by a name that does not exist yet.
 */
export function derivedPermissionIds(
  preset: readonly HeldPermission[],
  narrowing: PresetNarrowing,
  stored: ReadonlyMap<string, string>
): string[] {
  const ids = new Set<string>();
  for (const permission of preset) {
    if (!leftOut(permission, narrowing.without)) ids.add(permission.id);
  }
  for (const slug of narrowing.permissionSlugs) {
    const id = stored.get(slug);
    if (id !== undefined) ids.add(id);
  }
  return [...ids];
}
