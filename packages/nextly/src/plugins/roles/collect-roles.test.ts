import { describe, expect, it } from "vitest";

import type { NextlyServiceConfig } from "../../di/register";
import type { PluginDefinition } from "../plugin-context";

import { collectRoles } from "./collect-roles";

const cfg = (roles: unknown[] = []): NextlyServiceConfig =>
  ({ roles, plugins: [] }) as unknown as NextlyServiceConfig;

const plugin = (name: string, roles: unknown[]): PluginDefinition =>
  ({
    name,
    version: "1.0.0",
    contributes: { roles },
  }) as unknown as PluginDefinition;

describe("collectRoles", () => {
  it("folds app + plugin roles with owner provenance", () => {
    const out = collectRoles(
      cfg([{ slug: "app-role", name: "App", permissionSlugs: ["read-x"] }]),
      [
        plugin("@a/p", [
          { slug: "p-role", name: "P", permissionSlugs: ["read-y"] },
        ]),
      ]
    );
    expect(out.map(r => r.slug)).toEqual(["app-role", "p-role"]);
    expect(out.find(r => r.slug === "p-role")?.owner).toBe("@a/p");
    expect(out.find(r => r.slug === "app-role")?.owner).toBe("app");
  });

  it("throws on a duplicate slug across sources", () => {
    expect(() =>
      collectRoles(cfg([{ slug: "dup", name: "A", permissionSlugs: [] }]), [
        plugin("@a/p", [{ slug: "dup", name: "B", permissionSlugs: [] }]),
      ])
    ).toThrow(/dup/);
  });

  it("throws on a reserved system role slug (super-admin)", () => {
    expect(() =>
      collectRoles(cfg(), [
        plugin("@a/p", [
          { slug: "super-admin", name: "X", permissionSlugs: [] },
        ]),
      ])
    ).toThrow(/super-admin/);
  });

  it("throws on the Public role's slug, from an app or a plugin", () => {
    expect(() =>
      collectRoles(
        cfg([{ slug: "public", name: "X", permissionSlugs: [] }]),
        []
      )
    ).toThrow(/public/);
    expect(() =>
      collectRoles(cfg(), [
        plugin("@a/p", [{ slug: "public", name: "X", permissionSlugs: [] }]),
      ])
    ).toThrow(/public/);
    // In any case, as a database comparing without case reads it.
    expect(() =>
      collectRoles(
        cfg([{ slug: "Public", name: "X", permissionSlugs: [] }]),
        []
      )
    ).toThrow(/Public/);
  });

  it("refuses a config's role that bundles Manage AI access, naming the role, the config and the permission", () => {
    let thrown: unknown;
    try {
      collectRoles(
        cfg([
          {
            slug: "ai-steward",
            name: "AI steward",
            permissionSlugs: ["read-posts", "manage-ai-access"],
          },
        ]),
        []
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "CONFIGURATION_ERROR",
      publicMessage:
        'Role "ai-steward", declared by the Nextly config, bundles "manage-ai-access", which only an owner grants. Remove it from the role; an owner gives it to a role in the admin, on the Roles page.',
    });
  });

  it("refuses a plugin's role that bundles Manage AI access, naming the plugin", () => {
    expect(() =>
      collectRoles(cfg(), [
        plugin("@a/agents", [
          {
            slug: "agent-admin",
            name: "Agent admin",
            permissionSlugs: ["manage-ai-access"],
          },
        ]),
      ])
    ).toThrow(
      'Role "agent-admin", declared by "@a/agents", bundles "manage-ai-access", which only an owner grants.'
    );
  });

  it("takes a role on a resource whose name only ends like AI access's (control)", () => {
    const out = collectRoles(
      cfg([
        {
          slug: "notes",
          name: "Notes",
          permissionSlugs: ["manage-team-ai-access", "read-ai-accessories"],
        },
      ]),
      []
    );
    expect(out.map(r => r.slug)).toEqual(["notes"]);
  });

  it("returns [] when nothing declares roles", () => {
    expect(collectRoles(cfg(), [])).toEqual([]);
  });

  it("carries a role's preset and what it leaves out", () => {
    const [role] = collectRoles(cfg(), [
      plugin("@a/p", [
        {
          slug: "client",
          name: "Client",
          permissionSlugs: ["read-sections"],
          basedOn: "editor",
          without: [
            { resource: "sections" },
            { resource: "media", actions: ["delete"] },
          ],
        },
      ]),
    ]);
    expect(role).toMatchObject({
      basedOn: "editor",
      without: [
        { resource: "sections" },
        { resource: "media", actions: ["delete"] },
      ],
      permissionSlugs: ["read-sections"],
    });
  });

  it("leaves a role without a preset made once, with nothing left out", () => {
    const [role] = collectRoles(cfg(), [
      plugin("@a/p", [{ slug: "r", name: "R", permissionSlugs: [] }]),
    ]);
    expect(role.basedOn).toBeUndefined();
    expect(role.without).toEqual([]);
  });

  it.each(["admin", "editor", "author", "viewer", "Editor"])(
    "throws on a role kept in step under a preset role's slug (%s), which it would write over",
    slug => {
      expect(() =>
        collectRoles(cfg(), [
          plugin("@a/p", [
            { slug, name: "X", permissionSlugs: [], basedOn: "viewer" },
          ]),
        ])
      ).toThrow(/reserved for a built-in system role/);
    }
  );

  it("still collects a role made once under a preset's slug, which seeding skips as before (control)", () => {
    const out = collectRoles(cfg(), [
      plugin("@a/p", [{ slug: "editor", name: "X", permissionSlugs: [] }]),
    ]);
    expect(out.map(r => r.slug)).toEqual(["editor"]);
  });

  it("refuses a role based on a preset that does not exist, naming it", () => {
    expect(() =>
      collectRoles(cfg(), [
        plugin("@a/p", [
          {
            slug: "client",
            name: "Client",
            permissionSlugs: [],
            basedOn: "owner",
          },
        ]),
      ])
    ).toThrow(
      'Role "client", declared by "@a/p", is based on "owner", which is not a built-in role. Use one of: admin, editor, author, viewer.'
    );
  });

  it("names a plugin's own collections through the host's rename, in its permissions and what it leaves out", () => {
    const renamed = {
      ...plugin("@a/p", [
        {
          slug: "client",
          name: "Client",
          permissionSlugs: ["read-sections", "read-posts"],
          basedOn: "editor",
          without: [{ resource: "sections" }, { resource: "posts" }],
        },
      ]),
      renameMap: { sections: "blocks-library" },
    } as unknown as PluginDefinition;
    const [role] = collectRoles(cfg(), [renamed]);
    expect(role.permissionSlugs).toEqual(["read-blocks-library", "read-posts"]);
    expect(role.without).toEqual([
      { resource: "blocks-library" },
      { resource: "posts" },
    ]);
  });

  it("refuses a plugin's role whose permission a host's rename turns into Manage AI access", () => {
    const renamed = {
      ...plugin("@a/p", [
        { slug: "editors", name: "Editors", permissionSlugs: ["manage-posts"] },
      ]),
      renameMap: { posts: "ai-access" },
    } as unknown as PluginDefinition;
    expect(() => collectRoles(cfg(), [renamed])).toThrow(
      'Role "editors", declared by "@a/p", bundles "manage-ai-access", which only an owner grants.'
    );
  });

  it("throws on two role slugs that differ only in letter case, which MySQL reads as one", () => {
    expect(() =>
      collectRoles(cfg(), [
        plugin("@a/p", [{ slug: "client", name: "A", permissionSlugs: [] }]),
        plugin("@b/p", [{ slug: "Client", name: "B", permissionSlugs: [] }]),
      ])
    ).toThrow(/declared by both "@a\/p" and "@b\/p"/);
  });
});
