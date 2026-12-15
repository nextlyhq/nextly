/**
 * What a role based on a preset holds: the preset's permissions on the site,
 * less what it leaves out, plus what it names, and never anything else.
 */
import { describe, expect, it } from "vitest";

import { derivedPermissionIds } from "./derive-role";

/** A permission as a role holds it, its id spelled from its slug. */
const held = (slug: string) => {
  const at = slug.indexOf("-");
  return {
    id: `id:${slug}`,
    action: slug.slice(0, at),
    resource: slug.slice(at + 1),
  };
};

const EDITOR = [
  "create-pages",
  "read-pages",
  "update-pages",
  "delete-pages",
  "publish-pages",
  "create-sections",
  "read-sections",
  "update-sections",
  "read-media",
  "delete-media",
  "edit-page-builder-layout",
].map(held);

/** Every stored permission, by slug, as the seeder resolves additions. */
const STORED = new Map(
  [...EDITOR.map(p => `${p.action}-${p.resource}`), "manage-users"].map(
    slug => [slug, `id:${slug}`]
  )
);

const slugsOf = (ids: string[]) => ids.map(id => id.slice(3)).sort();

describe("derivedPermissionIds", () => {
  it("is the preset's set where nothing is left out or added", () => {
    expect(
      slugsOf(
        derivedPermissionIds(
          EDITOR,
          { without: [], permissionSlugs: [] },
          STORED
        )
      )
    ).toEqual(EDITOR.map(p => `${p.action}-${p.resource}`).sort());
  });

  it("leaves out every action on a resource named alone", () => {
    const ids = derivedPermissionIds(
      EDITOR,
      { without: [{ resource: "sections" }], permissionSlugs: [] },
      STORED
    );
    expect(slugsOf(ids).filter(s => s.endsWith("-sections"))).toEqual([]);
    expect(slugsOf(ids)).toContain("read-pages");
  });

  it("leaves out only the actions named, on that resource only", () => {
    const ids = slugsOf(
      derivedPermissionIds(
        EDITOR,
        {
          without: [{ resource: "pages", actions: ["create", "delete"] }],
          permissionSlugs: [],
        },
        STORED
      )
    );
    expect(ids).not.toContain("create-pages");
    expect(ids).not.toContain("delete-pages");
    expect(ids).toContain("update-pages");
    expect(ids).toContain("publish-pages");
    // `delete` on another resource is not touched.
    expect(ids).toContain("delete-media");
  });

  it("adds a named permission back after leaving its resource out (view only)", () => {
    const ids = slugsOf(
      derivedPermissionIds(
        EDITOR,
        {
          without: [{ resource: "sections" }],
          permissionSlugs: ["read-sections"],
        },
        STORED
      )
    );
    expect(ids.filter(s => s.endsWith("-sections"))).toEqual(["read-sections"]);
  });

  it("matches a resource and an action without regard to case, as a database may store them", () => {
    const ids = slugsOf(
      derivedPermissionIds(
        [held("Edit-Page-Builder-Layout"), held("read-pages")],
        {
          without: [{ resource: "page-builder-layout", actions: ["edit"] }],
          permissionSlugs: [],
        },
        STORED
      )
    );
    expect(ids).toEqual(["read-pages"]);
  });

  it("adds nothing for a slug no permission is stored under", () => {
    expect(
      slugsOf(
        derivedPermissionIds(
          [held("read-pages")],
          { without: [], permissionSlugs: ["read-nowhere"] },
          STORED
        )
      )
    ).toEqual(["read-pages"]);
  });

  it("holds each permission once", () => {
    const ids = derivedPermissionIds(
      EDITOR,
      { without: [], permissionSlugs: ["read-pages"] },
      STORED
    );
    expect(ids.length).toBe(new Set(ids).size);
  });
});
