import { describe, expect, it } from "vitest";

import { withTurnsOnWith } from "./permission-turns-on-with";

const plugins = [
  {
    name: "@acme/builder",
    contributes: {
      permissions: [
        {
          action: "edit",
          resource: "acme-layout",
          grantOnCreationToHoldersOf: [
            { action: "update", fieldType: "acme-blocks" },
            { action: "read", resource: "posts" },
          ],
        },
        { action: "export", resource: "acme-reports" },
      ],
    },
  },
];

const schemas = async () => ({
  entities: [
    { slug: "pages", fields: [{ type: "acme-blocks", name: "content" }] },
    // Inside a group, stored as text, as SQLite hands it back.
    {
      slug: "posts",
      fields: JSON.stringify([
        {
          type: "group",
          name: "g",
          fields: [{ type: "acme-blocks", name: "b" }],
        },
      ]),
    },
    { slug: "notes", fields: [{ type: "text", name: "title" }] },
    // Holds the type only inside a field group it references.
    {
      slug: "events",
      fields: [{ type: "component", name: "hero", component: "hero" }],
    },
  ],
  fieldGroups: new Map<string, unknown>([
    ["hero", [{ type: "acme-blocks", name: "body" }]],
  ]),
});

describe("withTurnsOnWith", () => {
  it("spells out a declared permission's holders as slugs, by field type and by name", async () => {
    const [layout, reports, unowned] = await withTurnsOnWith(
      [
        { action: "edit", resource: "acme-layout", owner: "@acme/builder" },
        { action: "export", resource: "acme-reports", owner: "@acme/builder" },
        { action: "update", resource: "pages", owner: null },
      ],
      { plugins, schemas }
    );
    expect(layout.turnsOnWith).toEqual([
      "update-pages",
      "update-posts",
      "update-events",
      "read-posts",
    ]);
    expect(reports.turnsOnWith).toBeUndefined();
    expect(unowned.turnsOnWith).toBeUndefined();
  });

  it("matches the declaring plugin by name, never another plugin's declaration", async () => {
    const [row] = await withTurnsOnWith(
      [{ action: "edit", resource: "acme-layout", owner: "@other/plugin" }],
      { plugins, schemas }
    );
    expect(row.turnsOnWith).toBeUndefined();
  });

  it("still answers when the registry can't be read, naming only the holders it was told by name", async () => {
    const [row] = await withTurnsOnWith(
      [{ action: "edit", resource: "acme-layout", owner: "@acme/builder" }],
      { plugins, schemas: () => Promise.reject(new Error("down")) }
    );
    expect(row.turnsOnWith).toEqual(["read-posts"]);
  });
});
