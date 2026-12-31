/**
 * `nextly migrate` applies no drop of a collection or Single that something still uses, on every
 * configured dialect, and refuses it before its first statement with the message a delete gets.
 *
 * `nextly migrate:create` writes no such drop, so each file here is written by hand, with the
 * snapshot a person keeps beside it: the entity left out of what the file before it recorded. Each
 * entity is used in one way only: a field of another entity names it, a declared foreign key points
 * at its table, or its table holds a plugin's column and index. The refusal names that use, and the
 * entity, its rows and the plugin's column, values and index stay whole.
 *
 * What the run itself takes away first is no use: a file that stops naming the entity, applied by
 * the same run before the drop, lets it through.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, it, vi } from "vitest";

import {
  LINKS_OWNER,
  LINKS_TABLE,
  MARKER_COLUMN,
  MARKER_PLUGIN,
  SETTINGS,
  TAGS,
  TAGS_TABLE,
  columnValues,
  liveForeignKeys,
  liveIndexes,
  markerPlugin,
  plainTags,
  settings,
} from "../../../domains/collections/__tests__/helpers/collection-dependents-fixtures";
import { defineConfig, defineSingle, text } from "../../../config";
import type { SchemaHook } from "../../../domains/schema/extension/draft";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import { computeMigrationHash } from "../../../domains/schema/migrate-create/snapshot-io";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import type { TestDialect } from "../../../plugins/test-nextly";
import { CORE_TABLE_NAMES } from "../../../schemas/index";

import {
  boot,
  insertingPosts,
  migrate,
  migrateCreate,
  pathOf,
  project,
  stands,
  useGeneratedMigrations,
} from "./helpers/generated-migrations";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

useGeneratedMigrations(loaded);

/** A Single nothing names, which only the app's own table's key points at. */
const HOME = "dep_home";
const HOME_TABLE = `single_${HOME}`;
const home = defineSingle({ slug: HOME, fields: [text({ name: "heading" })] });

/** The app's own table, with a declared foreign key into the Single's. */
const linksToHome: SchemaHook = ({ schema }) => {
  schema.addTable(
    defineTable(
      LINKS_TABLE,
      { id: col.id(), homeId: col.shortText({ nullable: true }) },
      {
        foreignKeys: [
          {
            columns: ["homeId"],
            references: { table: HOME_TABLE, columns: ["id"] },
          },
        ],
      }
    )
  );
};

/** A plugin whose own table's key points at the Single's. */
const LINKER = "@t/dep-linker";
const LINKER_TABLE = "lk__links";

/**
 * The plugin, shipping the module that creates its table and key. A key to an entity the
 * configuration declares is refused, since the plugin's modules run before the app's files create
 * the entity's table; one to a table the database already holds is not, so this is what a plugin
 * installed after the Single was removed from code can still ship.
 */
async function linkerPlugin() {
  const links = defineTable(
    "links",
    { id: col.id(), homeId: col.shortText({ nullable: true }) },
    {
      foreignKeys: [
        {
          columns: ["homeId"],
          references: { table: HOME_TABLE, columns: ["id"] },
        },
      ],
    }
  );
  const compiled = async (dialect: TestDialect) =>
    (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([[LINKER, "lk"]]),
        plugins: [{ owner: { kind: "plugin", id: LINKER }, tables: [links] }],
      })
    ).specs;
  const generated = buildPluginMigration({
    pluginName: LINKER,
    schemaVersion: 1,
    name: "links",
    now: new Date(Date.UTC(2026, 10, 13, 10, 0, 0)),
    tablesByDialect: {
      postgresql: await compiled("postgresql"),
      mysql: await compiled("mysql"),
      sqlite: await compiled("sqlite"),
    },
    existing: [],
  });
  if (!generated) throw new Error("no module generated for the plugin");
  return definePlugin({
    name: LINKER,
    version: "1.0.0",
    nextly: ">=0.0.0",
    schemaVersion: 1,
    contributes: {
      schema: {
        prefix: "lk",
        tables: [links],
        migrations: [generated.module],
      },
    },
  });
}

/** The Single without the field that names TAGS. */
const settingsWithoutTags = defineSingle({
  slug: SETTINGS,
  fields: [text({ name: "title" })],
});

