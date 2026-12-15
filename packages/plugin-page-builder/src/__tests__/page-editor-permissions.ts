/**
 * The Page Builder's page editor permissions, by slug: what a role that edits
 * pages, or the site's design, holds after an upgrade. A role a test builds by
 * slugs holds exactly those, so one meant to edit as an upgraded site's roles
 * do names these too. Each only narrows, so they change nothing else it may do.
 *
 * @module __tests__/page-editor-permissions
 */
import {
  ROLE_RIGHTS,
  roleRightSlug,
  type RoleRightName,
} from "../fields/role-rights";

export const PAGE_EDITOR_PERMISSIONS: readonly string[] = (
  Object.keys(ROLE_RIGHTS) as RoleRightName[]
).map(roleRightSlug);
