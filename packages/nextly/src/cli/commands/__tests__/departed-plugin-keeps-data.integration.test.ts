/**
 * A plugin taken out of the configuration keeps its data on every road, until someone chooses to
 * drop it, on every configured dialect: its collection, Single and field group, their registry
 * rows recorded as the plugin's, the rows they hold, and its settings. On a site that keeps
 * migration files, `nextly migrate` records it "removed from code, data kept"; and a plugin added
 * back takes the reinstall path a `--keep-data` uninstall takes: the boot refuses it until the
 * build's `nextly plugins install` reinstates it, and its rows are there.
 *
 * The roads, each a case: a hand edit then `nextly migrate`; `migrate:create`, with the data-loss
 * consent given, so what keeps the data is the rule and not a refusal; `migrate:check`, which
 * reads no database; a deploy (the build's `nextly migrate`, then `nextly plugins install --all`);
 * a development start's push; `db:sync` with `--remove-orphaned`; and a configuration reload.
 *
 * Only the configuration is faked, as `loadConfig` returns it, with the plugin's entities folded
 * in beside the app's as the loader folds them. Each case owns its database: a throwaway database
 * on PostgreSQL and MySQL, a temporary file on SQLite.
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
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { clearServices, shutdownServices } from "../../../di/register";
import { getService } from "../../../di/service-access";
import { CollectionRegistryService } from "../../../domains/collections/services/collection-registry-service";
import { FieldGroupRegistryService } from "../../../domains/field-groups/services/field-group-registry-service";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { resolveDataLossConsent } from "../../../domains/schema/migrate/data-loss-consent";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import { assertBootPluginsInstalled } from "../../../domains/schema/ownership/plugin-install-gate";
import { readPluginLifecycle } from "../../../domains/schema/ownership/plugin-lifecycle-state";
import { SchemaOwnersRepository } from "../../../domains/schema/ownership/schema-owners-repository";
import { SingleRegistryService } from "../../../domains/singles/services/single-registry-service";
import { reloadNextlyConfig } from "../../../init/reload-config";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
} from "../../../plugins/test-nextly";
import { pluginSettingsTables } from "../../../schemas/plugin-settings";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";
import { openCollectionRegistry } from "../db-sync-registry";
import { runMigrate } from "../migrate";
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";
import {
  runPluginInstallAll,
  runPluginUninstall,
} from "../plugin-lifecycle-runner";
import { runPruneCommand } from "../prune";

const PLUGIN = "@test/dpk";
const PLUGIN_SOURCE = `plugin:${PLUGIN}`;

/** The app's own collection, kept throughout. */
const NOTES = defineCollection({
  slug: "dpk_notes",
  fields: [text({ name: "body" })],
});
/** What the plugin contributes, as the loader's configuration holds it. */
const EVENTS = defineCollection({
  slug: "dpk_events",
  fields: [text({ name: "venue" })],
});
const SETTINGS = defineSingle({
  slug: "dpk_settings",
  fields: [text({ name: "brand" })],
});
const HERO = defineFieldGroup({
  slug: "dpk_hero",
  fields: [text({ name: "heading" })],
});

const EVENTS_TABLE = "dc_dpk_events";
const SETTINGS_TABLE = "single_dpk_settings";
/** The plugin's field group's table, under whichever names the site's storage is on. */
const HERO_TABLES = ["fg_dpk_hero", "comp_dpk_hero"];

/** The plugin, as the loader's configuration holds it beside the entities it folded in. */
const THE_PLUGIN = {
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [{ slug: EVENTS.slug }],
    singles: [{ slug: SETTINGS.slug }],
    fieldGroups: [{ slug: HERO.slug }],
  },
};

/** The plugin as an app's code lists it, for a start to fold. */
const asWritten = () =>
  definePlugin({
    name: PLUGIN,
    version: "1.0.0",
    nextly: "*",
    contributes: {
      collections: [EVENTS],
      singles: [SETTINGS],
      fieldGroups: [HERO],
    },
  } as never);

/** The configuration with the plugin, its entities folded in beside the app's own. */
function withPlugin() {
  return defineConfig({
    collections: [NOTES, EVENTS],
    singles: [SETTINGS],
    fieldGroups: [HERO],
    plugins: [THE_PLUGIN] as never,
  });
}

