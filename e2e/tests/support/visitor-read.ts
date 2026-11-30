/**
 * Reading a collection made at runtime as a visitor: it starts closed to the
 * Public role, and its entries are served to visitors only once that role
 * may read it.
 *
 * @module tests/support/visitor-read
 */
import type { APIRequestContext } from "@playwright/test";

import { expectOk } from "./runtime-collection";

/**
 * Give the public role read of `collection`, as a runtime collection starts
 * closed to visitors and its entries are served to them. Answers how to take
 * it back.
 */
export async function letVisitorsRead(
  api: APIRequestContext,
  collection: string
): Promise<() => Promise<void>> {
  const roles = await api.get("/admin/api/roles?limit=100");
  await expectOk(roles, "listing the roles");
  const { items } = (await roles.json()) as {
    items: { id: string; builtIn?: string }[];
  };
  const publicRole = items.find(role => role.builtIn === "public");
  if (!publicRole) throw new Error("[e2e] No Public role.");
  const held = await api.get(`/admin/api/roles/${publicRole.id}/permissions`);
  await expectOk(held, "reading the Public role");
  const before = (
    (await held.json()) as { permissions: { id: string }[] }
  ).permissions.map(permission => permission.id);
  const list = await api.get("/admin/api/permissions?page=1&limit=1000");
  await expectOk(list, "listing the permissions");
  const read = (
    (await list.json()) as { items: { id: string; slug: string }[] }
  ).items.find(permission => permission.slug === `read-${collection}`);
  if (!read) throw new Error(`[e2e] No read permission for ${collection}.`);
  const store = async (permissionIds: string[]): Promise<void> => {
    const stored = await api.patch(`/admin/api/roles/${publicRole.id}`, {
      data: { permissionIds },
    });
    await expectOk(stored, "changing the Public role");
  };
  await store([...before, read.id]);
  return () => store(before);
}
