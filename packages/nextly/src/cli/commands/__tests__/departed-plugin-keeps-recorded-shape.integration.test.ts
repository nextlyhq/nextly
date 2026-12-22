/**
 * What a plugin taken out of the configuration added keeps the shape the migration history
 * recorded, on every road that reads that history, on every configured dialect:
 *
 * - its own collection keeps its whole table: the column and the index its schema hook added there,
 *   and the JSON column of its own field type, which nothing registers once it is gone;
 * - an app collection's field of its type, the one it made or a new one, is refused by
 *   `migrate:create`, naming the field and the type, and nothing is written: no road guesses text;
 * - its index on an app collection's column and its column on `users` are kept, as the snapshot's
 *   owners record names them; a history written before that record drops them, as it always has.
 *
 * Each case migrates with the plugin configured, then takes it out and runs `migrate:create`,
 * `migrate:check` (which reads no database) and `nextly migrate`, for real, and reads the database
 * after: the part is there with its type, and no migration was written to change it.
 *
 * Only the configuration is faked, as `loadConfig` returns it, with the plugin's collection folded
 * in beside the app's, and the plugin's field type registered while it is listed, as the loader
 * does both. Each case owns its database: a throwaway one on PostgreSQL and MySQL, a temporary file
 * on SQLite.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the config file says now: what `loadConfig` returns for it. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    appConfig: loaded.config,
    configPath: "/virtual/nextly.config.ts",
    dependencies: [],
  }),
}));

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, number, text } from "../../../config";
import type { SchemaHook } from "../../../domains/schema/extension/draft";
import { col } from "../../../domains/schema/extension/dsl";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../../domains/schema/field-types/field-type-registry";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import type { TableSpec } from "../../../domains/schema/pipeline/diff/types";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { definePlugin } from "../../../plugins/plugin-context";
import { getConfiguredTestDialects } from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";
import { openCollectionRegistry } from "../db-sync-registry";
import { runMigrate } from "../migrate";
import { runMigrateBaseline } from "../migrate-baseline";
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";

const PLUGIN = "@test/krs";
/** The plugin's own field type, stored as JSON. */
const RATING = "krs-rating";
const EVENTS_TABLE = "dc_krs_events";
const NOTES_TABLE = "dc_krs_notes";
/** What the plugin's hook adds to its own collection's table. */
const HOOK_COLUMN = "krs_stamp";
const HOOK_INDEX = "idx_krs_venue";
/** What the plugin's hook adds to the app's collection's table and to `users`. */
const APP_TABLE_INDEX = "idx_krs_code";
const USER_COLUMN = "krs_note";

/** The plugin's collection, with a field of the plugin's own type. */
const EVENTS = defineCollection({
  slug: "krs_events",
  fields: [
    text({ name: "venue", validation: { maxLength: 60 } }),
    { name: "score", type: RATING } as never,
  ],
});

/** The plugin: its collection, its field type, and a hook adding to its table, the app's and `users`. */
const THE_PLUGIN = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [EVENTS],
    fieldTypes: [
      { type: RATING, storage: "json", component: "@test/krs/rating" },
    ],
    schema: {
      extend: [
        // Typed here: the literal is cast whole (its collection's field names a type the config
        // surface does not list), so the hook takes no type from it.
        (({ schema }) => {
          schema.extendTable(EVENTS_TABLE, {
            columns: { [HOOK_COLUMN]: col.shortText({ nullable: true }) },
            indexes: [{ columns: ["venue"], name: HOOK_INDEX }],
          });
          schema.extendTable(NOTES_TABLE, {
            indexes: [{ columns: ["code"], name: APP_TABLE_INDEX }],
          });
          schema.extendTable("users", {
            columns: { [USER_COLUMN]: col.shortText({ nullable: true }) },
          });
        }) satisfies SchemaHook,
      ],
    },
  },
} as never);

/** The app's own collection, with `fields` beside its own. */
const notes = (fields: unknown[] = []) =>
  defineCollection({
    slug: "krs_notes",
    fields: [
      text({ name: "title" }),
      number({ name: "code" }),
      ...(fields as never[]),
    ],
  });

const RATED = { name: "rating", type: RATING };

/**
 * A plugin with no entity of its own: its hook adds an index and a column to the app's collection,
 * both of which `db:sync` makes (it leaves core tables to `nextly migrate`).
 */
