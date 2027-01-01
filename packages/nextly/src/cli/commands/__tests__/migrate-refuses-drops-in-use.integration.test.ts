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
 * A production start that runs the migrations drops nothing either: it logs the refusal and serves
 * the database as it is.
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
import {
  _resetBootMigrationsGateForTest,
  assertBootMigrationsNotRefused,
} from "../../../init/boot-migrations-gate";
import { runProdMigrationsIfEnabled } from "../../../init/prod-migrations";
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

/** How often a run asked whether its files drop anything in use. */
const asked = vi.hoisted(() => ({ times: 0 }));
vi.mock("../../../domains/schema/migrate/drops-in-use", async original => {
  const real =
    await original<
      typeof import("../../../domains/schema/migrate/drops-in-use")
    >();
  return {
    ...real,
    refuseDropsInUse: (args: Parameters<typeof real.refuseDropsInUse>[0]) => {
      asked.times += 1;
      return real.refuseDropsInUse(args);
    },
  };
});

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

/** A plugin whose own table's key points at an entity's, the Single's unless said. */
const LINKER = "@t/dep-linker";
const LINKER_TABLE = "lk__links";

/**
 * The plugin, shipping the module that creates its table and key. A key to an entity the
 * configuration declares is refused, since the plugin's modules run before the app's files create
 * the entity's table; one to a table the database already holds is not, so this is what a plugin
 * installed after the Single was removed from code can still ship.
 */
