/**
 * Collecting `contributes.archive`, checked against what each plugin has in
 * the running schema.
 *
 * What these pin: every table a plugin owns lands in exactly one place
 * (archived, derived, or not included, with the reason); the labels reach
 * the outgoing filter under the tables' and columns' database names, with an
 * unlabelled column left out of them; derived collections are named as this
 * site names them; and a declaration naming anything the plugin does not
 * have, or leaving a number-id table unmatched, is refused naming the plugin.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../../config";

import type {
  ExtensionColumn,
  ExtensionTable,
} from "../../../domains/schema/extension/types";
import type { PluginDefinition } from "../../plugin-context";
import { createOutgoingFilter } from "../../../domains/data/secrets/outgoing-filter";
import { collectPluginArchives, type ArchiveSchema } from "../collect";
import type { PluginReferenceShape } from "../../../domains/data/references/plugin-reference-shapes";
import type { PluginArchiveDeclaration, PluginArchiveTable } from "../types";

const PLUGIN = "@test/archived";

function column(
  key: string,
  name: string,
  kind: ExtensionColumn["kind"] = "text",
  extra: Partial<ExtensionColumn> = {}
): ExtensionColumn {
  return { key, name, kind, nullable: true, ...extra };
}

function ownTable(
  owner: string,
  authored: string,
  columns: ExtensionColumn[]
): ExtensionTable {
  return {
    name: `p__${authored}`,
    authored,
    owner: { kind: "plugin", id: owner },
    columns,
    indexes: [],
  };
}

const notesTable = ownTable(PLUGIN, "notes", [
  column("id", "id", "varchar", { primaryKey: true, generated: "uuidv7" }),
  column("title", "title"),
  column("apiToken", "api_token"),
  column("scratch", "scratch"),
]);
const countersTable = ownTable(PLUGIN, "counters", [
  column("id", "id", "serial", { primaryKey: true }),
  column("slug", "slug"),
]);
const usageTable = ownTable(PLUGIN, "usage", [
  column("id", "id", "varchar", { primaryKey: true }),
]);

function schemaOf(
  tables: ExtensionTable[],
  entityColumns: Array<[string, ExtensionColumn[]]> = []
): ArchiveSchema {
  return { tables, entityColumns: new Map(entityColumns) };
}

const calls = {
  export: async () => ({ rows: [], cursor: null }),
  import: async () => {},
} satisfies Pick<PluginArchiveTable, "export" | "import">;

const notes: PluginArchiveTable = {
  labels: { id: "content", title: "content", apiToken: "secret" },
  ...calls,
};
const counters: PluginArchiveTable = {
  labels: { id: "content", slug: "content" },
  naturalKey: ["slug"],
  ...calls,
};

function plugin(
  archive: PluginArchiveDeclaration | undefined,
  extra: Partial<PluginDefinition> = {}
): PluginDefinition {
  return {
    name: PLUGIN,
    version: "1.0.0",
    nextly: "*",
    contributes: {
      collections: [
        { slug: "items", fields: [] },
        { slug: "cache", fields: [] },
      ],
      singles: [{ slug: "summary", fields: [] }],
      fieldTypes: [
        { type: "item-links", storage: "json", component: "x/admin#Links" },
      ],
      ...(archive === undefined ? {} : { archive }),
    },
    ...extra,
  };
}

const allThree = schemaOf([notesTable, countersTable, usageTable]);

/** The refusal's reason, or a marker when nothing was refused. */
function refusedFor(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    const context = (error as { logContext?: Record<string, unknown> })
      .logContext;
    return { code: (error as { code?: unknown }).code, ...context };
  }
  return "not refused";
}

