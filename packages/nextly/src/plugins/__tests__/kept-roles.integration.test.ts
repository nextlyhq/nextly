/**
 * A role a plugin declares `basedOn` a preset, end to end on every configured
 * dialect: made as a built-in role holding the preset's set less what it
 * leaves out, brought back to that at every seeding, never assigned, never
 * written over a role of the site's own, and released into an ordinary role
 * once nothing declares it.
 *
 * The harness does not run the boot's seeding, so each test runs it
 * (`seedPermissionsAndRolePresets`: permissions, presets, then roles).
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it } from "vitest";

import { MetaService } from "../../domains/meta/services/meta-service";
import {
  seedPermissionsAndRolePresets,
  seedPermissionsRolesAndPresets,
} from "../../init/seed-permissions";
import { ServiceContainer } from "../../services/index";
import type { Logger } from "../../services/shared";
import { definePlugin } from "../plugin-context";
import { collectRoles } from "../roles/collect-roles";
import { seedPluginRoles } from "../roles/seed-roles";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A plugin with a collection of its own, a permission Editor takes, and a role based on Editor. */
const clientPlugin = () =>
  definePlugin({
    name: "@test/client-roles",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      collections: [
        {
          slug: "sections",
          fields: [{ name: "title", type: "text" }],
          grants: { presets: ["admin", "editor", "author", "viewer"] },
        },
      ],
      permissions: [
        {
          action: "edit",
          resource: "widgets",
          label: "Edit widgets",
          presets: ["admin", "editor"],
        },
      ],
      roles: [
        {
          slug: "client-editor",
          name: "Client editor",
          description: "Edits articles, reads sections.",
          level: 35,
          basedOn: "editor",
          permissionSlugs: ["read-sections"],
          without: [
            { resource: "sections" },
            { resource: "widgets" },
            { resource: "articles", actions: ["delete"] },
          ],
        },
      ],
    },
  });

/** What a start logs as a warning, kept to be read. */
function recordingLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      debug() {},
      info() {},
      warn: (message: string) => {
        warnings.push(String(message));
      },
      error() {},
    } as Logger,
  };
}

/** Boot on `dialect` with the client plugin, two collections and `logger`. */
async function boot(
  dialect: TestDialect,
  logger: Logger,
  plugins = [clientPlugin()]
): Promise<{ handle: TestNextly; c: ServiceContainer }> {
  const handle = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    logger,
    plugins,
    collections: [
      {
        slug: "articles",
        fields: [{ name: "title", type: "text" }],
        grants: { presets: ["admin", "editor"] },
      },
      {
        slug: "reports",
        fields: [{ name: "title", type: "text" }],
        grants: { presets: ["admin"] },
      },
    ],
  });
  current = handle;
  return {
    handle,
    c: new ServiceContainer(handle.adapter as unknown as DrizzleAdapter),
  };
}

/** The permission slugs the role `slug` holds, sorted. */
async function heldBy(c: ServiceContainer, slug: string): Promise<string[]> {
  const role = await c.roles.findRoleIdBySlug(slug);
  if (!role) throw new Error(`no role "${slug}"`);
  return (await c.rolePermissions.listRolePermissions(role.id))
    .map(p => `${p.action}-${p.resource}`)
    .sort();
}

/** What the client role should hold: Editor's set, less what it leaves out, plus its read. */
function expectedFrom(editor: readonly string[]): string[] {
  return [
    ...editor.filter(
      slug =>
        !slug.endsWith("-sections") &&
        !slug.endsWith("-widgets") &&
        slug !== "delete-articles"
    ),
    "read-sections",
  ].sort();
}

