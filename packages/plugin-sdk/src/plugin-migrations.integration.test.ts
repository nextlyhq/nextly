/**
 * A plugin's test applies the plugin's own migration modules and starts on
 * what they made, as an install's upgrade does, on every dialect this machine
 * is configured for, importing nothing of nextly's beyond the SDK's testing
 * entry. The fixture is `__tests__/shelf-plugin`: `shelf__books` in its first
 * module, `shelf__labels` in its second.
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";
import { col, defineTable } from "@nextlyhq/plugin-sdk/schema";
import { afterEach, describe, expect, it } from "vitest";

import { migrations } from "./__tests__/shelf-plugin/migrations";
import { SHELF_PLUGIN, shelfPlugin } from "./__tests__/shelf-plugin/plugin";
import { books, labels } from "./__tests__/shelf-plugin/schema";
import {
  applyPluginMigrations,
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "./testing";

const [first, second] = migrations.map(module => module.name);

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The instance's options for a dialect: the default in-memory SQLite, or a throwaway server database. */
const on = (dialect: TestDialect) => (dialect === "sqlite" ? {} : { dialect });

/** A table's column names, as the database holds them. */
async function columnsOf(
  t: TestNextly,
  dialect: TestDialect,
  table: string
): Promise<string[]> {
  const sql =
    dialect === "sqlite"
      ? `SELECT name FROM pragma_table_info('${table}')`
      : dialect === "postgresql"
        ? `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`
        : `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`;
  const rows = await t.adapter.executeQuery<{ name: string }>(sql);
  return rows.map(row => row.name).sort();
}

/** The ledger's applied rows for the fixture's modules, by ledger name. */
async function appliedModules(t: TestNextly): Promise<string[]> {
  const rows = await t.adapter.select<{
    event_type?: string;
    eventType?: string;
    status: string;
    filename: string | null;
  }>("nextly_schema_events");
  return rows
    .filter(
      row =>
        (row.event_type ?? row.eventType) === "file_apply" &&
        row.status === "applied"
    )
    .map(row => row.filename ?? "")
    .filter(name => name.startsWith(`plugin:${SHELF_PLUGIN}/`))
    .sort();
}

/**
 * The plugin as its code would stand with a column no module creates: what
 * the development push would add, and a production start must not.
 */
const withUnmigratedColumn = {
  ...shelfPlugin,
  contributes: {
    ...shelfPlugin.contributes,
    schema: {
      ...shelfPlugin.contributes!.schema!,
      tables: [
        defineTable("books", {
          id: col.id(),
          title: col.shortText(),
          subtitle: col.shortText({ nullable: true }),
          ...col.timestamps(),
        }),
        labels,
      ],
    },
  },
};

/**
 * The plugin as its first release shipped it: its first table, the one module
 * that creates it, and the version that module ends at. A plugin declares the
 * version its newest module ends at, so an earlier release is its earlier
 * modules, never the current plugin stopped short.
 */
const firstRelease = {
  ...shelfPlugin,
  schemaVersion: 1,
  contributes: {
    ...shelfPlugin.contributes,
    schema: {
      ...shelfPlugin.contributes!.schema!,
      tables: [books],
      migrations: migrations.slice(0, 1),
    },
  },
};

/** A plugin that ships no migration modules, and no schema to need them. */
const companion = definePlugin({
  name: "shelf-companion-fixture",
  version: "0.0.0",
  nextly: "*",
});

/** The fixture declaring that it requires the companion. */
const requiresCompanion = {
  ...shelfPlugin,
  dependsOn: { [companion.name]: "*" },
};

/** The fixture as a release that has removed its schema, and with it every module. */
const withoutSchema = { ...shelfPlugin, contributes: {} };

describe("the fixture's modules", () => {
  it("are two, one table each, so a stopping point between them means something", () => {
    expect(migrations).toHaveLength(2);
    expect([books.name, labels.name]).toEqual(["books", "labels"]);
  });
});

