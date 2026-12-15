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
});
