/**
 * The permissions' names as they read now, by the id a role's row keeps, so
 * the details name a permission the way the role editor does.
 *
 * The row keeps the id alone, which never changes; a permission's name is
 * text a person can edit, so it is read here, now, and never stored. Read
 * only while a role's permissions row is open, and only as far as this reader
 * may list permissions: a refusal or a failure leaves every name unknown, and
 * the details show the ids.
 *
 * @module components/features/activity-log/use-permission-names
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { fetchPermissionsFromApi } from "@admin/services/realPermissionsApi";

import { permissionMovesOf } from "./activity-facts";
import type { DetailState } from "./ActivityDetailPanel";

/** How many permissions one read asks for, the list's own largest page. */
const PAGE_SIZE = 200;

/** The most pages read: a site with more permissions shows the rest by id. */
const MAX_PAGES = 10;

/** Every permission's name, by its id, read page by page. */
async function permissionNames(): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, meta } = await fetchPermissionsFromApi({
      limit: PAGE_SIZE,
      page,
      // A permission nothing declares any more is still named by a row.
      includeOrphaned: true,
    });
    for (const permission of data) names.set(permission.slug, permission.name);
    if (page >= meta.totalPages) break;
  }
  return names;
}

/**
 * A permission's name by its id, once read, or undefined while it is not
 * known. Read only while `open`, the details panel's row, is a role's
 * permissions row.
 */
export function usePermissionNames(
  open: DetailState | null
): ((id: string) => string | undefined) | undefined {
  const wanted =
    open?.kind === "row" && permissionMovesOf(open.row.item) !== undefined;
  // Under the permissions' own key, so a permission renamed in this session
  // is read again with the rest of them.
  const { data } = useQuery({
    queryKey: ["permissions", "names-by-id"],
    queryFn: permissionNames,
    enabled: wanted,
    retry: false,
  });
  return useMemo(
    () => (data === undefined ? undefined : (id: string) => data.get(id)),
    [data]
  );
}
