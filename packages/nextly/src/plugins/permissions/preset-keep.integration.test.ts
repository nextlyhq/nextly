/**
 * A declared permission the presets stop naming is kept by whoever holds it
 * (`keepWhenPresetsDropIt`): the seeding that brings the preset roles back in
 * line with what their rules now resolve to preserves what a role holds of
 * it, so the upgrade that drops it from a preset takes nothing a role had
 * away. A role that never held it gets none, a new install's presets
 * included; the twin declared without the flag is taken back from a role the
 * presets no longer name, as the re-sync always has; a drop the site's own
 * collection opening decides is not undone; and a removal an administrator
 * commits while the seeding runs is never answered with a re-add from an
 * earlier read.
 *
 * The harness boots a real Nextly on in-memory SQLite; the core RBAC tables
 * are bootstrapped here, and the boot's own seeding is then run again by
 * hand, exactly as the next boot runs it.
 *
 * @module plugins/permissions/preset-keep.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { RolePermissionService } from "../../domains/auth/services/role-permission-service";
import { ServiceContainer } from "../../services";
import { generateSqliteCoreTableStatements } from "../../database/sqlite-core-tables";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { definePlugin } from "../../plugins";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const keeperPlugin = definePlugin({
  name: "@acme/keeper",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    permissions: [
      // Named for Admin and Editor only, and kept for whoever holds it: the
      // seeding that drops it from the Author preset takes nothing an Author
      // role had away.
      {
        action: "use",
        resource: "keeper",
        label: "Use keeper",
        presets: ["admin", "editor"],
        keepWhenPresetsDropIt: true,
      },
      // The twin carries no flag: the re-sync takes it back from a role the
      // presets no longer name, as they always have.
      {
        action: "use",
        resource: "twin",
        label: "Use twin",
        presets: ["admin", "editor"],
      },
    ],
  },
});

// The flagged permission sits on the collection's own resource, so the
// collection's opening reaches it: the site closing the collection to a
// preset closes the permission too, and the keep must not reopen it.
const postKeeperPlugin = definePlugin({
  name: "@acme/post-keeper",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    permissions: [
      {
        action: "use",
        resource: "posts",
        label: "Use posts",
        presets: ["admin", "editor", "author"],
        keepWhenPresetsDropIt: true,
      },
    ],
  },
});

// The stacked case: the permission's own `presets` drop the Author AND the
// collection's opening excludes it. Either half alone is a removal the keep
// respects; the two together are the same removal, not a reason to keep.
const postKeeperClosedPlugin = definePlugin({
  name: "@acme/post-keeper-closed",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    permissions: [
      {
        action: "use",
        resource: "posts",
        label: "Use posts",
        presets: ["admin", "editor"],
        keepWhenPresetsDropIt: true,
      },
    ],
  },
});

// Omitted `presets`, the flag standing alone: the public contract promises
// the retention whether the presets list dropped the role by naming others,
// by naming none, or by being gone.
const keeperOmittedPlugin = definePlugin({
  name: "@acme/keeper-omitted",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    permissions: [
      {
        action: "use",
        resource: "keeper",
        label: "Use keeper",
        keepWhenPresetsDropIt: true,
      },
    ],
  },
});

/** The slug of every permission the preset role `slug` holds. */
async function heldSlugs(
  services: ServiceContainer,
  slug: string
): Promise<string[]> {
  const role = await services.roles.findRoleIdBySlug(slug);
  if (!role) throw new Error(`the ${slug} preset was not seeded`);
  return (
    await services.rolePermissions.listRolePermissions(String(role.id))
  ).map(p => `${String(p.action)}-${String(p.resource)}`);
}

/** A booted install with its core tables and one seeding behind it. */
async function boot(options: {
  plugins: NonNullable<Parameters<typeof createTestNextly>[0]>["plugins"];
  collections?: NonNullable<
    Parameters<typeof createTestNextly>[0]
  >["collections"];
  permissions?: NonNullable<
    Parameters<typeof createTestNextly>[0]
  >["permissions"];
}): Promise<ServiceContainer> {
  current = await createTestNextly({
    ...(options.collections === undefined
      ? {}
      : { collections: options.collections }),
    ...(options.permissions === undefined
      ? {}
      : { permissions: options.permissions }),
    plugins: options.plugins,
  });
  for (const statement of generateSqliteCoreTableStatements()) {
    await current.adapter.executeQuery(statement);
  }
  await seedPermissionsAndRolePresets();
  return new ServiceContainer(current.adapter);
}