type Shape = Parameters<typeof defineConfig>[0];
const appWith = (shape: Shape, extend: SchemaHook[] = []) =>
  defineConfig({
    ...shape,
    db: { migrationsDir: "./migrations", schema: { extend } },
  });

/** Writes and applies `config`'s first migration, then stores one row in `table`. */
async function startedWith(
  dialect: TestDialect,
  config: unknown,
  table: string
): Promise<void> {
  await boot(dialect);
  expect((await migrateCreate(config, "start")).refused).toBeUndefined();
  expect(await migrate(config)).toBeUndefined();
  await project.adapter.executeQuery(
    await insertingPosts(dialect, ["row1"], table)
  );
}

/** The part of a stored snapshot a hand-written drop takes its entity out of. */
interface StoredSnapshot {
  migrationHash: string;
  snapshot: { tables: { name: string }[] };
  entities: Record<"collections" | "singles", Record<string, unknown>>;
  contributions?: Record<string, unknown>;
}

/**
 * A migration written by hand after the one named `after`: it drops `table`, and its snapshot is
 * that one's without the entity.
 */
function droppedByHand(
  dialect: TestDialect,
  entity: { kind: "collections" | "singles"; slug: string; table: string },
  after = "start"
): void {
  const quoted =
    dialect === "mysql" ? `\`${entity.table}\`` : `"${entity.table}"`;
  const sql = `-- Migration: dropped_by_hand\n\n-- UP\nDROP TABLE ${quoted}${dialect === "postgresql" ? " CASCADE" : ""};\n\n-- DOWN\n`;
  const recorded = JSON.parse(
    readFileSync(pathOf(after, "snapshot"), "utf8")
  ) as StoredSnapshot;
  // The premise: the file before it records the entity and its table.
  expect(Object.keys(recorded.entities[entity.kind])).toContain(entity.slug);
  expect(recorded.snapshot.tables.map(({ name }) => name)).toContain(
    entity.table
  );
  recorded.migrationHash = computeMigrationHash(sql);
  recorded.snapshot.tables = recorded.snapshot.tables.filter(
    ({ name }) => name !== entity.table
  );
  delete recorded.entities[entity.kind][entity.slug];
  if (recorded.contributions) delete recorded.contributions[entity.table];
  const path = join(
    project.dir,
    "migrations",
    "20261113_130000_000_dropped_by_hand.sql"
  );
  writeFileSync(path, sql);
  writeFileSync(
    join(
      project.dir,
      "migrations",
      "meta",
      basename(path).replace(".sql", ".snapshot.json")
    ),
    JSON.stringify(recorded, null, 2)
  );
}

const TAGS_ENTITY = {
  kind: "collections",
  slug: TAGS,
  table: TAGS_TABLE,
} as const;

/** The migration files the ledger records, whatever their outcome. */
async function attempted(): Promise<string[]> {
  const rows = await project.adapter.select<{ filename: string | null }>(
    "nextly_schema_events",
    {}
  );
  return rows.flatMap(row => (row.filename === null ? [] : [row.filename]));
}

