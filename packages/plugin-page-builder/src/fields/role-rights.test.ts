import { describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";

import { BLOCKS_TYPE } from "./blocks-type";
import {
  allowedEditKinds,
  ROLE_RIGHT_DECLARATIONS,
  roleRightRefusal,
} from "./role-rights";

describe("the Page Builder's page editor permissions", () => {
  it("declares six, with these names and one-line descriptions, under one heading", () => {
    expect(
      ROLE_RIGHT_DECLARATIONS.map(({ action, resource, label, group }) => ({
        slug: `${action}-${resource}`,
        label,
        group,
      }))
    ).toEqual([
      {
        slug: "edit-page-builder-content",
        label: "Change words, images and links",
        group: "Page editor",
      },
      {
        slug: "edit-page-builder-structure",
        label: "Build with approved sections and components",
        group: "Page editor",
      },
      {
        slug: "edit-page-builder-layout",
        label: "Change layout and spacing",
        group: "Page editor",
      },
      {
        slug: "use-page-builder-custom-values",
        label: "Use custom values",
        group: "Page editor",
      },
      {
        slug: "edit-page-builder-design-system",
        label: "Edit the design system",
        group: "Page editor",
      },
      {
        slug: "edit-page-builder-code",
        label: "Edit code",
        group: "Page editor",
      },
    ]);
    for (const declared of ROLE_RIGHT_DECLARATIONS) {
      expect(declared.description, declared.label).toMatch(/^[A-Z].+\.$/);
    }
  });

  it("gives each to the presets that edit, warns before granting code, and grants each on upgrade to whoever may update a Page Builder document", () => {
    for (const declared of ROLE_RIGHT_DECLARATIONS) {
      // The design switch is Admin's and Editor's: a new Author reads Design
      // read-only, since one design change affects every page.
      expect(declared.presets).toEqual(
        declared.resource === "page-builder-design-system"
          ? ["admin", "editor"]
          : ["admin", "editor", "author"]
      );
      const editors = [
        { action: "update", fieldType: BLOCKS_TYPE },
        { action: "create", fieldType: BLOCKS_TYPE },
      ];
      // The design switch also goes to whoever may change the site's design.
      expect(declared.grantOnCreationToHoldersOf).toEqual(
        declared.resource === "page-builder-design-system"
          ? [...editors, { action: "update", resource: "site-style" }]
          : editors
      );
      // The design switch is the one the presets drop from an Author, and
      // the only one kept for whoever holds it: an upgrade takes nothing
      // away, a new install's Author never gets it.
      expect(declared.keepWhenPresetsDropIt === true).toBe(
        declared.resource === "page-builder-design-system"
      );
      // None is an action an Author's preset never takes.
      expect(["manage", "publish", "delete"]).not.toContain(declared.action);
    }
    expect(
      ROLE_RIGHT_DECLARATIONS.filter(declared => declared.danger === true).map(
        declared => declared.label
      )
    ).toEqual(["Edit code"]);
  });

  it("is among the permissions the plugin declares", () => {
    const declared = pageBuilder().contributes?.permissions ?? [];
    for (const right of ROLE_RIGHT_DECLARATIONS) {
      expect(declared).toContainEqual(right);
    }
  });

  it("names each missing permission in a refusal, as the role editor names it", () => {
    expect(roleRightRefusal("Content", ["layout", "customValues"])).toBe(
      'Content: this change needs "Change layout and spacing" and "Use custom values", which your role doesn\'t have.'
    );
  });
});

describe("the kinds of change a role's switches let it make", () => {
  it("allows each kind whose switch the judgement asks for it is held, and no other", () => {
    // The editor's answer, from the same table the server's judgement asks.
    expect([...allowedEditKinds(() => true)]).toEqual([
      "content",
      "structure",
      "layout",
      "customValues",
      "code",
    ]);
    expect([...allowedEditKinds(() => false)]).toEqual([]);
    const wordsOnly = allowedEditKinds(
      slug => slug === "edit-page-builder-content"
    );
    expect([...wordsOnly]).toEqual(["content"]);
    expect([
      ...allowedEditKinds(slug => slug === "edit-page-builder-code"),
    ]).toEqual(["code"]);
    // The design switch covers no page write: Design is judged by its routes.
    expect([
      ...allowedEditKinds(slug => slug === "edit-page-builder-design-system"),
    ]).toEqual([]);
  });
});