/** Give the preset role `roleSlug` the permission `permissionSlug` by hand. */
async function grantToPreset(
  services: ServiceContainer,
  roleSlug: string,
  permissionSlug: string
): Promise<void> {
  const role = await services.roles.findRoleIdBySlug(roleSlug);
  if (!role) throw new Error(`the ${roleSlug} preset was not seeded`);
  const all = await services.permissions.listPermissions({ limit: 100000 });
  const permission = all.data.find(
    p => `${p.action}-${p.resource}` === permissionSlug
  );
  if (!permission) throw new Error(`${permissionSlug} is not seeded`);
  const held = await services.rolePermissions.listRolePermissions(
    String(role.id)
  );
  await services.rolePermissions.setRolePermissions(String(role.id), [
    ...held.map(p => String(p.id)),
    String(permission.id),
  ]);
}

describe("a preset role keeps what it holds of a permission the presets drop", () => {
  it("keeps the flagged permission for the role that held it, takes the unflagged twin back, and grants neither to a role without them", async () => {
    const services = await boot({ plugins: [keeperPlugin] });
    const author = await services.roles.findRoleIdBySlug("author");
    if (!author) throw new Error("the author preset was not seeded");

    // The state an upgraded install starts from: the previous release's
    // presets named Author too, so its role holds both permissions.
    const held = await services.rolePermissions.listRolePermissions(
      String(author.id)
    );
    const all = await services.permissions.listPermissions({ limit: 100000 });
    const bySlug = (slug: string) => {
      const found = all.data.find(p => `${p.action}-${p.resource}` === slug);
      if (!found) throw new Error(`${slug} is not seeded`);
      return String(found.id);
    };
    await services.rolePermissions.setRolePermissions(String(author.id), [
      ...held.map(p => String(p.id)),
      bySlug("use-keeper"),
      bySlug("use-twin"),
    ]);
    const before = await heldSlugs(services, "author");
    expect(before).toContain("use-keeper");
    expect(before).toContain("use-twin");

    // The next boot's seeding, run as the boot runs it.
    await seedPermissionsAndRolePresets();

    const after = await heldSlugs(services, "author");
    // The flagged one stays: an upgrade takes nothing a role had away.
    expect(after).toContain("use-keeper");
    // The unflagged twin goes: the re-sync still does its work.
    expect(after).not.toContain("use-twin");
    // A role the presets never named and that never held either holds
    // neither: keeping is not granting.
    const viewer = await heldSlugs(services, "viewer");
    expect(viewer).not.toContain("use-keeper");
    expect(viewer).not.toContain("use-twin");
  });

  it("does not keep a flagged permission the site's closed collection takes back", async () => {
    const services = await boot({
      plugins: [postKeeperPlugin],
      // The site's word: the collection is closed to the Author. A flagged
      // permission on its resource is closed with it, whatever its own
      // `presets` name.
      collections: [
        {
          slug: "posts",
          fields: [{ name: "title", type: "text" }],
          grants: { presets: ["admin", "editor"] },
        },
      ],
    });

    // The state before the closure: an Author role held the permission.
    await grantToPreset(services, "author", "use-posts");
    expect(await heldSlugs(services, "author")).toContain("use-posts");

    // The next boot's seeding: the closure is the site's own decision, and
    // the keep must not reopen what it closed.
    await seedPermissionsAndRolePresets();

    expect(await heldSlugs(services, "author")).not.toContain("use-posts");
    // The presets the collection stays open to hold it still.
    expect(await heldSlugs(services, "editor")).toContain("use-posts");
  });

  it("does not keep a flagged permission whose presets dropped the role while the collection's opening excludes it too", async () => {
    const services = await boot({
      plugins: [postKeeperClosedPlugin],
      collections: [
        {
          slug: "posts",
          fields: [{ name: "title", type: "text" }],
          grants: { presets: ["admin", "editor"] },
        },
      ],
    });

    // The state an upgraded install starts from: the Author role holds the
    // permission an earlier release's presets named, before the declaration
    // and the closure both stopped naming it.
    await grantToPreset(services, "author", "use-posts");
    expect(await heldSlugs(services, "author")).toContain("use-posts");

    await seedPermissionsAndRolePresets();

    // Either half alone is a removal the keep respects; the two together
    // are the same removal. The presets' drop does not outrun the closure.
    expect(await heldSlugs(services, "author")).not.toContain("use-posts");
    expect(await heldSlugs(services, "editor")).toContain("use-posts");
  });

  it("keeps a held grant when the declaration omits `presets` beside the flag", async () => {
    const services = await boot({ plugins: [keeperOmittedPlugin] });

    // The state an upgraded install starts from: an earlier release's rule
    // gave the Author role the grant, and the declaration now names no
    // presets at all, the flag standing alone.
    await grantToPreset(services, "author", "use-keeper");
    expect(await heldSlugs(services, "author")).toContain("use-keeper");

    await seedPermissionsAndRolePresets();

    // Retention is the flag's promise, not the `presets` list's: a role
    // that holds it keeps it, whatever shape the drop took.
    expect(await heldSlugs(services, "author")).toContain("use-keeper");
  });

  it("keeps a held grant on a collection's resource when the declaration omits `presets`, whatever the collection's opening says", async () => {
    // The flag alone decides for a declaration with no list, and the
    // resolution consults no collection's opening for one: a closure is
    // not a reason the resolution would refuse the permission, so it is
    // not a reason the keep gives a held grant up.
    const services = await boot({
      plugins: [keeperOmittedPlugin],
      collections: [
        {
          slug: "keeper",
          fields: [{ name: "title", type: "text" }],
          grants: { presets: ["editor"] },
        },
      ],
    });

    await grantToPreset(services, "author", "use-keeper");
    expect(await heldSlugs(services, "author")).toContain("use-keeper");

    await seedPermissionsAndRolePresets();

    expect(await heldSlugs(services, "author")).toContain("use-keeper");
  });

  it("keeps an app-owned flagged grant whatever a collection's opening says", async () => {
    // The app's own declaration is exempt from the collection's opening in
    // the reach: presetReachOf asks the collection only of a plugin's
    // permission. The keep asks the same question the reach asks — a
    // closure never decides for the app's own declaration.
    const services = await boot({
      permissions: [
        {
          action: "use",
          resource: "posts",
          label: "Use posts",
          presets: ["editor"],
          keepWhenPresetsDropIt: true,
        },
      ],
      plugins: [],
      collections: [
        {
          slug: "posts",
          fields: [{ name: "title", type: "text" }],
          grants: { presets: ["editor"] },
        },
      ],
    });

    // The state before the declaration dropped it: the Admin role held the
    // grant, with the collection's opening closed to Admin all along.
    await grantToPreset(services, "admin", "use-posts");
    expect(await heldSlugs(services, "admin")).toContain("use-posts");

    await seedPermissionsAndRolePresets();

    // The presets' drop is the retention case; the closure is not the
    // app declaration's to answer.
    expect(await heldSlugs(services, "admin")).toContain("use-posts");
  });

  it("does not re-add a kept permission an administrator removed while the seeding ran", async () => {
    const services = await boot({ plugins: [keeperPlugin] });
    const author = await services.roles.findRoleIdBySlug("author");
    if (!author) throw new Error("the author preset was not seeded");
    await grantToPreset(services, "author", "use-keeper");
    // The unflagged twin, which the presets do not want: with it held, the
    // settled check cannot answer that the role already holds exactly what
    // the seeding would set, so the seeding must take the locked
    // replacement path — and this test can see it run.
    await grantToPreset(services, "author", "use-twin");

    // The removal, armed where the seeding reads the role's holdings: the
    // admin's removal commits right after that answer was read, taking the
    // kept permission and leaving the twin. A keep decided from an earlier
    // read would re-add what the removal took away; one decided from what
    // the role holds when its grants are written — under the role's lock,
    // as the replacement reads it — respects it.
    const prototype = RolePermissionService.prototype as unknown as {
      readAssignments: (
        this: RolePermissionService,
        roleId: string
      ) => Promise<unknown>;
    };
    const original = prototype.readAssignments;
    let fired = false;
    prototype.readAssignments = async function (roleId: string) {
      const rows = await original.call(this, roleId);
      if (!fired && String(roleId) === String(author.id)) {
        fired = true;
        // A second container, as another server's write would be: the
        // author's grants, minus the kept permission, committed now.
        const other = new ServiceContainer(current?.adapter as never);
        const held = await other.rolePermissions.listRolePermissions(
          String(author.id)
        );
        const without = held.filter(
          p => `${String(p.action)}-${String(p.resource)}` !== "use-keeper"
        );
        await other.rolePermissions.setRolePermissions(String(author.id), [
          ...without.map(p => String(p.id)),
        ]);
      }
      return rows;
    };
    try {
      await seedPermissionsAndRolePresets();
    } finally {
      prototype.readAssignments = original;
    }
    expect(fired).toBe(true);

    // The removal stands: the seeding did not answer it with a re-add.
    expect(await heldSlugs(services, "author")).not.toContain("use-keeper");
    // And the replacement ran: the twin, held and unwanted by the presets,
    // is gone — a seeding that returned as settled would have left it.
    expect(await heldSlugs(services, "author")).not.toContain("use-twin");
  });
});
