/**
 * A declared permission the presets stop naming is kept by whoever holds it
 * (`keepWhenPresetsDropIt`): the seeding that brings the preset roles back in
 * line with what their rules now resolve to preserves what a role holds of
 * it, so the upgrade that drops it from a preset takes nothing a role had
 * away. A role that never held it gets none, a new install's presets
 * included; and the twin declared without the flag is taken back from a role
 * the presets no longer name, as the re-sync always has.
 *
 * The harness boots a real Nextly on in-memory SQLite; the core RBAC tables
 * are bootstrapped here, and the boot's own seeding is then run again by
 * hand, exactly as the next boot runs it.
 *
 * @module plugins/permissions/preset-keep.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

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

describe("a preset role keeps what it holds of a permission the presets drop", () => {
  it("keeps the flagged permission for the role that held it, takes the unflagged twin back, and grants neither to a role without them", async () => {
    current = await createTestNextly({ plugins: [keeperPlugin] });
    for (const statement of generateSqliteCoreTableStatements()) {
      await current.adapter.executeQuery(statement);
    }
    await seedPermissionsAndRolePresets();

    const services = new ServiceContainer(current.adapter);
    const find = async (slug: string) => {
      const all = await services.permissions.listPermissions({ limit: 100000 });
      const found = all.data.find(p => `${p.action}-${p.resource}` === slug);
      if (!found) throw new Error(`${slug} is not seeded`);
      return found;
    };
    const author = await services.roles.findRoleIdBySlug("author");
    if (!author) throw new Error("the author preset was not seeded");

    // The state an upgraded install starts from: the previous release's
    // presets named Author too, so its role holds both permissions.
    const held = await services.rolePermissions.listRolePermissions(
      String(author.id)
    );
    const keeper = await find("use-keeper");
    const twin = await find("use-twin");
    await services.rolePermissions.setRolePermissions(String(author.id), [
      ...held.map(p => String(p.id)),
      String(keeper.id),
      String(twin.id),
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
});