describe("collectPluginArchives", () => {
  it("archives the declared tables in order, under their database names", () => {
    const collected = collectPluginArchives({
      plugins: [
        plugin({
          tables: { counters, notes },
          derived: { tables: ["usage"] },
          rebuild: () => {},
        }),
      ],
      schema: allThree,
    });

    expect(collected.plugins).toHaveLength(1);
    const [archive] = collected.plugins;
    expect(archive.plugin).toBe(PLUGIN);
    expect(archive.tables.map(table => [table.name, table.table])).toEqual([
      ["counters", "p__counters"],
      ["notes", "p__notes"],
    ]);
    expect(archive.tables[1].columns.get("apiToken")).toBe("api_token");
    // Every table is accounted for, so none is listed as not included.
    expect(collected.notIncluded).toEqual([]);
    expect([...collected.derivedTables]).toEqual(["p__usage"]);
  });

  it("hands the outgoing filter each column's label by its database name, leaving an unlabelled one out", () => {
    const collected = collectPluginArchives({
      plugins: [plugin({ tables: { notes } })],
      schema: schemaOf([notesTable]),
    });

    const other = collected.labels.otherTables.p__notes;
    expect(other.columns).toEqual(["id", "title", "api_token", "scratch"]);
    expect(other.labels.columns).toEqual({
      id: "content",
      title: "content",
      api_token: "secret",
    });
    // No `rest`: a column added later, or left unlabelled, has no label.
    expect(other.labels.rest).toBeUndefined();
  });

  it("lists a plugin with tables and no hook as not included, and one with neither not at all", () => {
    const other = ownTable("@test/no-hook", "kept", [column("id", "id")]);
    const collected = collectPluginArchives({
      plugins: [
        plugin(undefined),
        { name: "@test/no-hook", version: "1.0.0", nextly: "*" },
        { name: "@test/no-tables", version: "1.0.0", nextly: "*" },
      ],
      schema: schemaOf([notesTable, other]),
    });

    expect(collected.notIncluded).toEqual([
      { plugin: PLUGIN, tables: ["p__notes"], reason: "no-archive-hook" },
      {
        plugin: "@test/no-hook",
        tables: ["p__kept"],
        reason: "no-archive-hook",
      },
    ]);
    expect(collected.plugins).toEqual([]);
  });

  it("lists a turned-off plugin's tables as not included, and never reads its hook", () => {
    const collected = collectPluginArchives({
      // A declaration that would be refused were it read.
      plugins: [plugin({ tables: { missing: notes } }, { enabled: false })],
      schema: schemaOf([notesTable]),
    });

    expect(collected.notIncluded).toEqual([
      { plugin: PLUGIN, tables: ["p__notes"], reason: "plugin-disabled" },
    ]);
    expect(collected.plugins).toEqual([]);
  });

  it("lists the tables a hook leaves out as not included", () => {
    const collected = collectPluginArchives({
      plugins: [plugin({ tables: { notes } })],
      schema: allThree,
    });

    expect(collected.notIncluded).toEqual([
      {
        plugin: PLUGIN,
        tables: ["p__counters", "p__usage"],
        reason: "not-in-archive-hook",
      },
    ]);
  });

  it("names derived collections and Singles as this site names them", () => {
    const collected = collectPluginArchives({
      plugins: [
        plugin(
          {
            derived: { collections: ["cache"], singles: ["summary"] },
            rebuild: () => {},
          },
          { renameMap: { cache: "renamed-cache" } }
        ),
      ],
      schema: schemaOf([]),
    });

    expect([...collected.derivedCollections]).toEqual(["renamed-cache"]);
    expect([...collected.derivedSingles]).toEqual(["summary"]);
  });

  it("hands the walker the reference shapes of the field types a plugin adds, its own collections named as the site names them", () => {
    const shape: PluginReferenceShape = {
      visit(value, at) {
        at({ collection: "items", id: "a" });
        at({ collection: "posts", id: "b" });
        at({ url: "/x.png" });
        return value;
      },
    };
    const collected = collectPluginArchives({
      plugins: [
        plugin(
          { references: { "item-links": shape } },
          { renameMap: { items: "renamed-items" } }
        ),
      ],
      schema: schemaOf([]),
    });

    const seen: unknown[] = [];
    const visited = collected.referenceShapes.get("item-links")?.shape.visit(
      "the value",
      reference => {
        seen.push(reference);
        return undefined;
      },
      undefined
    );
    expect(visited).toBe("the value");
    // Its own renamed collection as the site names it; another as it is.
    expect(seen).toEqual([
      { collection: "renamed-items", id: "a" },
      { collection: "posts", id: "b" },
      { url: "/x.png" },
    ]);
  });

  it("labels the columns plugins add to core tables, leaving an unlabelled one and other tables' columns unlabelled", () => {
    const own = { kind: "plugin" as const, id: PLUGIN };
    const other = { kind: "plugin" as const, id: "@test/other" };
    const collected = collectPluginArchives({
      plugins: [
        plugin({ columns: { users: { loyaltyPoints: "personal" } } }),
        { name: "@test/other", version: "1.0.0", nextly: "*" },
      ],
      schema: schemaOf(
        [],
        [
          [
            "users",
            [
              column("loyaltyPoints", "loyalty_points", "integer", {
                contributedBy: own,
              }),
              column("badge", "badge", "text", { contributedBy: other }),
              // Keyed like an inherited member: it finds no label there.
              column("toString", "to_string", "text", { contributedBy: own }),
            ],
          ],
          // A collection's table: not one the outgoing filter takes columns for.
          [
            "dc_posts",
            [column("seen", "seen", "text", { contributedBy: own })],
          ],
        ]
      ),
    });

    expect(collected.labels.contributedColumns).toEqual({
      users: [
        { name: "loyalty_points", label: "personal" },
        { name: "badge" },
        { name: "to_string" },
      ],
    });
  });

  describe("refuses, naming the plugin", () => {
    const cases: Array<{
      title: string;
      archive: PluginArchiveDeclaration;
      reason: string;
    }> = [
      {
        title: "a table it does not have",
        archive: { tables: { posts: notes } },
        reason: "archive-table-unknown",
      },
      {
        title: "a label for a column the table lacks",
        archive: {
          tables: { notes: { ...notes, labels: { body: "content" } } },
        },
        reason: "archive-label-unknown-column",
      },
      {
        title: "a value that is not a label",
        archive: {
          tables: {
            notes: {
              ...notes,
              labels: {
                id: "public",
              } as unknown as PluginArchiveTable["labels"],
            },
          },
        },
        reason: "archive-label-invalid",
      },
      {
        title: "a number-id table with neither a natural key nor sameSiteOnly",
        archive: {
          tables: { counters: { ...counters, naturalKey: undefined } },
        },
        reason: "archive-table-number-id-unmatched",
      },
      {
        title: "a table with both a natural key and sameSiteOnly",
        archive: { tables: { counters: { ...counters, sameSiteOnly: true } } },
        reason: "archive-table-key-and-same-site",
      },
      {
        title: "a natural key on a column that never leaves in an export",
        archive: {
          tables: {
            notes: { ...notes, naturalKey: ["apiToken"] },
          },
        },
        reason: "archive-table-key-not-exported",
      },
      {
        title: "a table without both calls",
        archive: {
          tables: {
            notes: {
              labels: {},
              export: calls.export,
            } as unknown as PluginArchiveTable,
          },
        },
        reason: "archive-table-without-calls",
      },
      {
        title: "a table without labels",
        archive: {
          tables: {
            notes: { ...calls } as unknown as PluginArchiveTable,
          },
        },
        reason: "archive-table-without-labels",
      },
      {
        title: "something derived and no rebuild",
        archive: { derived: { tables: ["usage"] } },
        reason: "archive-derived-without-rebuild",
      },
      {
        title: "a table both archived and derived",
        archive: {
          tables: { notes },
          derived: { tables: ["notes"] },
          rebuild: () => {},
        },
        reason: "archive-table-archived-and-derived",
      },
      {
        title: "a derived collection it does not contribute",
        archive: { derived: { collections: ["posts"] }, rebuild: () => {} },
        reason: "archive-derived-unknown-entity",
      },
      {
        title: "the references of a field type it does not add",
        archive: { references: { rating: { visit: value => value } } },
        reason: "archive-reference-unknown-field-type",
      },
      {
        title: "labels on a table that is not a core table taking columns",
        archive: { columns: { roles: { badge: "content" } } },
        reason: "archive-columns-not-a-core-table",
      },
      {
        title: "a label on a core column it did not add",
        archive: { columns: { users: { email: "content" } } },
        reason: "archive-label-unknown-column",
      },
    ];

    it.each(cases)("$title", ({ archive, reason }) => {
      expect(
        refusedFor(() =>
          collectPluginArchives({
            plugins: [plugin(archive)],
            schema: allThree,
          })
        )
      ).toMatchObject({
        code: "PLUGIN_RESOLUTION_ERROR",
        reason,
        plugin: PLUGIN,
      });
    });

    it("a table with a column named __proto__, which plain objects drop", () => {
      const odd = ownTable(PLUGIN, "odd", [
        column("id", "id", "varchar", { primaryKey: true }),
        column("__Proto__", "__proto__"),
      ]);
      expect(
        refusedFor(() =>
          collectPluginArchives({
            plugins: [
              plugin({
                tables: { odd: { labels: { id: "content" }, ...calls } },
              }),
            ],
            schema: schemaOf([odd]),
          })
        )
      ).toMatchObject({
        reason: "archive-column-name-unsupported",
        plugin: PLUGIN,
      });
    });

    it("accepts the same table matched by sameSiteOnly alone", () => {
      expect(
        refusedFor(() =>
          collectPluginArchives({
            plugins: [
              plugin({
                tables: {
                  counters: {
                    ...counters,
                    naturalKey: undefined,
                    sameSiteOnly: true,
                  },
                },
              }),
            ],
            schema: allThree,
          })
        )
      ).toBe("not refused");
    });
  });
});