const HOOK_COLUMN_ON_NOTES = "krs_hook_mark";
const HOOK_ONLY = definePlugin({
  name: "@test/krs-hook",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      extend: [
        (({ schema }) => {
          schema.extendTable(NOTES_TABLE, {
            columns: {
              [HOOK_COLUMN_ON_NOTES]: col.shortText({ nullable: true }),
            },
            indexes: [{ columns: ["code"], name: APP_TABLE_INDEX }],
          });
        }) satisfies SchemaHook,
      ],
    },
  },
});

/** The configuration with `HOOK_ONLY` or without it, on migration files. */
function hookOnlyConfig(withPlugin: boolean) {
  const config = defineConfig({
    collections: [notes()],
    ...(withPlugin ? { plugins: [HOOK_ONLY] } : {}),
  });
  return { ...config, db: { ...config.db, migrationsDir: "./migrations" } };
}

/** The app's own column on `users`, so the plugin is not the table's only contributor. */
const appOnUsers: SchemaHook = ({ schema }) => {
  schema.extendTable("users", {
    columns: { krs_app_note: col.shortText({ nullable: true }) },
  });
};

/**
 * The configuration, the plugin's collection folded in while it is listed, on migration files;
 * with `appHook`, the app's own hook adding to `users` too.
 */
function configOf(
  withPlugin: boolean,
  noteFields: unknown[] = [],
  appHook = false
) {
  const config = defineConfig({
    collections: [notes(noteFields), ...(withPlugin ? [EVENTS] : [])],
    ...(withPlugin ? { plugins: [THE_PLUGIN] as never } : {}),
  });
  return {
    ...config,
    db: {
      ...config.db,
      migrationsDir: "./migrations",
      ...(appHook ? { schema: { extend: [appOnUsers] } } : {}),
    },
  };
}