/** The configuration once its plugin line is taken out by hand. */
function withoutPlugin() {
  return defineConfig({ collections: [NOTES] });
}

/** A configuration on a site that keeps migration files. */
function onMigrations(config: ReturnType<typeof defineConfig>) {
  return { ...config, db: { ...config.db, migrationsDir: "./migrations" } };
}

const quiet = {
  info: () => {},
  debug: () => {},
  warn: () => {},
  error: () => {},
};

for (const dialect of getConfiguredTestDialects()) {
  describe(`a plugin taken out of the config keeps its data (${dialect})`, () => {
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
     * write, has finished; any other exit fails the case, naming its code.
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
    /** The build's install step: every configured plugin, as `plugins install --all` runs it. */
    const installAll = () =>
      command(() => runPluginInstallAll({ cwd: dir }, context()));

    /** `nextly db:sync` of `config`, answering what it said. */
    async function dbSync(
      config: unknown,
      options: Record<string, unknown> = {}
    ): Promise<string> {
      loaded.config = config;
      const said: string[] = [];
      const say = (message: string) => {
        said.push(message);
      };
      const base = context();
      await command(() =>
        runDbSync(
          { cwd: dir, autoSync: true, ...options } as Parameters<
            typeof runDbSync
          >[0],
          {
            ...base,
            logger: { ...base.logger, info: say, warn: say, item: say },
          }
        )
      );
      return said.join("\n");
    }

    /** A start of an app with `plugins`, on a connection of its own, closed after. */
    async function start(
      plugins: readonly unknown[],
      during: () => Promise<void> = async () => {}
    ): Promise<void> {
      const connection = (await createAdapter({
        type: dialect,
        url: process.env.DATABASE_URL,
      } as never)) as unknown as DrizzleAdapter;
      clearServices();
      try {
        await createTestNextly({
          adapter: connection as never,
          collections: [NOTES],
          plugins: plugins as never,
          basePath: dir,
        } as never);
        await during();
      } finally {
        await shutdownServices().catch(() => {});
        clearServices();
        await connection.disconnect().catch(() => {});
      }
    }

    /** Each registry row's owner, by slug. */
    async function owners(): Promise<Record<string, string>> {
      const rows = [
        ...(await new CollectionRegistryService(
          adapter,
          quiet as never
        ).getAllCollections()),
        ...(await new SingleRegistryService(
          adapter,
          quiet as never
        ).getAllSingles()),
        ...(await new FieldGroupRegistryService(
          adapter,
          quiet as never
        ).getAllComponents()),
      ];
      return Object.fromEntries(rows.map(row => [row.slug, row.source ?? ""]));
    }

    /** The plugin's Single's row and a setting of its, written while it is configured. */
    async function writeData(): Promise<void> {
      await adapter.executeQuery(
        `INSERT INTO ${SETTINGS_TABLE} (id, title, slug, brand) VALUES ('dpk-1', 'Settings', '${SETTINGS.slug}', 'Kept')`
      );
      const { nextlyPluginSettings } = pluginSettingsTables(dialect);
      await (
        adapter.getDrizzle() as unknown as {
          insert(table: unknown): {
            values(row: Record<string, unknown>): Promise<unknown>;
          };
        }
      )
        .insert(nextlyPluginSettings)
        .values({
          owner: PLUGIN,
          key: "brand",
          value: '"Kept"',
          isSecret: false,
          updatedAt: new Date(),
        });
    }

    /** Everything the plugin left is there, its rows and its registry rows as its own. */
    async function expectKept(): Promise<void> {
      expect(await adapter.tableExists(EVENTS_TABLE)).toBe(true);
      expect(await adapter.tableExists(SETTINGS_TABLE)).toBe(true);
      const heroTables = await Promise.all(
        HERO_TABLES.map(table => adapter.tableExists(table))
      );
      expect(heroTables).toContain(true);
      expect(
        await adapter.executeQuery(`SELECT brand FROM ${SETTINGS_TABLE}`)
      ).toEqual([{ brand: "Kept" }]);
      expect(
        await adapter.executeQuery(
          `SELECT ${dialect === "mysql" ? "`key`" : '"key"'} AS k FROM nextly_plugin_settings WHERE owner = '${PLUGIN}'`
        )
      ).toEqual([{ k: "brand" }]);
      expect(await owners()).toMatchObject({
        [EVENTS.slug]: PLUGIN_SOURCE,
        [SETTINGS.slug]: PLUGIN_SOURCE,
        [HERO.slug]: PLUGIN_SOURCE,
      });
    }

    /** The plugin's recorded lifecycle state, if any. */
    async function state(): Promise<string | undefined> {
      const db = adapter.getDrizzle();
      const states = await readPluginLifecycle(
        new SchemaEventsRepository(db, dialect),
        await new SchemaOwnersRepository(db, dialect).read()
      );
      return states.get(PLUGIN)?.state;
    }

    /** The boot's gate over this database with the plugin listed, as a production start runs it. */
    const productionBoot = () =>
      assertBootPluginsInstalled({
        plugins: [{ name: PLUGIN }],
        readLifecycleEvents: () =>
          new SchemaEventsRepository(
            adapter.getDrizzle(),
            dialect
          ).listPluginLifecycle(),
        ledgerExists: async () => true,
        readOwners: () =>
          new SchemaOwnersRepository(adapter.getDrizzle(), dialect).read(),
        registryExists: async () => true,
        production: true,
        warn: () => {},
      });

    /** A site that keeps migration files, migrated with the plugin, holding its data. */
    async function migratedWithPlugin(): Promise<void> {
      mkdirSync(join(dir, "migrations"));
      loaded.config = onMigrations(withPlugin());
      await migrateCreate("with_plugin");
      await migrate();
      await writeData();
    }

    /** The migration files' SQL, every dialect's, joined. */
    function migrationSql(): string {
      return readdirSync(join(dir, "migrations"), { recursive: true })
        .map(String)
        .filter(name => name.endsWith(".sql"))
        .map(name => readFileSync(join(dir, "migrations", name), "utf8"))
        .join("\n");
    }

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-departed-plugin-"));
      let url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      close = async () => {};
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_dpk");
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
      try {
        await close().catch(() => {});
        await drop();
      } finally {
        vi.unstubAllEnvs();
        _resetEnvCache();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    // A plugin recorded removed from code keeps its permissions as an installed one does: a later
    // `nextly migrate` that applies a migration of the app's own leaves them unmarked.
    it("a later nextly migrate of an unrelated change leaves the plugin's permissions unmarked", async () => {
      const PERMISSION = "export-dpk-events";
      const withPermission = defineConfig({
        collections: [NOTES, EVENTS],
        singles: [SETTINGS],
        fieldGroups: [HERO],
        plugins: [
          {
            ...THE_PLUGIN,
            contributes: {
              ...THE_PLUGIN.contributes,
              permissions: [{ action: "export", resource: "dpk-events" }],
            },
          },
        ] as never,
      });
      const marked = async (): Promise<boolean | undefined> => {
        const q = dialect === "mysql" ? "`" : '"';
        const rows = await adapter.executeQuery<Record<string, unknown>>(
          `SELECT ${q}orphaned_at${q} AS orphaned FROM ${q}permissions${q} WHERE ${q}slug${q} = '${PERMISSION}'`
        );
        return rows[0] === undefined ? undefined : rows[0].orphaned != null;
      };
      mkdirSync(join(dir, "migrations"));
      loaded.config = onMigrations(withPermission);
      await migrateCreate("with_plugin");
      await migrate();
      expect(await marked()).toBe(false);

      loaded.config = onMigrations(withoutPlugin());
      await migrate();
      expect(await state()).toBe("removed-from-code");
      expect(await marked()).toBe(false);

      // A change of the app's own, written and applied once the plugin is recorded removed.
      loaded.config = onMigrations(
        defineConfig({
          collections: [
            NOTES,
            defineCollection({
              slug: "dpk_later",
              fields: [text({ name: "title" })],
            }),
          ],
        })
      );
      await migrateCreate("later");
      await migrate();

      expect(await marked()).toBe(false);
    }, 300_000);

    it("an edit by hand, then nextly migrate: kept, and recorded removed from code", async () => {
      await migratedWithPlugin();

      loaded.config = onMigrations(withoutPlugin());
      await migrate();

      await expectKept();
      expect(await state()).toBe("removed-from-code");
    }, 300_000);

    it("migrate:create writes no drop of them, with the data-loss consent given, and nextly migrate keeps them", async () => {
      await migratedWithPlugin();
      const before = migrationSql();

      loaded.config = onMigrations(withoutPlugin());
      await migrateCreate("without_plugin", { acceptDataLoss: true });
      const written = migrationSql().slice(before.length);
      for (const table of [EVENTS_TABLE, SETTINGS_TABLE, ...HERO_TABLES]) {
        expect(written).not.toContain(table);
      }
      await migrate();

      await expectKept();
    }, 300_000);

    it("migrate:check, which reads no database, finds nothing unwritten once they are recorded as the plugin's", async () => {
      await migratedWithPlugin();

      loaded.config = onMigrations(withoutPlugin());
      // Exits 0, or not at all, where the configuration and its migrations agree.
      await command(() =>
        runMigrateCheck({ cwd: dir, dialect } as never, context())
      );
    }, 300_000);

    // A history written before snapshots recorded each entity's plugin: the database's registry
    // rows are what name the plugin, for migrate:check as for migrate:create.
    /** Every snapshot as one written before snapshots recorded each entity's plugin. */
    function asOlderHistory(): void {
      const meta = join(dir, "migrations", "meta");
      for (const name of readdirSync(meta).filter(f =>
        f.endsWith(".snapshot.json")
      )) {
        const file = JSON.parse(readFileSync(join(meta, name), "utf8")) as {
          entities?: Record<string, Record<string, { plugin?: unknown }>>;
        };
        for (const kind of Object.values(file.entities ?? {})) {
          for (const entry of Object.values(kind)) delete entry.plugin;
        }
        writeFileSync(join(meta, name), JSON.stringify(file, null, 2));
      }
      expect(
        readFileSync(join(meta, readdirSync(meta)[0] ?? ""), "utf8")
      ).not.toContain(`"plugin"`);
    }

    it("on a history whose snapshots predate the plugin record: migrate:check finds nothing unwritten, and migrate:create nothing to write", async () => {
      await migratedWithPlugin();
      asOlderHistory();
      const before = migrationSql();

      loaded.config = onMigrations(withoutPlugin());
      // Exits 0, or not at all, where the configuration and its migrations agree.
      await command(() =>
        runMigrateCheck({ cwd: dir, dialect } as never, context())
      );
      await migrateCreate("without_plugin");

      expect(migrationSql()).toBe(before);
    }, 300_000);

    // A Schema Builder relationship to the plugin's collection, on such a history: the collection
    // stays, so migrate:check judges the relationship as migrate:create does.
    it("on a history whose snapshots predate the plugin record: migrate:check accepts a Builder relationship to the plugin's collection", async () => {
      writeFileSync(
        join(dir, "ui-schema.json"),
        JSON.stringify({
          collections: [
            {
              slug: "dpk_posts",
              fields: [
                {
                  name: "event",
                  type: "relationship",
                  relationTo: EVENTS.slug,
                },
              ],
            },
          ],
          singles: [],
          components: [],
        })
      );
      await migratedWithPlugin();
      asOlderHistory();

      loaded.config = onMigrations(withoutPlugin());
      // Exits 0, or not at all, where the configuration and its migrations agree.
      await command(() =>
        runMigrateCheck({ cwd: dir, dialect } as never, context())
      );
    }, 300_000);

    it("a deploy, the build's nextly migrate then plugins install --all: kept, and recorded removed from code", async () => {
      await migratedWithPlugin();
      await installAll();
      expect(await state()).toBe("installed");

      loaded.config = onMigrations(withoutPlugin());
      await migrate();
      await installAll();

      await expectKept();
      expect(await state()).toBe("removed-from-code");
    }, 300_000);

    it("added back: refused until the build's install reinstates it, then its data is there and a start uses it", async () => {
      await migratedWithPlugin();
      await installAll();
      loaded.config = onMigrations(withoutPlugin());
      await migrate();
      expect(await state()).toBe("removed-from-code");

      // Put back, as an edit and a deploy put it back.
      loaded.config = onMigrations(withPlugin());
      await expect(productionBoot()).rejects.toMatchObject({
        code: "PLUGIN_SCHEMA_UNINSTALLED",
      });
      await migrate();
      await installAll();

      expect(await state()).toBe("installed");
      await expect(productionBoot()).resolves.toBeUndefined();
      await expectKept();
      // A start with the plugin back finds its tables and rows, and makes none again.
      await start([asWritten()], async () => {
        expect(
          await adapter.executeQuery(`SELECT brand FROM ${SETTINGS_TABLE}`)
        ).toEqual([{ brand: "Kept" }]);
      });
    }, 300_000);

    // A column a plugin added to a core table is no core column Nextly retired: once the owner
    // rows record it as the plugin's, the core upgrade `nextly migrate` runs keeps it with its
    // values, the data-loss consent given or not. Read as retired, the consent dropped it.
    it("nextly migrate's core upgrade keeps a column the plugin added to a core table, with the consent given", async () => {
      mkdirSync(join(dir, "migrations"));
      loaded.config = onMigrations(withoutPlugin());
      await migrateCreate("app");
      await migrate();
      await adapter.executeQuery(
        `ALTER TABLE users ADD COLUMN dpk_note VARCHAR(255)`
      );
      const at = dialect === "sqlite" ? "1767225600" : "'2026-01-01 00:00:00'";
      const no = dialect === "postgresql" ? "false" : "0";
      await adapter.executeQuery(
        `INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at, dpk_note) ` +
          `VALUES ('dpk-user', 'dpk@example.com', ${no}, 0, ${at}, ${at}, 'Kept')`
      );
      await new SchemaOwnersRepository(adapter.getDrizzle(), dialect).upsert([
        {
          tableName: "users",
          elementKind: "column",
          elementName: "dpk_note",
          ownerKind: "plugin",
          ownerId: PLUGIN,
          migratedBy: "app",
          ownerVersion: null,
          schemaVersion: null,
          state: "active",
        },
      ]);

      await command(() =>
        runMigrate(
          { cwd: dir, throwOnFailure: true, acceptDataLoss: true } as never,
          context()
        )
      );

      expect(
        await adapter.executeQuery(
          `SELECT dpk_note FROM users WHERE id = 'dpk-user'`
        )
      ).toEqual([{ dpk_note: "Kept" }]);
    }, 300_000);

    // The same for an index the plugin put on its column. A core index missing from the table
    // makes the upgrade change it, so the push reaches the table: an index the push's target
    // leaves out is dropped with it, and on SQLite a rebuild copies only what the target holds.
    it("nextly migrate's core upgrade keeps an index the plugin added to a core table, while it changes that table", async () => {
      mkdirSync(join(dir, "migrations"));
      loaded.config = onMigrations(withoutPlugin());
      await migrateCreate("app");
      await migrate();
      await adapter.executeQuery(
        `ALTER TABLE users ADD COLUMN dpk_note VARCHAR(255)`
      );
      await adapter.executeQuery(
        `CREATE INDEX dpk_note_idx ON users (dpk_note)`
      );
      await adapter.executeQuery(
        dialect === "mysql"
          ? `DROP INDEX users_created_at_idx ON users`
          : `DROP INDEX users_created_at_idx`
      );
      const owned = (elementKind: "column" | "index", elementName: string) => ({
        tableName: "users",
        elementKind,
        elementName,
        ownerKind: "plugin" as const,
        ownerId: PLUGIN,
        migratedBy: "app" as const,
        ownerVersion: null,
        schemaVersion: null,
        state: "active" as const,
      });
      await new SchemaOwnersRepository(adapter.getDrizzle(), dialect).upsert([
        owned("column", "dpk_note"),
        owned("index", "dpk_note_idx"),
      ]);

      await command(() =>
        runMigrate(
          { cwd: dir, throwOnFailure: true, acceptDataLoss: true } as never,
          context()
        )
      );

      const [users] = (
        await introspectLiveSnapshot(adapter.getDrizzle(), dialect, ["users"])
      ).tables;
      const indexes = (users?.indexes ?? []).map(index => index.name);
      expect(indexes).toContain("users_created_at_idx");
      expect(indexes).toContain("dpk_note_idx");
      expect(users?.columns.map(column => column.name)).toContain("dpk_note");
    }, 300_000);

    // A partial unique index keeps its predicate through the same upgrade: built over every row,
    // it would refuse the two rows that share the excluded value. MySQL has no partial indexes.
    it.runIf(dialect !== "mysql")(
      "nextly migrate's core upgrade keeps a partial unique index the plugin added to a core table as partial",
      async () => {
        mkdirSync(join(dir, "migrations"));
        loaded.config = onMigrations(withoutPlugin());
        await migrateCreate("app");
        await migrate();
        await adapter.executeQuery(
          `ALTER TABLE users ADD COLUMN dpk_note VARCHAR(255)`
        );
        const at =
          dialect === "sqlite" ? "1767225600" : "'2026-01-01 00:00:00'";
        const no = dialect === "postgresql" ? "false" : "0";
        for (const id of ["dpk-a", "dpk-b"]) {
          await adapter.executeQuery(
            `INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at, dpk_note) ` +
              `VALUES ('${id}', '${id}@example.com', ${no}, 0, ${at}, ${at}, 'shared')`
          );
        }
        await adapter.executeQuery(
          `CREATE UNIQUE INDEX dpk_note_uniq ON users (dpk_note) WHERE dpk_note <> 'shared'`
        );
        await adapter.executeQuery(`DROP INDEX users_created_at_idx`);
        const owned = (
          elementKind: "column" | "index",
          elementName: string
        ) => ({
          tableName: "users",
          elementKind,
          elementName,
          ownerKind: "plugin" as const,
          ownerId: PLUGIN,
          migratedBy: "app" as const,
          ownerVersion: null,
          schemaVersion: null,
          state: "active" as const,
        });
        await new SchemaOwnersRepository(adapter.getDrizzle(), dialect).upsert([
          owned("column", "dpk_note"),
          owned("index", "dpk_note_uniq"),
        ]);

        await command(() =>
          runMigrate(
            { cwd: dir, throwOnFailure: true, acceptDataLoss: true } as never,
            context()
          )
        );

        const [users] = (
          await introspectLiveSnapshot(adapter.getDrizzle(), dialect, ["users"])
        ).tables;
        const indexes = new Map(
          (users?.indexes ?? []).map(index => [index.name, index])
        );
        expect(indexes.has("users_created_at_idx")).toBe(true);
        const kept = indexes.get("dpk_note_uniq");
        expect(kept?.unique).toBe(true);
        expect(kept?.where).toBeDefined();
        expect(
          await adapter.executeQuery(
            `SELECT id FROM users WHERE dpk_note = 'shared' ORDER BY id`
          )
        ).toEqual([{ id: "dpk-a" }, { id: "dpk-b" }]);
      },
      300_000
    );

    it("a development start's push, the plugin gone: kept, and no state recorded", async () => {
      await start([asWritten()]);
      await writeData();

      await start([]);

      await expectKept();
      expect(await state()).toBeUndefined();
    }, 300_000);

    it("db:sync with --remove-orphaned and consent: kept, naming the commands that would remove its data", async () => {
      await dbSync(withPlugin());
      await writeData();

      const said = await dbSync(withoutPlugin(), {
        removeOrphaned: true,
        acceptDataLoss: true,
      });

      await expectKept();
      expect(said).toContain("add the plugin back to your config");
      expect(said).toContain(`nextly plugins uninstall ${PLUGIN}`);
      expect(said).not.toContain("plugins remove");
      expect(said).not.toContain("migrate:create");
    }, 300_000);

    /** `nextly prune --accept-data-loss` of `config`, answering what it said. */
    async function prune(config: unknown): Promise<string> {
      loaded.config = config;
      const said: string[] = [];
      const say = (message: string) => {
        said.push(message);
      };
      const base = context();
      await command(() =>
        runPruneCommand({ cwd: dir, acceptDataLoss: true } as never, {
          ...base,
          logger: { ...base.logger, info: say, warn: say, item: say },
        })
      );
      return said.join("\n");
    }

    // `nextly prune` takes what the app removed from its code, never what a plugin taken out of
    // the config left: it names the plugin's collection, kept, and the way to remove its data.
    it("nextly prune with consent, once nextly migrate recorded the plugin removed from code: kept, naming its uninstall", async () => {
      await migratedWithPlugin();
      loaded.config = onMigrations(withoutPlugin());
      await migrate();
      expect(await state()).toBe("removed-from-code");

      const said = await prune(onMigrations(withoutPlugin()));

      await expectKept();
      expect(said).toContain(`${EVENTS.slug} (${PLUGIN})`);
      expect(said).toContain("add the plugin back to your config");
      expect(said).toContain(`nextly plugins uninstall ${PLUGIN}`);
    }, 300_000);

    /** The app's own collection, which a case takes out of the config beside the plugin. */
    const DRAFTS = defineCollection({
      slug: "dpk_drafts",
      fields: [text({ name: "title" })],
    });
    const DRAFTS_TABLE = "dc_dpk_drafts";

    /**
     * A site that keeps migration files, with the plugin taken out, migrated, added back and
     * reinstated, then fully uninstalled, then taken out of the config again: its collections stay
     * in the migration history, which every later migration carries.
     */
    async function uninstalledAndTakenOut(
      also: readonly ReturnType<typeof defineCollection>[] = []
    ): Promise<void> {
      mkdirSync(join(dir, "migrations"));
      const plus = (config: ReturnType<typeof defineConfig>) => ({
        ...config,
        collections: [...(config.collections ?? []), ...also],
      });
      loaded.config = onMigrations(plus(withPlugin()));
      await migrateCreate("with_plugin");
      await migrate();
      await writeData();
      await installAll();
      loaded.config = onMigrations(plus(withoutPlugin()));
      await migrate();
      expect(await state()).toBe("removed-from-code");

      loaded.config = onMigrations(plus(withPlugin()));
      await migrate();
      await installAll();
      expect(await state()).toBe("installed");
      await command(() =>
        runPluginUninstall(
          PLUGIN,
          {
            cwd: dir,
            keepData: false,
            yes: false,
            consent: resolveDataLossConsent({ flag: true, env: {} }),
          },
          context()
        )
      );
      expect(await state()).toBe("uninstalled");
    }

    // An uninstalled plugin's collections stay in the migration history, which `migrate:create`
    // carries whatever the plugin's lifecycle state: `nextly prune` keeps their tables, so this
    // database still matches its history.
    it("nextly prune with consent, once the plugin was added back, uninstalled and taken out: its collections the history carries are kept", async () => {
      await uninstalledAndTakenOut();
      expect(await adapter.tableExists(EVENTS_TABLE)).toBe(true);

      const said = await prune(onMigrations(withoutPlugin()));

      expect(await adapter.tableExists(EVENTS_TABLE)).toBe(true);
      // Named with its plugin as staying until the plugin's data is dropped: the uninstall the
      // way for a departed plugin names has already run, so it is not offered again.
      expect(said).toContain(`${EVENTS.slug} (${PLUGIN})`);
      expect(said).toContain("already uninstalled");
      expect(said).toContain("`nextly plugins remove --data`");
      expect(said).not.toContain("add the plugin back to your config");
      expect(said).not.toContain(`nextly plugins uninstall ${PLUGIN}`);
      // Exits 0, or not at all, where the configuration and its migrations agree.
      await command(() =>
        runMigrateCheck({ cwd: dir, dialect } as never, context())
      );
    }, 300_000);

    // The control: a collection the app took out of its own code, which no plugin is recorded for,
    // is pruned beside the plugin's kept one.
    it("nextly prune with consent, on the same history: the app's own collection taken out is dropped", async () => {
      await uninstalledAndTakenOut([DRAFTS]);
      expect(await adapter.tableExists(DRAFTS_TABLE)).toBe(true);

      await prune(onMigrations(withoutPlugin()));

      expect(await adapter.tableExists(DRAFTS_TABLE)).toBe(false);
      expect(await adapter.tableExists(EVENTS_TABLE)).toBe(true);
    }, 300_000);

    it("nextly prune with consent, on a site with no migration files: kept, naming its uninstall", async () => {
      await dbSync(withPlugin());
      await writeData();

      const said = await prune(withoutPlugin());

      await expectKept();
      expect(said).toContain(`${EVENTS.slug} (${PLUGIN})`);
      expect(said).toContain(`nextly plugins uninstall ${PLUGIN}`);
    }, 300_000);

    it("a configuration reload: kept", async () => {
      await start([asWritten()]);
      await writeData();

      await start([], async () => {
        vi.stubEnv("NODE_ENV", "development");
        loaded.config = withoutPlugin();
        await reloadNextlyConfig({
          resolver: name =>
            name === "logger"
              ? { ...consoleLogger, ...quiet }
              : getService(name as never),
        });
      });

      await expectKept();
    }, 300_000);
  });
}