describe("collectPluginArchives, what a plugin labels", () => {
  const optionsTable = ownTable(PLUGIN, "options", [
    column("id", "id", "varchar", { primaryKey: true }),
    column("optionKey", "option_key"),
    column("value", "value"),
  ]);

  /** A plugin with a collection, a Single and settings to label. */
  function labelling(
    archive: PluginArchiveDeclaration,
    extra: Partial<PluginDefinition> = {}
  ): PluginDefinition {
    return {
      name: PLUGIN,
      version: "1.0.0",
      nextly: "*",
      contributes: {
        collections: [
          {
            slug: "items",
            fields: [
              { name: "title", type: "text" },
              { name: "ownerEmail", type: "text" },
              { name: "parentId", type: "text" },
              // A nameless group keeps its fields on the entry.
              {
                type: "group",
                fields: [{ name: "verification", type: "text" }],
              },
            ],
          },
          { slug: "cache", fields: [] },
        ] as unknown as NonNullable<
          PluginDefinition["contributes"]
        >["collections"],
        singles: [
          { slug: "site", fields: [{ name: "address", type: "text" }] },
        ] as unknown as NonNullable<PluginDefinition["contributes"]>["singles"],
        settings: z.object({ report: z.string(), theme: z.string() }),
        archive,
      },
      ...extra,
    };
  }

  const collected = (
    definition: PluginDefinition,
    tables: ExtensionTable[] = []
  ) =>
    collectPluginArchives({ plugins: [definition], schema: schemaOf(tables) });

  it("turns a table's row rule and backup mark into core's, under column names", () => {
    const labelFor = (value: unknown) =>
      value === "starter"
        ? ({ label: "runtime", keptInBackups: true } as const)
        : value === "bogus"
          ? ("public" as unknown as "content")
          : undefined;
    const archives = collected(
      labelling({
        tables: {
          options: {
            labels: {},
            rows: { decidedBy: "optionKey", labelFor },
            keptInBackups: true,
            ...calls,
          },
        },
      }),
      [optionsTable]
    );
    const labels = archives.labels.otherTables.p__options.labels;

    expect(labels.keptInBackups).toBe(true);
    expect(labels.rows?.decidedBy).toBe("option_key");
    expect(labels.rows?.labelFor("starter", {})).toEqual({
      label: "runtime",
      keptInBackups: true,
    });
    expect(labels.rows?.labelFor("other", {})).toBeUndefined();
    // An answer that is no label labels nothing, so the row stays home.
    expect(labels.rows?.labelFor("bogus", {})).toBeNull();
  });

  it("labels its collections and Singles by the slugs this site gives them, with each declared field", () => {
    const archives = collected(
      labelling(
        {
          collections: {
            items: {
              label: "content",
              fields: { ownerEmail: "personal" },
              siteSpecific: ["verification"],
            },
          },
          singles: { site: { label: "settings", siteSpecific: ["address"] } },
        },
        { renameMap: { items: "renamed-items" } }
      )
    );

    expect(archives.labels.entities.collections).toEqual({
      "renamed-items": {
        why: `labelled by the plugin "${PLUGIN}" in its archive hook`,
        label: "content",
        fields: { ownerEmail: "personal" },
        siteSpecific: ["verification"],
        declared: ["title", "ownerEmail", "parentId", "verification"],
      },
    });
    expect(Object.keys(archives.labels.entities.singles)).toEqual(["site"]);
  });

  it("reads a field's ids in a collection, its own named as this site names it", () => {
    const archives = collected(
      labelling(
        {
          collections: {
            items: { references: { parentId: { collection: "items" } } },
          },
        },
        { renameMap: { items: "renamed-items" } }
      )
    );
    const shape = archives.fieldReferences.collections
      .get("renamed-items")
      ?.get("parentId")?.shape;
    const seen: unknown[] = [];
    const visited = shape?.visit(
      ["a", "b"],
      reference => {
        seen.push(reference);
        return "id" in reference && reference.id === "a" ? "z" : undefined;
      },
      undefined
    );

    expect(seen).toEqual([
      { collection: "renamed-items", id: "a" },
      { collection: "renamed-items", id: "b" },
    ]);
    expect(visited).toEqual(["z", "b"]);
  });

  it("reads a site with no schema of its own as one with no tables", () => {
    const archives = collectPluginArchives({
      plugins: [labelling({ collections: { items: { label: "personal" } } })],
      schema: null,
    });

    expect(archives.notIncluded).toEqual([]);
    expect(archives.plugins.map(each => each.tables)).toEqual([[]]);
    expect(archives.labels.entities.collections.items?.label).toBe("personal");
  });

  it("labels its settings keys, and reads a turned-off plugin's labels too", () => {
    const archives = collected(
      labelling({ settings: { report: "runtime" } }, { enabled: false })
    );

    expect(archives.labels.pluginSettings).toEqual({
      [PLUGIN]: { report: "runtime" },
    });
  });

  it("keeps the settings labels of a plugin named __proto__ as its own", () => {
    const archives = collected(
      labelling({ settings: { report: "runtime" } }, { name: "__proto__" })
    );

    // An own key, which the filter looks its owner up by.
    expect(Object.hasOwn(archives.labels.pluginSettings, "__proto__")).toBe(
      true
    );
    expect(archives.labels.pluginSettings["__proto__"]).toEqual({
      report: "runtime",
    });
  });

  it("counts the title and slug its define call added as core's values, not the author's fields", () => {
    const definition: PluginDefinition = {
      name: PLUGIN,
      version: "1.0.0",
      nextly: "*",
      contributes: {
        collections: [
          defineCollection({
            slug: "items",
            fields: [text({ name: "body" })],
          }),
          defineCollection({
            slug: "titled",
            fields: [text({ name: "title" }), text({ name: "body" })],
          }),
        ],
        archive: {
          collections: {
            items: { fields: { body: "personal", title: "content" } },
            titled: { fields: { body: "personal" } },
          },
        },
      },
    };
    const { collections } = collected(definition).labels.entities;

    // The added ones may still be labelled by name, as `title` is here.
    expect(collections.items?.declared).toEqual(["body"]);
    // A title its author declared is the author's.
    expect(collections.titled?.declared).toEqual(["title", "body"]);
  });

  it("keeps home every settings key of a plugin that labels none, naming each, and accepts a key kept in backups", () => {
    const row = (key: string) => ({
      owner: PLUGIN,
      key,
      value: '"x"',
      is_secret: false,
      updated_at: "2026-01-01",
      updated_by: null,
    });
    const filterOf = (archive: PluginArchiveDeclaration) =>
      createOutgoingFilter({
        dialect: "sqlite",
        profile: { kind: "backup" },
        ...collected(labelling(archive)).labels,
      });

    // No labels, or an empty list: nothing the plugin keeps leaves on
    // core's guess, and the archive names what stayed.
    for (const archive of [{}, { settings: {} }]) {
      const filter = filterOf(archive);
      expect(filter.row("nextly_plugin_settings", row("report"))).toBeNull();
      expect(filter.warnings()).toEqual([
        { table: "nextly_plugin_settings", row: `${PLUGIN}: report` },
      ]);
    }
    // A setting of this site alone, in its own backup and no other.
    const kept = {
      settings: { report: { label: "runtime", keptInBackups: true } },
    } as const;
    expect(
      filterOf(kept).row("nextly_plugin_settings", row("report"))
    ).not.toBeNull();
  });

  it("keeps a turned-off plugin's { collection } references and leaves out its own visits", () => {
    // A visit is the plugin's code, and its `prepare` would need a context
    // a turned-off plugin does not have; reading ids in a collection is core's.
    const archive: PluginArchiveDeclaration = {
      collections: {
        items: {
          references: {
            parentId: { collection: "items" },
            title: { prepare: async () => new Set(), visit: value => value },
          },
        },
      },
    };
    const fieldsOf = (definition: PluginDefinition) => [
      ...(collected(definition)
        .fieldReferences.collections.get("items")
        ?.keys() ?? []),
    ];

    expect(fieldsOf(labelling(archive, { enabled: false }))).toEqual([
      "parentId",
    ]);
    // The control: the same plugin turned on keeps both.
    expect(fieldsOf(labelling(archive))).toEqual(["parentId", "title"]);
  });

  describe("refuses, naming the plugin", () => {
    const cases: Array<{
      title: string;
      archive: PluginArchiveDeclaration;
      reason: string;
    }> = [
      {
        title: "a collection it does not contribute",
        archive: { collections: { posts: { label: "content" } } },
        reason: "archive-entity-unknown",
      },
      {
        title: "a field the collection does not have",
        archive: { collections: { items: { fields: { body: "content" } } } },
        reason: "archive-label-unknown-column",
      },
      {
        title: "a site-specific field the collection does not have",
        archive: { collections: { items: { siteSpecific: ["body"] } } },
        reason: "archive-entity-unknown-field",
      },
      {
        title: "an entity label that is not a label",
        archive: {
          collections: {
            items: { label: "public" as unknown as "content" },
          },
        },
        reason: "archive-label-invalid",
      },
      {
        title: "a collection both labelled and derived",
        archive: {
          collections: { cache: { label: "content" } },
          derived: { collections: ["cache"] },
          rebuild: () => {},
        },
        reason: "archive-entity-labelled-and-derived",
      },
      {
        title: "a field reference that is neither a collection nor a visit",
        archive: {
          collections: {
            items: {
              references: {
                parentId: { media: true } as unknown as { collection: string },
              },
            },
          },
        },
        reason: "archive-field-reference-invalid",
      },
      {
        title: "a settings key its schema does not declare",
        archive: { settings: { colour: "settings" } },
        reason: "archive-label-unknown-column",
      },
      {
        title:
          "a settings label that is neither a label nor runtime a backup keeps",
        archive: {
          settings: {
            report: {
              label: "content",
              keptInBackups: true,
            } as unknown as "content",
          },
        },
        reason: "archive-label-invalid",
      },
    ];

    it.each(cases)("$title", ({ archive, reason }) => {
      expect(refusedFor(() => collected(labelling(archive)))).toMatchObject({
        code: "PLUGIN_RESOLUTION_ERROR",
        reason,
        plugin: PLUGIN,
      });
    });

    it("a row rule on a column the table does not have", () => {
      expect(
        refusedFor(() =>
          collected(
            labelling({
              tables: {
                options: {
                  labels: {},
                  rows: { decidedBy: "missing", labelFor: () => undefined },
                  ...calls,
                },
              },
            }),
            [optionsTable]
          )
        )
      ).toMatchObject({ reason: "archive-row-rule-invalid", plugin: PLUGIN });
    });
  });
});