for (const dialect of getConfiguredTestDialects()) {
  describe(`what a departed plugin added keeps its recorded shape (${dialect})`, () => {
    let dir: string;
    let drop: () => Promise<void>;
    let adapter: DrizzleAdapter;
    let close: () => Promise<void>;

    function context(): CommandContext {
      return {
        logger: createLogger({ quiet: true }),
        options: {},
        cwd: dir,
      } as CommandContext;
    }

    /**
     * A command run with nobody to ask. One that exits 0, as `migrate:create` does with nothing to
     * write, has finished; any other exit fails, naming its code.
     */
    async function command(run: () => Promise<void>): Promise<void> {
      clearCachedSnapshot();
      clearLiveSnapshots();
      setNonInteractive(true);
      const finished = new Error("the command exited 0");
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        if (code === 0 || code === undefined) throw finished;
        throw new Error(`the command exited ${String(code)}`);
      });
      try {
        await run();
      } catch (error) {
        if (error !== finished) throw error;
      } finally {
        exit.mockRestore();
        setNonInteractive(false);
      }
    }

    const migrateCreate = (
      name: string,
      options: Record<string, unknown> = {}
    ) =>
      command(() =>
        runMigrateCreate(name, { cwd: dir, ...options } as never, context())
      );
    const migrate = () =>
      command(() =>
        runMigrate({ cwd: dir, throwOnFailure: true } as never, context())
      );
    const migrateCheck = () =>
      command(() => runMigrateCheck({ cwd: dir, dialect } as never, context()));

    /** The plugin's field type, registered as the loader registers it while the plugin is listed. */
    function listed(): void {
      clearFieldTypes();
      registerFieldType({
        type: RATING,
        storage: "json",
        component: "@test/krs/rating",
      } as never);
    }

    /** Migrated with the plugin listed, then the plugin taken out: its type no longer registered. */
    async function migratedThenTakenOut(
      noteFields: unknown[] = [],
      appHook = false
    ): Promise<void> {
      mkdirSync(join(dir, "migrations"));
      listed();
      loaded.config = configOf(true, noteFields, appHook);
      await migrateCreate("with_plugin");
      await migrate();
      clearFieldTypes();
      loaded.config = configOf(false, noteFields, appHook);
    }

    /** The migration files, every dialect's, by name. */
    function migrationFiles(): string[] {
      return readdirSync(join(dir, "migrations"), { recursive: true })
        .map(String)
        .filter(name => name.endsWith(".sql"))
        .sort();
    }

    /** The database's tables `names`, by name. */
    async function live(...names: string[]): Promise<Map<string, TableSpec>> {
      const { tables } = await introspectLiveSnapshot(
        adapter.getDrizzle(),
        dialect,
        names
      );
      return new Map(tables.map(table => [table.name, table]));
    }

    const columnType = (table: TableSpec | undefined, name: string) =>
      table?.columns.find(column => column.name === name)?.type;
    const indexNames = (table: TableSpec | undefined) =>
      (table?.indexes ?? []).map(index => index.name);

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-kept-shape-"));
      let url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      close = async () => {};
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_krs");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      _resetEnvCache();
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      const opened = await openCollectionRegistry(
        createLogger({ quiet: true })
      );
      if (opened === undefined) throw new Error("the database is not there");
      adapter = opened.adapter;
      close = () => opened.adapter.disconnect();
    }, 60_000);

    afterEach(async () => {
      vi.restoreAllMocks();
      clearFieldTypes();
      try {
        await close().catch(() => {});
        await drop();
      } finally {
        vi.unstubAllEnvs();
        _resetEnvCache();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    it("keeps the plugin's own collection whole: its hook's column and index, and its type's JSON column", async () => {
      await migratedThenTakenOut();
      const before = (await live(EVENTS_TABLE)).get(EVENTS_TABLE);
      // What the plugin made, so what is checked below is that it stayed.
      expect(before?.columns.map(column => column.name)).toEqual(
        expect.arrayContaining([HOOK_COLUMN, "score"])
      );
      expect(indexNames(before)).toContain(HOOK_INDEX);
      const scoreType = columnType(before, "score");
      if (dialect !== "sqlite") expect(scoreType).toMatch(/json/);
      const files = migrationFiles();

      await migrateCreate("without_plugin", { acceptDataLoss: true });
      expect(migrationFiles()).toEqual(files);
      await migrateCheck();
      await migrate();

      const after = (await live(EVENTS_TABLE)).get(EVENTS_TABLE);
      expect(after?.columns.map(column => column.name)).toEqual(
        expect.arrayContaining([HOOK_COLUMN, "score"])
      );
      expect(indexNames(after)).toContain(HOOK_INDEX);
      expect(columnType(after, "score")).toBe(scoreType);
    }, 300_000);

    it("refuses an app field of the plugin's type, recorded or new, naming it and the type, and writes nothing", async () => {
      await migratedThenTakenOut([RATED]);
      const ratingType = columnType(
        (await live(NOTES_TABLE)).get(NOTES_TABLE),
        "rating"
      );
      if (dialect !== "sqlite") expect(ratingType).toMatch(/json/);
      const files = migrationFiles();
      loaded.config = configOf(false, [RATED, { name: "stars", type: RATING }]);

      // The refusal is printed in the error shape, on standard error.
      const printed = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(migrateCreate("new_field")).rejects.toThrow(/exited/);

      const lines = printed.mock.calls.map(call => call.join(" ")).join("\n");
      expect(lines).toMatch(new RegExp(`krs_notes\\.rating.*'${RATING}'`));
      expect(lines).toMatch(new RegExp(`krs_notes\\.stars.*'${RATING}'`));
      expect(migrationFiles()).toEqual(files);
      // And nothing ran: the column the plugin's type made is as it was, and no other was added.
      const after = (await live(NOTES_TABLE)).get(NOTES_TABLE);
      expect(columnType(after, "rating")).toBe(ratingType);
      expect(columnType(after, "stars")).toBeUndefined();
    }, 300_000);

    it("keeps its index on the app's collection and its column on users, as the owners record names them", async () => {
      await migratedThenTakenOut();
      const tables = await live(NOTES_TABLE, "users");
      expect(indexNames(tables.get(NOTES_TABLE))).toContain(APP_TABLE_INDEX);
      expect(columnType(tables.get("users"), USER_COLUMN)).toBeDefined();
      const files = migrationFiles();

      await migrateCreate("without_plugin", { acceptDataLoss: true });
      expect(migrationFiles()).toEqual(files);
      await migrateCheck();
      await migrate();

      const after = await live(NOTES_TABLE, "users");
      expect(indexNames(after.get(NOTES_TABLE))).toContain(APP_TABLE_INDEX);
      expect(columnType(after.get("users"), USER_COLUMN)).toBeDefined();
    }, 300_000);

    // Whether the plugin is the only contributor to `users` or the app adds its own column there,
    // the kept column stays recorded on the table through every later migration: two unrelated
    // ones, each written and applied with the plugin gone, the second reading the first's
    // snapshot. The plugin added back then adds it no second time.
    for (const appHook of [false, true]) {
      it(`keeps its column on users through two later migrations, and adds it no second time when the plugin comes back (${appHook ? "beside the app's own column" : "its only contributor"})`, async () => {
        const runs = [
          [number({ name: "later" })],
          [number({ name: "later" }), number({ name: "later_still" })],
        ];
        await migratedThenTakenOut([], appHook);
        for (const [index, fields] of runs.entries()) {
          loaded.config = configOf(false, fields, appHook);
          const files = migrationFiles();
          await migrateCreate(`later_${index}`, { acceptDataLoss: true });
          // A file was written for the change, and it names nothing of the plugin's: its column, as a
          // whole word (the app's collection is `krs_notes`).
          const added = migrationFiles().filter(name => !files.includes(name));
          expect(added.length, `run ${index}`).toBeGreaterThan(0);
          for (const name of added) {
            expect(
              readFileSync(join(dir, "migrations", name), "utf8"),
              `run ${index}: ${name}`
            ).not.toMatch(new RegExp(`\\b${USER_COLUMN}\\b`));
          }
          await migrateCheck();
          await migrate();
          expect(
            columnType((await live("users")).get("users"), USER_COLUMN),
            `run ${index}`
          ).toBeDefined();
        }

        // The plugin added back, its type registered again: nothing to add, and the run applies.
        listed();
        loaded.config = configOf(true, runs[1], appHook);
        const files = migrationFiles();
        await migrateCreate("plugin_back");
        expect(migrationFiles()).toEqual(files);
        await migrateCheck();
        await migrate();
        expect(
          columnType((await live("users")).get("users"), USER_COLUMN)
        ).toBeDefined();
      }, 300_000);
    }

    // A database adopted with `migrate:baseline` starts its history there: that first snapshot
    // records whose the plugin's parts are, so taking the plugin out before any other migration
    // keeps them.
    it("a baseline records whose the plugin's parts are, so taking it out before any other migration keeps them", async () => {
      loaded.config = hookOnlyConfig(true);
      await command(() =>
        runDbSync({ cwd: dir, autoSync: true } as never, context())
      );
      mkdirSync(join(dir, "migrations"));
      await command(() => runMigrateBaseline({ cwd: dir } as never, context()));
      const before = (await live(NOTES_TABLE)).get(NOTES_TABLE);
      expect(indexNames(before)).toContain(APP_TABLE_INDEX);
      expect(columnType(before, HOOK_COLUMN_ON_NOTES)).toBeDefined();
      const files = migrationFiles();
      expect(files.length).toBeGreaterThan(0);

      loaded.config = hookOnlyConfig(false);
      await migrateCreate("without_plugin", { acceptDataLoss: true });
      // Whatever it writes (the settings the baseline did not record), it names neither part.
      for (const name of migrationFiles().filter(n => !files.includes(n))) {
        const sql = readFileSync(join(dir, "migrations", name), "utf8");
        expect(sql, name).not.toContain(HOOK_COLUMN_ON_NOTES);
        expect(sql, name).not.toContain(APP_TABLE_INDEX);
      }
      await migrate();
      const after = (await live(NOTES_TABLE)).get(NOTES_TABLE);
      expect(indexNames(after)).toContain(APP_TABLE_INDEX);
      expect(columnType(after, HOOK_COLUMN_ON_NOTES)).toBeDefined();
    }, 300_000);

    it("on a history written before the owners record, still reads those parts as removed", async () => {
      await migratedThenTakenOut();
      const meta = join(dir, "migrations", "meta");
      for (const name of readdirSync(meta).filter(f =>
        f.endsWith(".snapshot.json")
      )) {
        const file = JSON.parse(
          readFileSync(join(meta, name), "utf8")
        ) as Record<string, unknown>;
        delete file.owners;
        writeFileSync(join(meta, name), JSON.stringify(file, null, 2));
      }

      // The drop of the plugin's parts is a change no migration holds yet, as it was before.
      await expect(migrateCheck()).rejects.toThrow(/exited/);
    }, 300_000);
  });
}
