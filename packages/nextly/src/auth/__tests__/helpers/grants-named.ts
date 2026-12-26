/**
 * The permission rows a test's key holds, from their slugs, for a caller or a
 * scope a test writes by hand: a check of a key asks the rows, and slugs alone
 * give it nothing.
 *
 * Read as the seeder makes them, one word of action and then the resource
 * (`read-site-settings` is `read` on `site-settings`). A permission stored
 * under any other slug is written out as its row.
 */
import { parsePermissionSlug } from "../../../plugins/routes/permission-slug";
import type { GrantedPermission } from "../../authenticated-scope";

export function grantsNamed(slugs: readonly string[]): GrantedPermission[] {
  return slugs.map(slug => ({ slug, ...parsePermissionSlug(slug) }));
}
