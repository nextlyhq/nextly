/**
 * The Content menu group on the collections and Singles the admin lists.
 *
 * Each listed item's `admin.group` is answered as the one group it is listed
 * under (`resolveContentMenuGroup`): its own `group`, else its deprecated
 * `sidebarGroup` named through the site's custom groups. So the admin reads
 * one setting and never names a `sidebarGroup` slug itself. `sidebarGroup`
 * stays in the body as stored, for the readers that place an item by it.
 * An item with no group, or no admin options, is left exactly as it was.
 *
 * @module dispatcher/helpers/content-menu-groups
 */

import {
  namedCustomGroups,
  resolveContentMenuGroup,
  type NamedCustomGroup,
} from "../../collections/config/content-menu-group";
import { container } from "../../di/container";
import type { GeneralSettingsService } from "../../services/general-settings/general-settings-service";

/** The admin options of a listed row, when it carries any as an object. */
function adminOf(
  row: Record<string, unknown>
): Record<string, unknown> | undefined {
  const admin = row.admin;
  return typeof admin === "object" && admin !== null && !Array.isArray(admin)
    ? (admin as Record<string, unknown>)
    : undefined;
}

/**
 * The site's custom groups, the names `sidebarGroup` slugs are shown by.
 * None when the settings service is not registered or cannot be read: the
 * slugs are then shown with a capital first letter, which a missing name
 * has always meant.
 */
async function siteCustomGroups(): Promise<NamedCustomGroup[]> {
  try {
    if (!container.has("generalSettingsService")) return [];
    const settings = container.get<GeneralSettingsService>(
      "generalSettingsService"
    );
    return namedCustomGroups(
      settings.getCustomSidebarGroups(await settings.getSettings())
    );
  } catch {
    return [];
  }
}

/**
 * The rows with each one's `admin.group` answered as its resolved Content
 * menu group. Rows are copied where they change, never changed in place, since
 * a registry may hand out the rows it keeps. The settings are read only when
 * some row still sets `sidebarGroup`, the one case that needs their names.
 */
export async function withContentMenuGroups<T extends Record<string, unknown>>(
  rows: readonly T[]
): Promise<T[]> {
  const needsNames = rows.some(
    row => typeof adminOf(row)?.sidebarGroup === "string"
  );
  const customGroups = needsNames ? await siteCustomGroups() : [];
  return rows.map(row => {
    const admin = adminOf(row);
    const group = resolveContentMenuGroup(admin, customGroups);
    if (admin === undefined || group === undefined || admin.group === group) {
      return row;
    }
    return { ...row, admin: { ...admin, group } };
  });
}