async function linkerPlugin(target = HOME_TABLE) {
  const links = defineTable(
    "links",
    { id: col.id(), homeId: col.shortText({ nullable: true }) },
    {
      foreignKeys: [
        {
          columns: ["homeId"],
          references: { table: target, columns: ["id"] },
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

/**
 * A plugin that adds a hidden column and an index to TAGS's table wherever that table is there. Once
 * the configuration drops the collection, its hook says nothing of them, while the database holds
 * both, with the column's values.
 */
const markerWhereTagsAre = definePlugin({
  name: MARKER_PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      extend: [
        ({ schema }) => {
          if (schema.getTable(TAGS_TABLE) === undefined) return;
          schema.extendTable(TAGS_TABLE, {
            columns: { [MARKER_COLUMN]: col.shortText({ nullable: true }) },
            indexes: [{ columns: [MARKER_COLUMN] }],
          });
        },
      ],
    },
  },
});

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

const HOME_ENTITY = {
  kind: "singles",
  slug: HOME,
  table: HOME_TABLE,
} as const;

/** After the hand-written drop's own time, so the file made then runs after it. */
const AFTER_THE_DROP = new Date(Date.UTC(2026, 10, 13, 14));

/** Leaves the Single's row as `db:sync` does: with `fields`, and no migration that records them. */
async function registryHolds(fields: unknown): Promise<void> {
  await project.adapter.update(
    "dynamic_singles",
    { fields: JSON.parse(JSON.stringify(fields)) },
    { and: [{ column: "slug", op: "=", value: SETTINGS }] }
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
      // The field answers for the key its column may hold, so that is not named beside it.
      expect(refused).not.toContain("Foreign keys that point at its tables");
      // Said as the refusal it is, with what to do, and not as an error to report.
      expect(refused).toContain("(ENTITY_IN_USE)");
      expect(refused).toContain("Next: Remove the uses named above");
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
        appWith({ collections: [plainTags], plugins: [markerWhereTagsAre] }),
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
        appWith({ collections: [], plugins: [markerWhereTagsAre] })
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

    it("drops nothing at a production start, which logs the refusal and serves on", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], singles: [settings] }),
        TAGS_TABLE
      );
      droppedByHand(dialect, TAGS_ENTITY);
      const logged: { level: string; line: string }[] = [];
      const keep = (level: string) => (line: unknown) => {
        logged.push({ level, line: String(line) });
      };
      const config = appWith({ collections: [], singles: [settings] });
      const started = {
        ...config,
        db: {
          ...config.db,
          runMigrationsOnBoot: true,
          migrationsDir: join(project.dir, "migrations"),
          uiSchemaFile: join(project.dir, "ui-schema.json"),
        },
      } as never;
      vi.stubEnv("NODE_ENV", "production");
      // The operator has agreed to the deletion: the use is all that refuses it.
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", TAGS_TABLE);
      try {
        const migrated = await runProdMigrationsIfEnabled({
          config: started,
          served: started,
          adapter: Object.assign(project.adapter, { dialect }) as never,
          logger: {
            debug: keep("debug"),
            info: keep("info"),
            warn: keep("warn"),
            error: keep("error"),
          },
        });

        expect(migrated).toBe(false);
        // The start is let through, and so is every later one of the process.
        expect(() => assertBootMigrationsNotRefused()).not.toThrow();
      } finally {
        vi.unstubAllEnvs();
        _resetBootMigrationsGateForTest();
      }

      const refusals = logged.filter(({ line }) =>
        line.includes(
          `"${TAGS}" cannot be deleted while other schema depends on it.`
        )
      );
      expect(
        refusals.map(({ level }) => level),
        logged.map(({ line }) => line).join("\n")
      ).toEqual(["error"]);
      expect(refusals[0].line).toContain(`the Single ${SETTINGS}.featured`);
      expect(refusals[0].line).toContain("The app will continue");
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
      expect((await attempted()).join()).not.toContain("dropped_by_hand");
    });

    it("applies a drop of a collection nothing uses, and its table and rows are gone", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags] }),
        TAGS_TABLE
      );
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
      droppedByHand(dialect, TAGS_ENTITY);

      expect(await migrate(appWith({ collections: [] }))).toBeUndefined();

      expect(await stands(TAGS_TABLE)).toBe(false);
      await expect(
        columnValues(project.adapter, TAGS_TABLE, "id")
      ).rejects.toThrow();
      const rows = await project.adapter.select<{ slug: string }>(
        "dynamic_collections",
        {}
      );
      expect(rows.map(row => row.slug)).not.toContain(TAGS);
      expect((await attempted()).join()).toContain("dropped_by_hand");
    });

    it("applies the whole history to a new database, a drop of what today's configuration keys to again included", async () => {
      const config = appWith({ collections: [], singles: [home] }, [
        linksToHome,
      ]);
      await boot(dialect);
      expect(
        (
          await migrateCreate(
            appWith({ collections: [], singles: [home] }),
            "start"
          )
        ).refused
      ).toBeUndefined();
      droppedByHand(dialect, {
        kind: "singles",
        slug: HOME,
        table: HOME_TABLE,
      });
      // Written after the drop: the Single is made again, now with the key into it.
      expect(
        (
          await migrateCreate(
            config,
            "again",
            new Date(Date.UTC(2026, 10, 13, 14))
          )
        ).refused
      ).toBeUndefined();

      expect(await migrate(config)).toBeUndefined();

      expect(await stands(HOME_TABLE)).toBe(true);
      expect(
        (await liveForeignKeys(project.adapter, dialect, LINKS_TABLE)).join()
      ).toContain(HOME_TABLE);
    });

    it("applies a drop of a Single made again later, on a database that does not hold the key into it yet", async () => {
      const plain = appWith({ collections: [], singles: [home] });
      const keyed = appWith({ collections: [], singles: [home] }, [
        linksToHome,
      ]);
      await startedWith(dialect, plain, HOME_TABLE);
      droppedByHand(dialect, HOME_ENTITY);
      // Written after the drop: the Single is made again, now with the key into it.
      expect(
        (await migrateCreate(keyed, "again", AFTER_THE_DROP)).refused
      ).toBe(undefined);

      expect(await migrate(keyed)).toBeUndefined();

      // The drop ran, and the Single made again is there, empty, with the key into it.
      expect(await columnValues(project.adapter, HOME_TABLE, "id")).toEqual([]);
      expect(
        (await liveForeignKeys(project.adapter, dialect, LINKS_TABLE)).join()
      ).toContain(HOME_TABLE);
    });

    it("refuses a drop of a Single made again later, where the database holds the key into it", async () => {
      const keyed = appWith({ collections: [], singles: [home] }, [
        linksToHome,
      ]);
      await startedWith(dialect, keyed, HOME_TABLE);
      droppedByHand(dialect, HOME_ENTITY);
      expect(
        (await migrateCreate(keyed, "again", AFTER_THE_DROP)).refused
      ).toBe(undefined);

      const refused = await migrate(keyed);

      expect(refused, "applied").toContain(
        `Foreign keys that point at its tables: "fk_${LINKS_TABLE}_home_id" on "${LINKS_TABLE}" (${LINKS_OWNER}).`
      );
      expect(await columnValues(project.adapter, HOME_TABLE, "id")).toEqual([
        "row1",
      ]);
    });

    it("refuses a drop of a collection the table of a removed plugin still has a key into", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags] }),
        TAGS_TABLE
      );
      droppedByHand(dialect, TAGS_ENTITY);
      // The plugin's module makes its table and key before the app's files run, and the run is refused.
      const plugin = await linkerPlugin(TAGS_TABLE);
      expect(
        await migrate(appWith({ collections: [], plugins: [plugin] }))
      ).toContain(`on "${LINKER_TABLE}" (plugin "${LINKER}")`);
      const keys = await liveForeignKeys(
        project.adapter,
        dialect,
        LINKER_TABLE
      );
      expect(keys.join(), "the key is there").toContain(TAGS_TABLE);

      // Out of the configuration, the plugin declares nothing, and its table and key stay.
      const refused = await migrate(appWith({ collections: [] }));

      // Named by the check of what other owners built, which reads the database's keys.
      expect(refused, "applied").toContain("(FOREIGN_ELEMENT_REMOVED)");
      expect(refused).toContain(`on ${LINKER_TABLE} points at`);
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
      expect(
        await liveForeignKeys(project.adapter, dialect, LINKER_TABLE)
      ).toEqual(keys);
    });

    it("refuses a drop of a collection a field names that only the registry holds", async () => {
      const unnamed = appWith({
        collections: [plainTags],
        singles: [settingsWithoutTags],
      });
      await startedWith(dialect, unnamed, TAGS_TABLE);
      await registryHolds(settings.fields);
      droppedByHand(dialect, TAGS_ENTITY);

      const refused = await migrate(
        appWith({ collections: [], singles: [settingsWithoutTags] })
      );

      expect(refused, "applied").toContain(
        `Fields that point at it: the Single ${SETTINGS}.featured.`
      );
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
    });

    it("refuses a drop of a collection a field names that an applied migration removed and the registry holds again", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], singles: [settings] }),
        TAGS_TABLE
      );
      const unnamed = appWith({
        collections: [plainTags],
        singles: [settingsWithoutTags],
      });
      expect((await migrateCreate(unnamed, "unnamed")).refused).toBe(undefined);
      expect(await migrate(unnamed)).toBeUndefined();
      await registryHolds(settings.fields);
      droppedByHand(dialect, TAGS_ENTITY, "unnamed");

      const refused = await migrate(
        appWith({ collections: [], singles: [settingsWithoutTags] })
      );

      expect(refused, "applied").toContain(
        `Fields that point at it: the Single ${SETTINGS}.featured.`
      );
      expect(await columnValues(project.adapter, TAGS_TABLE, "id")).toEqual([
        "row1",
      ]);
    });

    it("applies a drop once an earlier file stops naming the collection, where the start records no field list", async () => {
      await startedWith(
        dialect,
        appWith({ collections: [plainTags], singles: [settings] }),
        TAGS_TABLE
      );
      const unnamed = appWith({
        collections: [plainTags],
        singles: [settingsWithoutTags],
      });
      expect((await migrateCreate(unnamed, "unnamed")).refused).toBe(undefined);
      droppedByHand(dialect, TAGS_ENTITY, "unnamed");
      // As a record that holds the Single and not its fields.
      const start = pathOf("start", "snapshot");
      const recorded = JSON.parse(readFileSync(start, "utf8")) as {
        entities: {
          singles: Record<string, { settings: { fields?: unknown } }>;
        };
      };
      expect(recorded.entities.singles[SETTINGS].settings.fields).toBeDefined();
      delete recorded.entities.singles[SETTINGS].settings.fields;
      writeFileSync(start, JSON.stringify(recorded, null, 2));

      expect(
        await migrate(
          appWith({ collections: [], singles: [settingsWithoutTags] })
        )
      ).toBeUndefined();

      expect(await stands(TAGS_TABLE)).toBe(false);
    });

    it("asks nothing where no file is pending", async () => {
      const config = appWith({ collections: [plainTags] });
      asked.times = 0;
      await startedWith(dialect, config, TAGS_TABLE);
      // CONTROL: the run that applied a file did ask.
      expect(asked.times).toBe(1);

      expect(await migrate(config)).toBeUndefined();

      expect(asked.times).toBe(1);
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
