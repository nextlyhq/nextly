/**
 * Which recorded entities and permissions a plugin taken out of the configuration keeps on the app's
 * migrations (`departedPluginEntities`), and how each entity a configured plugin contributes is
 * marked with it (`withPluginProvenance`).
 *
 * What separates the rule from a plausible broken one: an entity is carried only where a plugin
 * the configuration no longer lists is named for it, by the snapshot or, only where the snapshot
 * names none, by the database. The app's own removed entity, a configured plugin's, and one the
 * configuration declares are never carried, and the database is not read where the snapshot says.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { PermissionRecord } from "../declared-permissions";
import {
  collectionsCarriedForPlugins,
  departedPluginEntities,
  withKeptPluginPermissions,
  withPluginProvenance,
  type EntitiesByKind,
} from "../departed-plugin-entities";
import type {
  EntitySettingsRecord,
  RecordedEntitySettings,
} from "../entity-settings";
import type { MinimalConfigEntity } from "../generate";

const code = (
  settings: Record<string, unknown>,
  plugin?: string
): RecordedEntitySettings => ({
  source: "code",
  settings: settings as RecordedEntitySettings["settings"],
  ...(plugin === undefined ? {} : { plugin }),
});

const RECORDED: EntitySettingsRecord = {
  collections: {
    forms: code(
      { slug: "forms", fields: [{ name: "title", type: "text" }] },
      "@acme/forms"
    ),
    submissions: code({
      slug: "submissions",
      fields: [{ name: "data", type: "json" }],
    }),
    notes: code({ slug: "notes", fields: [] }),
    stays: code({ slug: "stays", fields: [] }, "@acme/stays"),
  },
  singles: {
    "form-settings": code({ slug: "form-settings", fields: [] }, "@acme/forms"),
  },
  fieldGroups: {
    hero: code({ slug: "hero", fields: [] }, "@acme/forms"),
    built: { source: "builder", settings: { slug: "built" }, plugin: "x" },
  },
};

const NONE: EntitiesByKind = { collections: [], singles: [], components: [] };

const permission = {
  action: "export",
  resource: "submissions",
  name: "Export submissions",
  description: null,
  group: null,
  danger: false,
};

const PERMISSIONS: PermissionRecord = {
  app: {},
  plugins: {
    "@acme/forms": { "export-submissions": permission },
    "@acme/stays": {},
  },
  collections: {},
  singles: {},
};

describe("departedPluginEntities", () => {
  it("carries each entity the snapshot records for a plugin no longer listed, as recorded, with no database", async () => {
    const fromDatabase = vi.fn(async () => new Map<string, string>());
    const kept = await departedPluginEntities({
      recorded: {
        ...RECORDED,
        collections: { forms: RECORDED.collections.forms },
      },
      permissions: PERMISSIONS,
      declared: NONE,
      configured: new Set(["@acme/stays"]),
      fromDatabase,
    });

    expect(kept.collections).toEqual([
      expect.objectContaining({
        slug: "forms",
        tableName: "dc_forms",
        fields: [{ name: "title", type: "text" }],
        settings: RECORDED.collections.forms,
      }),
    ]);
    expect(kept.singles.map(e => [e.slug, e.tableName])).toEqual([
      ["form-settings", "single_form_settings"],
    ]);
    expect(kept.components.map(e => e.slug)).toEqual(["hero"]);
    expect(kept.permissions).toEqual({
      "@acme/forms": PERMISSIONS.plugins["@acme/forms"],
    });
    // Every candidate named its plugin, so the database was not asked.
    expect(fromDatabase).not.toHaveBeenCalled();
  });

  it("takes the plugin from the database only for an entity the snapshot names none for", async () => {
    const kept = await departedPluginEntities({
      recorded: RECORDED,
      permissions: undefined,
      declared: NONE,
      configured: new Set(["@acme/stays"]),
      fromDatabase: async () =>
        new Map([
          ["collection:submissions", "@acme/forms"],
          // Recorded in the snapshot as the plugin's: the database is not taken over it.
          ["collection:stays", "@acme/gone"],
        ]),
    });

    expect(kept.collections.map(e => [e.slug, e.settings?.plugin])).toEqual([
      ["forms", "@acme/forms"],
      ["submissions", "@acme/forms"],
    ]);
  });

  it("carries none of the app's own, a configured plugin's, a declared one or a Builder entry", async () => {
    const kept = await departedPluginEntities({
      recorded: RECORDED,
      permissions: PERMISSIONS,
      declared: {
        ...NONE,
        singles: [{ slug: "form-settings", tableName: "x", fields: [] }],
      },
      configured: new Set(["@acme/forms", "@acme/stays"]),
    });

    expect(kept).toEqual({ ...NONE, permissions: {} });
  });

  it("carries nothing a database it cannot read would have named", async () => {
    const kept = await departedPluginEntities({
      recorded: {
        ...RECORDED,
        singles: {},
        fieldGroups: {},
        collections: { submissions: RECORDED.collections.submissions },
      },
      permissions: undefined,
      declared: NONE,
      configured: new Set(),
      fromDatabase: async () => undefined,
    });

    expect(kept.collections).toEqual([]);
  });
});

describe("a departed plugin named __proto__", () => {
  // A name `validatePluginNames` accepts. Assigned into a plain object it sets the prototype and
  // leaves no entry, so the plugin's permissions would read as removed.
  it("keeps its permissions as an entry of its own", async () => {
    const plugins: PermissionRecord["plugins"] = Object.fromEntries([
      ["__proto__", { "export-submissions": permission }],
    ]);
    const kept = await departedPluginEntities({
      recorded: undefined,
      permissions: { app: {}, plugins, collections: {}, singles: {} },
      declared: NONE,
      configured: new Set(),
    });

    expect(Object.keys(kept.permissions)).toEqual(["__proto__"]);
    const record = withKeptPluginPermissions(
      { app: {}, plugins: {}, collections: {}, singles: {} },
      kept.permissions
    );
    expect(Object.keys(record.plugins)).toEqual(["__proto__"]);
    expect(
      Object.getOwnPropertyDescriptor(record.plugins, "__proto__")
    ).toEqual(
      expect.objectContaining({ value: { "export-submissions": permission } })
    );
  });
});

describe("withKeptPluginPermissions", () => {
  it("adds a departed plugin's permissions and keeps the configuration's own", () => {
    const record: PermissionRecord = {
      app: {},
      plugins: { "@acme/stays": {} },
      collections: {},
      singles: {},
    };
    expect(
      withKeptPluginPermissions(record, {
        "@acme/forms": PERMISSIONS.plugins["@acme/forms"],
      }).plugins
    ).toEqual({
      "@acme/stays": {},
      "@acme/forms": PERMISSIONS.plugins["@acme/forms"],
    });
  });
});

describe("withPluginProvenance", () => {
  it("marks each code-first entity a configured plugin contributes with it, and nothing else", () => {
    const entity = (
      slug: string,
      source: "code" | "builder" = "code"
    ): MinimalConfigEntity => ({
      slug,
      tableName: `dc_${slug}`,
      fields: [],
      settings: { source, settings: { slug } },
    });
    const marked = withPluginProvenance(
      {
        collections: [
          entity("forms"),
          entity("notes"),
          entity("built", "builder"),
        ],
        singles: [entity("form-settings")],
        components: [entity("hero")],
      },
      [
        {
          name: "@acme/forms",
          contributes: {
            collections: [{ slug: "forms" }, { slug: "built" }],
            singles: [{ slug: "form-settings" }],
            fieldGroups: [{ slug: "hero" }],
          },
        },
      ]
    );

    expect(
      [...marked.collections, ...marked.singles, ...marked.components].map(
        e => [e.slug, e.settings?.plugin]
      )
    ).toEqual([
      ["forms", "@acme/forms"],
      ["notes", undefined],
      ["built", undefined],
      ["form-settings", "@acme/forms"],
      ["hero", "@acme/forms"],
    ]);
  });
});

describe("collectionsCarriedForPlugins", () => {
  /**
   * A migrations folder whose one migration's snapshot holds `entities`, or with no migration
   * where absent; `read` is given its `meta` folder.
   */
  async function inFolder<T>(
    entities: EntitySettingsRecord | undefined,
    read: (metaDir: string) => Promise<T>
  ): Promise<T> {
    const migrationsDir = mkdtempSync(join(tmpdir(), "nextly-carried-"));
    const metaDir = join(migrationsDir, "meta");
    mkdirSync(metaDir);
    try {
      if (entities !== undefined) {
        // A snapshot counts once its migration file is beside the folder.
        writeFileSync(join(migrationsDir, "20260101_000000_000_init.sql"), "");
        writeFileSync(
          join(metaDir, "20260101_000000_000_init.snapshot.json"),
          JSON.stringify({
            version: 1,
            migrationHash: "0".repeat(64),
            snapshot: { tables: [] },
            entities,
          })
        );
      }
      return await read(metaDir);
    } finally {
      rmSync(migrationsDir, { recursive: true, force: true });
    }
  }

  it("names each collection the newest snapshot carries for a plugin no longer listed, with its plugin", async () => {
    const carried = await inFolder(RECORDED, metaDir =>
      collectionsCarriedForPlugins({
        metaDir,
        declared: NONE,
        configured: new Set(["@acme/stays"]),
        fromDatabase: async () =>
          new Map([["collection:submissions", "@acme/forms"]]),
      })
    );

    // Singles and field groups are not collections; the app's own `notes` and the configured
    // plugin's `stays` are not carried.
    expect(carried).toEqual(
      new Map([
        ["forms", "@acme/forms"],
        ["submissions", "@acme/forms"],
      ])
    );
  });

  it("carries none on a site with no snapshot", async () => {
    const carried = await inFolder(undefined, metaDir =>
      collectionsCarriedForPlugins({
        metaDir,
        declared: NONE,
        configured: new Set(),
      })
    );

    expect(carried).toBeUndefined();
  });
});