describe.each(getConfiguredTestDialects())(
  "roles kept in step with a preset (integration, %s)",
  dialect => {
    it("makes the role built in, holding Editor's set less what it leaves out, and assigns it to nobody", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();

      const role = await c.roles.findRoleIdBySlug("client-editor");
      expect(role).not.toBeNull();
      const detail = await c.roles.getRoleById(role!.id);
      expect(detail).toMatchObject({
        name: "Client editor",
        description: "Edits articles, reads sections.",
        level: 35,
        isSystem: true,
      });

      const editor = await heldBy(c, "editor");
      // The fixture reaches what it claims: Editor holds what is left out.
      expect(editor).toEqual(
        expect.arrayContaining([
          "update-sections",
          "edit-widgets",
          "delete-articles",
          "update-articles",
        ])
      );
      expect(editor).not.toContain("read-reports");
      expect(await heldBy(c, "client-editor")).toEqual(expectedFrom(editor));

      const assigned = (await handle.adapter.executeQuery(
        `SELECT COUNT(*) AS n FROM user_roles WHERE role_id = '${role!.id}'`
      )) as unknown as Array<{ n: number | string }>;
      expect(Number(assigned[0].n)).toBe(0);
    });

    it("brings the role back to its set at the next seeding", async () => {
      const { logger } = recordingLogger();
      const { c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();
      const role = await c.roles.findRoleIdBySlug("client-editor");
      // Drift written underneath it: everything taken away.
      await c.rolePermissions.setRolePermissions(role!.id, []);
      expect(await heldBy(c, "client-editor")).toEqual([]);

      await seedPermissionsAndRolePresets();
      expect(await heldBy(c, "client-editor")).toEqual(
        expectedFrom(await heldBy(c, "editor"))
      );
    });

    it("is refused a change or a delete as a built-in role, and copies into a role that can be changed", async () => {
      const { logger } = recordingLogger();
      const { c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();
      const role = await c.roles.findRoleIdBySlug("client-editor");

      await expect(
        c.roles.updateRole(role!.id, { description: "renamed" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.roles.deleteRole(role!.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });

      // The admin's "Copy to change": a new role from its permissions.
      const held = await c.rolePermissions.listRolePermissions(role!.id);
      const copy = await c.roles.createRole({
        name: "Client editor copy",
        slug: "client-editor-copy",
        permissionIds: held.map(p => p.id),
      });
      const all = await c.permissions.listPermissions({ limit: 100000 });
      const editWidgets = all.data.find(p => p.slug === "edit-widgets");
      await c.roles.updateRole(copy.id, {
        permissionIds: [...held.map(p => p.id), editWidgets!.id],
      });
      expect(await heldBy(c, "client-editor-copy")).toContain("edit-widgets");
    });

    it("leaves a role of the site's own under the slug exactly as it is, and says so", async () => {
      const { logger, warnings } = recordingLogger();
      // The site, before the plugin: its own role under the same slug.
      const { handle, c } = await boot(dialect, logger, []);
      await seedPermissionsAndRolePresets();
      const all = await c.permissions.listPermissions({ limit: 100000 });
      const readArticles = all.data.find(p => p.slug === "read-articles")!;
      await c.roles.createRole({
        name: "Our clients",
        slug: "client-editor",
        permissionIds: [readArticles.id],
      });

      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        collectRoles({ roles: [] }, [clientPlugin()]),
        logger
      );

      const ours = await c.roles.findRoleIdBySlug("client-editor");
      expect(await c.roles.getRoleById(ours!.id)).toMatchObject({
        name: "Our clients",
        isSystem: false,
      });
      expect(await heldBy(c, "client-editor")).toEqual(["read-articles"]);
      expect(warnings.join("\n")).toContain(
        'Role "client-editor" ("Client editor", declared by @test/client-roles) was not made: this site already has a role with the slug "client-editor" that is not kept in step'
      );
    });

    it("is not made where the site's own role already has its name, and says so", async () => {
      const { logger, warnings } = recordingLogger();
      const { handle, c } = await boot(dialect, logger, []);
      await seedPermissionsAndRolePresets();
      const all = await c.permissions.listPermissions({ limit: 100000 });
      const readArticles = all.data.find(p => p.slug === "read-articles")!;
      await c.roles.createRole({
        name: "Client editor",
        slug: "clients",
        permissionIds: [readArticles.id],
      });
      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        collectRoles({ roles: [] }, [clientPlugin()]),
        logger
      );

      expect(await c.roles.findRoleIdBySlug("client-editor")).toBeNull();
      expect(await heldBy(c, "clients")).toEqual(["read-articles"]);
      expect(warnings.join("\n")).toContain(
        'this site already has a role named "Client editor", which is left as it is.'
      );
    });

    it("releases the role into an ordinary one, holding what it held, once nothing declares it", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();
      const before = await heldBy(c, "client-editor");

      // A plugin's install seeds only its own roles: nothing is released.
      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        [],
        logger,
        {
          releaseUndeclared: false,
        }
      );
      const role = await c.roles.findRoleIdBySlug("client-editor");
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);

      // Not asked to release: nothing is.
      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        [],
        logger
      );
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);

      // A start whose plugins no longer declare it.
      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        [],
        logger,
        { releaseUndeclared: true }
      );
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(false);
      expect(await heldBy(c, "client-editor")).toEqual(before);
      // Ordinary now: an administrator may change it.
      await c.roles.updateRole(role!.id, { description: "Ours now" });
      expect((await c.roles.getRoleById(role!.id)).description).toBe(
        "Ours now"
      );
    });

    it("releases nothing at a plugin's install, which seeds that plugin alone, and releases at a migrate that no longer declares it", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();
      const role = await c.roles.findRoleIdBySlug("client-editor");
      const config = handle.getService("config");
      const seed = (takeBackUndeclared: boolean) =>
        seedPermissionsRolesAndPresets({
          adapter: handle.adapter as unknown as DrizzleAdapter,
          logger,
          // Another plugin's install names that plugin alone.
          config: { ...config, plugins: [] } as never,
          takeBackUndeclared,
        });

      await seed(false);
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);
      await seed(true);
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(false);
    });

    it("never releases a role the app declares, which `nextly migrate` does not read", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger, []);
      await seedPermissionsAndRolePresets();
      const adapter = handle.adapter as unknown as DrizzleAdapter;
      await seedPluginRoles(
        adapter,
        collectRoles(
          {
            roles: [
              {
                slug: "app-reviewer",
                name: "App reviewer",
                permissionSlugs: [],
                basedOn: "viewer",
              },
            ],
          },
          []
        ),
        logger
      );
      const role = await c.roles.findRoleIdBySlug("app-reviewer");
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);

      await seedPluginRoles(adapter, [], logger, { releaseUndeclared: true });
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);
    });

    it("leaves a role of the site's own under the slug as it is even where a record names the slug", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger, []);
      await seedPermissionsAndRolePresets();
      const adapter = handle.adapter as unknown as DrizzleAdapter;
      // A record written by a start whose role was never made.
      await new MetaService(adapter, logger).insertIfAbsent(
        "plugin-role-kept.client-editor",
        "@test/client-roles"
      );
      const all = await c.permissions.listPermissions({ limit: 100000 });
      const readArticles = all.data.find(p => p.slug === "read-articles")!;
      await c.roles.createRole({
        name: "Our clients",
        slug: "client-editor",
        permissionIds: [readArticles.id],
      });

      await seedPluginRoles(
        adapter,
        collectRoles({ roles: [] }, [clientPlugin()]),
        logger
      );
      expect(await heldBy(c, "client-editor")).toEqual(["read-articles"]);
    });

    it("leaves a built-in role this never made under the slug as it is", async () => {
      const { logger, warnings } = recordingLogger();
      const { handle, c } = await boot(dialect, logger, []);
      await seedPermissionsAndRolePresets();
      const all = await c.permissions.listPermissions({ limit: 100000 });
      const readArticles = all.data.find(p => p.slug === "read-articles")!;
      await c.roles.createRole({
        name: "Built elsewhere",
        slug: "client-editor",
        isSystem: true,
        permissionIds: [readArticles.id],
      });

      await seedPluginRoles(
        handle.adapter as unknown as DrizzleAdapter,
        collectRoles({ roles: [] }, [clientPlugin()]),
        logger
      );
      expect(await heldBy(c, "client-editor")).toEqual(["read-articles"]);
      expect(warnings.join("\n")).toContain(
        'already has a role with the slug "client-editor"'
      );
    });

    it("keeps a role the app takes over from a removed plugin, under the app's record, so a migrate never releases it", async () => {
      const { logger } = recordingLogger();
      const { handle, c } = await boot(dialect, logger);
      await seedPermissionsAndRolePresets();
      const adapter = handle.adapter as unknown as DrizzleAdapter;
      // The plugin is gone, and the app declares the same role itself.
      await seedPluginRoles(
        adapter,
        collectRoles(
          {
            roles: [
              {
                slug: "client-editor",
                name: "Client editor",
                permissionSlugs: [],
                basedOn: "editor",
              },
            ],
          },
          []
        ),
        logger,
        { releaseUndeclared: true }
      );
      const role = await c.roles.findRoleIdBySlug("client-editor");
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);

      // A migrate, which reads no app roles.
      await seedPluginRoles(adapter, [], logger, { releaseUndeclared: true });
      expect((await c.roles.getRoleById(role!.id)).isSystem).toBe(true);
    });
  }
);
