/**
 * A plugin's permission that narrows a power existing roles hold, granted
 * once, on the boot that creates it, to the roles holding that power.
 *
 * A plugin declares a permission with `grantOnCreationToHoldersOf`: here the
 * holders of `update` on every entity with a `json` field anywhere (a group's
 * included), and the holders of `read-posts`. The database is put in the shape
 * a site from before the declaration leaves: seeded, the permission absent,
 * and custom roles holding each of those powers, and others holding neither. A
 * boot is then run, and the custom roles' grants are compared before and
 * after as a SET of additions, so a seed that granted to every role, to none,
 * or to the holders of the wrong thing names the role it got wrong.
 *
 * And a later boot gives nothing back that an administrator took away, while
 * a fresh install, where the permission is created before any custom role
 * exists, grants it to no custom role made afterwards.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, group, json, text } from "../../config";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { ServiceContainer } from "../../services/index";
import { definePlugin } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const SLUG = "edit-gate-layout";

/** The custom roles a site could have made, by the permissions they hold. */
const CUSTOM_ROLES = {
  // `notes` holds a json field inside a group; `posts` holds none.
  "notes-editor": ["update-notes"],
  "notes-reader": ["read-notes"],
  "posts-editor": ["update-posts"],
  "posts-reader": ["read-posts"],
} as const;

const gatePlugin = definePlugin({
  name: "@test/gate",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    permissions: [
      {
        action: "edit",
        resource: "gate-layout",
        label: "Change the layout",
        grantOnCreationToHoldersOf: [
          { action: "update", fieldType: "json" },
          { action: "read", resource: "posts" },
        ],
      },
    ],
  },
});

const db = (handle: TestNextly) => handle.adapter as unknown as DrizzleAdapter;
const services = (handle: TestNextly) => new ServiceContainer(db(handle));

async function start(dialect: TestDialect): Promise<TestNextly> {
  return createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    collections: [
      defineCollection({
        slug: "notes",
        fields: [
          text({ name: "title" }),
          group({ name: "extra", fields: [json({ name: "data" })] }),
        ],
      }),
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
    ],
    plugins: [gatePlugin],
  });
}

/** The roles holding the plugin's permission, by slug. */
async function holders(handle: TestNextly): Promise<string[]> {
  const svc = services(handle);
  const {
    data: [permission],
  } = await svc.permissions.listPermissions({
    action: "edit",
    resource: "gate-layout",
  });
  if (permission === undefined) return [];
  const roles = await db(handle).select<{ id: string; slug: string }>(
    "roles",
    {}
  );
  const bySlug = new Map(roles.map(row => [String(row.id), row.slug]));
  const grants = await db(handle).select<{
    roleId: string;
    permissionId: string;
  }>("role_permissions", {
    where: {
      and: [{ column: "permissionId", op: "=", value: String(permission.id) }],
    },
  });
  return grants.map(grant => String(bySlug.get(String(grant.roleId)))).sort();
}

/** The plugin's permission and every grant of it, gone. */
async function withoutThePermission(handle: TestNextly): Promise<void> {
  const {
    data: [permission],
  } = await services(handle).permissions.listPermissions({
    action: "edit",
    resource: "gate-layout",
  });
  expect(permission?.slug).toBe(SLUG);
  const id = String(permission!.id);
  await db(handle).delete("role_permissions", {
    and: [{ column: "permissionId", op: "=", value: id }],
  });
  await db(handle).delete("permissions", {
    and: [{ column: "id", op: "=", value: id }],
  });
}

async function makeCustomRoles(handle: TestNextly): Promise<void> {
  const svc = services(handle);
  const all = await svc.permissions.listPermissions({ limit: 100000 });
  const idOf = new Map(all.data.map(row => [row.slug, String(row.id)]));
  for (const [slug, held] of Object.entries(CUSTOM_ROLES)) {
    await svc.roles.createRole({
      name: slug,
      slug,
      permissionIds: held.map(permission => {
        const id = idOf.get(permission);
        if (id === undefined) throw new Error(`no ${permission} permission`);
        return id;
      }),
    });
  }
}

/** A site from before the plugin declared the permission. */
async function olderSite(dialect: TestDialect): Promise<TestNextly> {
  const handle = await start(dialect);
  await seedPermissionsAndRolePresets();
  await withoutThePermission(handle);
  await makeCustomRoles(handle);
  return handle;
}

const customHolders = (all: string[]) =>
  all.filter(slug => slug in CUSTOM_ROLES);

describe.each(getConfiguredTestDialects())(
  "a plugin permission granted on creation to holders (%s)",
  dialect => {
    let handle: TestNextly | undefined;

    afterEach(async () => {
      await handle?.destroy();
      handle = undefined;
    });

    it("grants it to the holders it names, by field type and by name, and to no other custom role", async () => {
      handle = await olderSite(dialect);
      expect(await holders(handle)).toEqual([]);

      await seedPermissionsAndRolePresets();

      expect(customHolders(await holders(handle))).toEqual([
        "notes-editor",
        "posts-reader",
      ]);
      // Admin keeps taking a plugin's permission from its preset rule.
      expect(await holders(handle)).toContain("admin");
    });

    it("gives nothing back on a later boot that an administrator took away", async () => {
      handle = await olderSite(dialect);
      await seedPermissionsAndRolePresets();
      const editor =
        await services(handle).roles.findRoleIdBySlug("notes-editor");
      if (editor === null) throw new Error("no notes-editor role");
      await services(handle).rolePermissions.removePermissionFromRole(
        editor.id,
        { action: "edit", resource: "gate-layout" }
      );

      await seedPermissionsAndRolePresets();

      expect(customHolders(await holders(handle))).toEqual(["posts-reader"]);
    });

    it("grants it to no custom role made after a fresh install created it", async () => {
      handle = await start(dialect);
      await seedPermissionsAndRolePresets();
      await makeCustomRoles(handle);

      await seedPermissionsAndRolePresets();

      expect(customHolders(await holders(handle))).toEqual([]);
    });
  }
);