describe.each(getConfiguredTestDialects())(
  "a plugin's migration modules in its own test (%s)",
  dialect => {
    it("applies the modules through the runner up to a stopping point, then only the rest", async () => {
      current = await createTestNextly(on(dialect));

      const upTo = await applyPluginMigrations(current, shelfPlugin, {
        through: first,
      });
      expect(upTo.applied).toEqual([`plugin:${SHELF_PLUGIN}/${first}`]);
      expect(await current.adapter.tableExists("shelf__books")).toBe(true);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(false);
      expect(await appliedModules(current)).toEqual([
        `plugin:${SHELF_PLUGIN}/${first}`,
      ]);

      const rest = await applyPluginMigrations(current, shelfPlugin);
      expect(rest.applied).toEqual([`plugin:${SHELF_PLUGIN}/${second}`]);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
      expect(await appliedModules(current)).toEqual(
        [
          `plugin:${SHELF_PLUGIN}/${first}`,
          `plugin:${SHELF_PLUGIN}/${second}`,
        ].sort()
      );
    });

    it("starts on the tables the modules made, with the development push off", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [withUnmigratedColumn],
        pluginMigrations: true,
      });
      expect(await columnsOf(current, dialect, "shelf__books")).not.toContain(
        "subtitle"
      );
      expect(await columnsOf(current, dialect, "shelf__books")).toContain(
        "title"
      );
    });

    it("adds the column through the development push when no modules lay the database down", async () => {
      // The control for the test above: the same plugin, started as the harness
      // starts by default, gains the column its modules never create.
      current = await createTestNextly({
        ...on(dialect),
        plugins: [withUnmigratedColumn],
      });
      expect(await columnsOf(current, dialect, "shelf__books")).toContain(
        "subtitle"
      );
    });

    it("refuses the start, as an install's does, when the plugin's schema is ahead of its applied modules", async () => {
      const refused = await createTestNextly({
        ...on(dialect),
        plugins: [shelfPlugin],
        pluginMigrations: { through: { [SHELF_PLUGIN]: first } },
      }).then(
        instance => {
          current = instance;
          return undefined;
        },
        (error: unknown) => error
      );
      expect(refused).toMatchObject({ code: "PLUGIN_SCHEMA_BEHIND" });
    });

    it("starts on an earlier release's modules, then takes the rest as the upgrade's run does", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [firstRelease],
        pluginMigrations: true,
      });
      expect(await current.adapter.tableExists("shelf__books")).toBe(true);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(false);

      const rest = await applyPluginMigrations(current, shelfPlugin);
      expect(rest.applied).toEqual([`plugin:${SHELF_PLUGIN}/${second}`]);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
    });

    it("starts once every module is applied", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [shelfPlugin],
        pluginMigrations: true,
      });
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
    });

    it("applies a plugin's modules where a dependency it requires is one the instance started with", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [companion],
      });

      const all = await applyPluginMigrations(current, requiresCompanion);
      expect(all.applied).toEqual([
        `plugin:${SHELF_PLUGIN}/${first}`,
        `plugin:${SHELF_PLUGIN}/${second}`,
      ]);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
    });

    it("starts with a plugin that ships no modules beside one that does, both recorded as installed", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [companion, shelfPlugin],
        pluginMigrations: true,
      });
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
    });

    it("starts on an earlier release beside the dependency it requires, then takes the rest", async () => {
      current = await createTestNextly({
        ...on(dialect),
        plugins: [
          companion,
          { ...firstRelease, dependsOn: { [companion.name]: "*" } },
        ],
        pluginMigrations: true,
      });

      const rest = await applyPluginMigrations(current, requiresCompanion);
      expect(rest.applied).toEqual([`plugin:${SHELF_PLUGIN}/${second}`]);
      expect(await current.adapter.tableExists("shelf__labels")).toBe(true);
    });

    it("refuses a release that has removed every module the database applied, as nextly migrate refuses it", async () => {
      current = await createTestNextly(on(dialect));
      await applyPluginMigrations(current, shelfPlugin);

      const refused = await applyPluginMigrations(current, withoutSchema).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(refused).toMatchObject({
        code: "PLUGIN_MIGRATION_HISTORY_CHANGED",
      });
      expect(await appliedModules(current)).toEqual(
        [
          `plugin:${SHELF_PLUGIN}/${first}`,
          `plugin:${SHELF_PLUGIN}/${second}`,
        ].sort()
      );
    });
  }
);