describeEachDialect(
  "nextly migrate over a drop of something in use",
  dialect => {
    it("refuses a drop of a collection another entity's field still names", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], singles: [settings] }),
        TAGS_TABLE
      );
      droppedByHand(dialect, TAGS_ENTITY);

      const refused = await migrate(
        appWith({ collections: [], singles: [settings] })
      );

      expect(refused, "applied").toContain(
        `"${TAGS}" cannot be deleted while other schema depends on it. Fields that point at it: the Single ${SETTINGS}.featured.`
      );
      expect(await stands(TAGS_TABLE)).toBe(true);
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
      // Refused before the run records an attempt at the file.
      expect((await attempted()).join()).not.toContain("dropped_by_hand");
    });

    it("refuses a drop of a Single a declared foreign key points at", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [], singles: [home] }, [linksToHome]),
        HOME_TABLE
      );
      const keys = await liveForeignKeys(project.adapter, dialect, LINKS_TABLE);
      expect(keys.join(), "the key is there").toContain(HOME_TABLE);
      droppedByHand(dialect, {
        kind: "singles",
        slug: HOME,
        table: HOME_TABLE,
      });

      const refused = await migrate(
        appWith({ collections: [], singles: [] }, [linksToHome])
      );

      expect(refused, "applied").toContain(
        `"${HOME}" cannot be deleted while other schema depends on it.`
      );
      expect(refused).toContain(
        `Foreign keys that point at its tables: "fk_${LINKS_TABLE}_home_id" on "${LINKS_TABLE}" (${LINKS_OWNER}).`
      );
      expect(await columnValues(project.adapter, HOME_TABLE, "id")).toEqual([
        "row1",
      ]);
      // PostgreSQL's CASCADE would have taken the key and left its table.
      expect(
        await liveForeignKeys(project.adapter, dialect, LINKS_TABLE)
      ).toEqual(keys);
      expect((await attempted()).join()).not.toContain("dropped_by_hand");
    });

    it("refuses a drop of a Single a plugin's foreign key points at, on a database that already held it", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [], singles: [home] }),
        HOME_TABLE
      );
      droppedByHand(dialect, {
        kind: "singles",
        slug: HOME,
        table: HOME_TABLE,
      });

      // The plugin's module, which adds the key, is pending in the same run and runs before the file.
      const refused = await migrate(
        appWith({
          collections: [],
          singles: [],
          plugins: [await linkerPlugin()],
        })
      );

      expect(refused, "applied").toContain(
        `"${HOME}" cannot be deleted while other schema depends on it.`
      );
      expect(refused).toContain(
        `Foreign keys that point at its tables: "fk_${LINKER_TABLE}_home_id" on "${LINKER_TABLE}" (plugin "${LINKER}").`
      );
      expect(await columnValues(project.adapter, HOME_TABLE, "id")).toEqual([
        "row1",
      ]);
      expect((await attempted()).join()).not.toContain("dropped_by_hand");
    });

    it("refuses a drop of a collection whose table holds a plugin's column and index, naming them", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], plugins: [markerPlugin] }),
        TAGS_TABLE
      );
      const quote = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      await project.adapter.executeQuery(
        `UPDATE ${quote(TAGS_TABLE)} SET ${quote(MARKER_COLUMN)} = 'kept'`
      );
      const indexes = await liveIndexes(project.adapter, TAGS_TABLE);
      const index = indexes.find(name => name.includes(MARKER_COLUMN));
      expect(index, indexes.join()).toBeDefined();
      droppedByHand(dialect, TAGS_ENTITY);

      const refused = await migrate(
        appWith({ collections: [], plugins: [markerPlugin] })
      );

      expect(refused, "applied").toContain(
        `"${TAGS}" cannot be deleted while other schema depends on it.`
      );
      expect(refused).toContain(
        `the column "${MARKER_COLUMN}" on "${TAGS_TABLE}" (plugin "${MARKER_PLUGIN}")`
      );
      expect(refused).toContain(index);
      expect(
        await columnValues(project.adapter, TAGS_TABLE, MARKER_COLUMN)
      ).toEqual(["kept"]);
      expect(await liveIndexes(project.adapter, TAGS_TABLE)).toEqual(indexes);
      expect((await attempted()).join()).not.toContain("dropped_by_hand");
    });

    it("applies a drop of a collection nothing uses", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags] }),
        TAGS_TABLE
      );
      droppedByHand(dialect, TAGS_ENTITY);

      expect(await migrate(appWith({ collections: [] }))).toBeUndefined();

      expect(await stands(TAGS_TABLE)).toBe(false);
    });

    it("applies a drop once an earlier file of the same run stops naming the collection", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], singles: [settings] }),
        TAGS_TABLE
      );
      const unnamed = await migrateCreate(
        appWith({ collections: [plainTags], singles: [settingsWithoutTags] }),
        "unnamed"
      );
      expect(unnamed.refused).toBeUndefined();
      droppedByHand(dialect, TAGS_ENTITY, "unnamed");

      expect(
        await migrate(
          appWith({ collections: [], singles: [settingsWithoutTags] })
        )
      ).toBeUndefined();

      expect(await stands(TAGS_TABLE)).toBe(false);
    });
  }
);
