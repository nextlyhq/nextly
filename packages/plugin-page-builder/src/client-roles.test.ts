/**
 * The two ready-made client roles as the plugin declares them: what each
 * leaves out of the Editor it is kept in step with, and what it reads back.
 */
import { describe, expect, it } from "vitest";

import { CONTENT_EDITOR_ROLE, PAGE_BUILDER_ROLE } from "./client-roles";
import { ROLE_RIGHTS } from "./fields/role-rights";
import { pageBuilder } from "./plugin";

type Role = NonNullable<
  NonNullable<ReturnType<typeof pageBuilder>["contributes"]>["roles"]
>[number];

function rolesOf(plugin: ReturnType<typeof pageBuilder>): Map<string, Role> {
  return new Map((plugin.contributes?.roles ?? []).map(r => [r.slug, r]));
}

/** Whether `role` leaves out `action` on `resource` (every action where none is named). */
function leavesOut(role: Role, resource: string, action: string): boolean {
  return (role.without ?? []).some(
    exclusion =>
      exclusion.resource === resource &&
      (exclusion.actions === undefined || exclusion.actions.includes(action))
  );
}

const DESIGN_PIECES = [
  "patterns",
  "components",
  "layouts",
  "templates",
  "site-style",
  "page-builder-settings",
  "page-builder-site-code",
];

describe("the ready-made client roles", () => {
  const roles = rolesOf(pageBuilder());
  const content = roles.get(CONTENT_EDITOR_ROLE)!;
  const builder = roles.get(PAGE_BUILDER_ROLE)!;

  it("declares Content editor and Page builder, each an Editor narrowed, named and described", () => {
    expect([...roles.keys()]).toEqual(["content-editor", "page-builder"]);
    expect(content).toMatchObject({
      name: "Content editor",
      basedOn: "editor",
      level: 35,
    });
    expect(builder).toMatchObject({
      name: "Page builder",
      basedOn: "editor",
      level: 40,
    });
    for (const role of [content, builder]) {
      expect(role.description?.length ?? 0).toBeGreaterThan(0);
      expect(role.description!.length).toBeLessThanOrEqual(255);
    }
  });

  it("gives neither role layout and spacing, custom values, the design system or code, and both the words switch", () => {
    for (const role of [content, builder]) {
      for (const right of [
        "layout",
        "customValues",
        "designSystem",
        "code",
      ] as const) {
        expect(
          leavesOut(
            role,
            ROLE_RIGHTS[right].resource,
            ROLE_RIGHTS[right].action
          ),
          `${role.slug} ${right}`
        ).toBe(true);
      }
      expect(
        leavesOut(
          role,
          ROLE_RIGHTS.content.resource,
          ROLE_RIGHTS.content.action
        )
      ).toBe(false);
    }
  });

  it("gives Page builder alone the Build switch and making and deleting pages", () => {
    const build = ROLE_RIGHTS.structure;
    expect(leavesOut(content, build.resource, build.action)).toBe(true);
    expect(leavesOut(builder, build.resource, build.action)).toBe(false);
    for (const action of ["create", "delete", "restore", "empty"]) {
      expect(leavesOut(content, "pages", action), action).toBe(true);
      expect(leavesOut(builder, "pages", action), action).toBe(false);
    }
    // Both edit and publish pages, as the Editor does.
    for (const action of ["read", "update", "publish", "unpublish"]) {
      expect(leavesOut(content, "pages", action), action).toBe(false);
      expect(leavesOut(builder, "pages", action), action).toBe(false);
    }
  });

  it("lets both read the designer's pieces and the site's settings, and change none of them", () => {
    for (const role of [content, builder]) {
      for (const resource of DESIGN_PIECES) {
        expect(
          leavesOut(role, resource, "update"),
          `${role.slug} ${resource}`
        ).toBe(true);
        expect(role.permissionSlugs).toContain(`read-${resource}`);
      }
    }
  });

  it("keeps media uploads and edits but not deleting", () => {
    for (const role of [content, builder]) {
      expect(leavesOut(role, "media", "delete")).toBe(true);
      expect(leavesOut(role, "media", "create")).toBe(false);
      expect(leavesOut(role, "media", "update")).toBe(false);
    }
  });

  it("treats a host's own component store as the designer's too", () => {
    const hosted = rolesOf(
      pageBuilder({
        componentReadiness: { collection: "site_components", field: "blocks" },
      })
    );
    for (const role of hosted.values()) {
      expect(leavesOut(role, "site_components", "update")).toBe(true);
      expect(role.permissionSlugs).toContain("read-site_components");
    }
  });
});
