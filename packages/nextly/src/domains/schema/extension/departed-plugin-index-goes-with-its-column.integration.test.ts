/**
 * An index a plugin added to a collection's table goes with the field the app removes, once the
 * plugin is no longer in the configuration, where it stands on that field's column alone: it holds
 * no data of its own, and its owner is not there to remove it first. The change applies and the
 * index goes with the column. An index of the plugin's that also stands on a field the app keeps
 * is still refused, and so is a key on the plugin's own table that points at the removed column
 * (with the unique index the key needs): the key is on a table the app's change does not touch. A
 * refusal changes nothing, before any statement, on every dialect. A push the person answers with a
 * rename keeps the index on the renamed column, except where it cannot be carried as it stands: a
 * partial index whose condition names the column, and a rename that also changes the column's type
 * (into JSON), which are refused before the first statement.
 *
 * Each road as it runs: a development push, and `nextly migrate:create` then `nextly migrate`, the
 * file of the last case written where no database was read, so `nextly migrate` is the one that
 * judges it. The plugin's index is made by its schema hook, by the push or by the app's migration;
 * the key, on a table of the plugin's own, is made by its DDL and recorded as the plugin's.
 *
 * The push, the commands and the restarts are the real ones, on one database: SQLite's file, or a
 * scratch database of the server's. Only the configuration the commands read is the test's.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { runMigrate } from "../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../cli/program";
import type { mergeSetupResultIntoConfig as MergeSetupResultIntoConfig } from "../../../cli/utils/config-loader";
import { createLogger } from "../../../cli/utils/logger";
import {
  defineCollection,
  defineConfig,
  json,
  number,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { clearServices } from "../../../di/register";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { setNonInteractive } from "../migrate/can-prompt";
import { SchemaOwnersRepository } from "../ownership/schema-owners-repository";
import { RealClassifier } from "../pipeline/classifier/classifier";
import { currentMysqlDatabaseName } from "../pipeline/database-url";
import { introspectLiveSnapshot } from "../pipeline/diff/introspect-live";
import { applyDesiredSchema } from "../pipeline/index";
import { RealPreCleanupExecutor } from "../pipeline/pre-cleanup/executor";
import { PushSchemaPipeline } from "../pipeline/pushschema-pipeline";
import {
  noopMigrationJournal,
  noopNotifier,
  noopPreRenameExecutor,
} from "../pipeline/pushschema-pipeline-stubs";
import { RegexRenameDetector } from "../pipeline/rename-detector";
import { DrizzleStatementExecutor } from "../services/drizzle-statement-executor";

/**
 * What the commands read: the configuration and the folder they run in. They open the database by
 * DATABASE_URL, as the CLI does (`databaseFor`).
 */
const run = vi.hoisted(() => ({
  config: undefined as unknown,
  dir: "",
}));

type LoadedConfig = Parameters<typeof MergeSetupResultIntoConfig>[0];

vi.mock("../../../cli/utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../../cli/utils/config-loader")>();
  return {
    ...original,
    loadConfig: async () => {
      const config = run.config as LoadedConfig;
      return {
        config: original.mergeSetupResultIntoConfig(
          config,
          config,
          config.plugins ?? []
        ),
        appConfig: config,
        pluginConsent: undefined,
        projectRoot: run.dir,
        dependencies: [],
      };
    },
  };
});

const SLUG = "dpg_posts";
const TABLE = `dc_${SLUG}`;
const PLUGIN = "@test/dpg-indexer";
/** On `code` alone. */
const INDEX = "idx_dpg_code";
/** On `code` and `rank`. */
const COMPOSITE = "idx_dpg_code_rank";
/** Unique, on `code` alone: the index the plugin's key needs. */
const UNIQUE = "idx_dpg_code_unique";
/** The plugin's own table, and its key into `code`. */
const LINKS = "dpg_links";
const KEY = "fk_dpg_links_code";

/** The plugin, with the given index on the collection's table. */
const withIndex = (index: {
  name: string;
  columns: string[];
  unique?: boolean;
}) =>
  definePlugin({
    name: PLUGIN,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      schema: {
        extend: [
          ({ schema }) => {
            schema.extendTable(TABLE, { indexes: [index] });
          },
        ],
      },
    },
  });
const single = withIndex({ name: INDEX, columns: ["code"] });
/**
 * On `code` alone, under a name of the plugin's own, as its DDL makes one (its schema may declare
 * only names of Nextly's form): a name the schema diff never drops itself.
 */
const LOOKUP = "dpg_code_lookup";
const composite = withIndex({ name: COMPOSITE, columns: ["code", "rank"] });
const keyed = withIndex({ name: UNIQUE, columns: ["code"], unique: true });

const fields = (withCode: boolean, withExtra = false) => [
  text({ name: "title" }),
  ...(withCode ? [number({ name: "code" })] : []),
  number({ name: "rank" }),
  ...(withExtra ? [number({ name: "extra" })] : []),
];
const posts = () => defineCollection({ slug: SLUG, fields: fields(true) });

let dir: string;
let handle: TestNextly | undefined;
let drop: (() => Promise<void>) | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-dpg-"));
  mkdirSync(join(dir, "migrations"));
  run.dir = dir;
});

afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
  await drop?.();
  drop = undefined;
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** The database every boot of a case reaches: a SQLite file, or a scratch database. */
async function databaseFor(dialect: TestDialect): Promise<string> {
  let url = `file:${join(dir, "app.db")}`;
  if (dialect !== "sqlite") {
    const scratch = await createScratchDatabase(dialect, "dpg");
    drop = scratch.drop;
    url = scratch.url;
  }
  vi.stubEnv("DB_DIALECT", dialect);
  use(url);
  return url;
}

/** Point the commands, and every later boot, at `url`. */
function use(url: string): void {
  vi.stubEnv("DATABASE_URL", url);
  _resetEnvCache();
}

describeEachDialect(
  "a removed plugin's index on a field the app removes",
  dialect => {
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** Run `work` on a connection of its own to `url`. */
    async function on<T>(
      url: string,
      work: (adapter: TestNextly["adapter"]) => Promise<T>
    ): Promise<T> {
      const adapter = (await createAdapter({
        type: dialect,
        url,
      } as Parameters<typeof createAdapter>[0])) as TestNextly["adapter"];
      try {
        return await work(adapter);
      } finally {
        await adapter.disconnect();
      }
    }

    /** The collection's table and the plugin's: their columns, indexes and keys, by name. */
    async function shapeOf(url: string) {
      return on(url, async adapter => {
        const snapshot = await introspectLiveSnapshot(
          adapter.getDrizzle(),
          dialect,
          [TABLE, LINKS]
        );
        const of = (name: string) =>
          snapshot.tables.find(each => each.name === name);
        return {
          columns: (of(TABLE)?.columns ?? []).map(c => c.name).sort(),
          indexes: (of(TABLE)?.indexes ?? []).map(i => i.name).sort(),
          keys: (of(LINKS)?.foreignKeys ?? []).map(k => k.columns.join()),
        };
      });
    }

    /**
     * The plugin's own table, with a key into `code`, made by its DDL and recorded as the plugin's,
     * as its own module would make and record it.
     */
    async function buildKey(url: string): Promise<void> {
      await on(url, async adapter => {
        const int = dialect === "mysql" ? "INT" : "INTEGER";
        await adapter.executeQuery(
          `CREATE TABLE ${q(LINKS)} (${q("id")} ${int} PRIMARY KEY, ${q("post_code")} ${int}, CONSTRAINT ${q(KEY)} FOREIGN KEY (${q("post_code")}) REFERENCES ${q(TABLE)} (${q("code")}))`
        );
        const row = {
          ownerKind: "plugin" as const,
          ownerId: PLUGIN,
          migratedBy: `plugin:${PLUGIN}`,
          ownerVersion: "1.0.0",
          schemaVersion: 1,
          state: "active" as const,
        };
        await new SchemaOwnersRepository(adapter.getDrizzle(), dialect).upsert([
          { ...row, tableName: LINKS, elementKind: "table", elementName: "" },
          { ...row, tableName: LINKS, elementKind: "fk", elementName: KEY },
        ]);
      });
    }

    // -----------------------------------------------------------------------
    // The development push
    // -----------------------------------------------------------------------

    /** A start on `url` with `plugins` configured; the earlier start's services go. */
    async function boot(url: string, plugins: unknown[]) {
      // The earlier start's teardown closes its connection before its services are cleared.
      await handle?.destroy();
      handle = undefined;
      clearServices();
      handle = await createTestNextly({
        adapter: (await createAdapter({
          type: dialect,
          url,
        } as Parameters<typeof createAdapter>[0])) as never,
        plugins: plugins as never,
        collections: [posts()],
      });
    }

    /** The push of the collection with `code` or without it. */
    const push = (withCode: boolean) =>
      applyDesiredSchema(
        {
          collections: {
            [SLUG]: { slug: SLUG, tableName: TABLE, fields: fields(withCode) },
          },
          singles: {},
          components: {},
        },
        "code",
        { promptChannel: "terminal" }
      );

    /**
     * The plugin's index on `code`: made by its schema hook under a name of the form Nextly gives
     * its own, or by its DDL under a name of its own, and recorded as the plugin's either way.
     */
    const NAMINGS = [
      {
        naming: "a name of Nextly's form",
        index: INDEX,
        build: (url: string) => boot(url, [single]),
      },
      {
        naming: "a name of the plugin's own",
        index: LOOKUP,
        build: async (url: string) => {
          await boot(url, []);
          await buildPluginIndex(url, LOOKUP, `(${q("code")})`);
        },
      },
    ];

    it.each(NAMINGS)(
      "a push takes the index with the field it alone stands on, under $naming",
      async ({ build, index }) => {
        const url = await databaseFor(dialect);
        vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.code`);
        await build(url);
        // The control: the push made the index, recorded as the plugin's.
        expect((await shapeOf(url)).indexes).toContain(index);

        await boot(url, []);
        const pushed = await push(false);

        expect(pushed.success, JSON.stringify(pushed)).toBe(true);
        const after = await shapeOf(url);
        expect(after.columns).not.toContain("code");
        expect(after.columns).toContain("rank");
        expect(after.indexes).not.toContain(index);
      },
      120_000
    );

    it.each(NAMINGS)(
      "a push names the index beside the field's column in its data-loss question, before any consent, under $naming",
      async ({ build, index }) => {
        const url = await databaseFor(dialect);
        await build(url);
        const before = await shapeOf(url);
        expect(before.indexes).toContain(index);

        // No consent given, and no one to ask: the question is refused with what it asked about.
        await boot(url, []);
        const pushed = await push(false);

        expect(pushed.success).toBe(false);
        const said = pushed.success ? "" : pushed.error.message;
        expect(said).toContain(
          `also removes the index "${index}" that the plugin "${PLUGIN}" added to ${TABLE}, whose plugin is no longer in the configuration`
        );
        expect(await shapeOf(url)).toEqual(before);
      },
      120_000
    );

    /** The collection with `code` renamed to `renamed`, a rename the push asks about. */
    const renamedSchema = {
      collections: {
        [SLUG]: {
          slug: SLUG,
          tableName: TABLE,
          fields: [
            text({ name: "title" }),
            number({ name: "renamed" }),
            number({ name: "rank" }),
          ],
        },
      },
      singles: {},
      components: {},
    };

    /**
     * The push of `schema` on the current start, the person answering each rename it asks about
     * with "rename".
     */
    async function pushAnsweringRename(schema: unknown) {
      const adapter = handle?.adapter as unknown as DrizzleAdapter;
      clearCachedSnapshot();
      clearLiveSnapshots();
      const pipeline = new PushSchemaPipeline({
        executor: new DrizzleStatementExecutor(dialect, adapter.getDrizzle()),
        renameDetector: new RegexRenameDetector(),
        classifier: new RealClassifier(),
        promptDispatcher: {
          dispatch: ({ candidates }) =>
            Promise.resolve({
              confirmedRenames: candidates,
              resolutions: [],
              proceed: true,
            }),
        },
        preRenameExecutor: noopPreRenameExecutor,
        preCleanupExecutor: new RealPreCleanupExecutor(),
        migrationJournal: noopMigrationJournal,
        notifier: noopNotifier,
        adapter,
      });
      return pipeline.apply({
        desired: schema as never,
        db: adapter.getDrizzle(),
        dialect,
        source: "code",
        promptChannel: "terminal",
        ...(dialect === "mysql"
          ? {
              databaseName: await currentMysqlDatabaseName(
                adapter.getDrizzle()
              ),
            }
          : {}),
      });
    }

    /** An index of the plugin's on the collection's table, made as its DDL makes one, and recorded. */
    async function buildPluginIndex(
      url: string,
      name: string,
      definition: string
    ): Promise<void> {
      await on(url, async adapter => {
        await adapter.executeQuery(
          `CREATE INDEX ${q(name)} ON ${q(TABLE)} ${definition}`
        );
        await new SchemaOwnersRepository(adapter.getDrizzle(), dialect).upsert([
          {
            ownerKind: "plugin",
            ownerId: PLUGIN,
            migratedBy: `plugin:${PLUGIN}`,
            ownerVersion: "1.0.0",
            schemaVersion: 1,
            state: "active",
            tableName: TABLE,
            elementKind: "index",
            elementName: name,
          },
        ]);
      });
    }

    it("a push that renames the field keeps the index on it, where the answer is a rename", async () => {
      const url = await databaseFor(dialect);
      await boot(url, [single]);
      expect((await shapeOf(url)).indexes).toContain(INDEX);
      await boot(url, []);

      const pushed = await pushAnsweringRename(renamedSchema);

      expect(pushed.success, JSON.stringify(pushed)).toBe(true);
      const after = await shapeOf(url);
      expect(after.columns).toContain("renamed");
      expect(after.columns).not.toContain("code");
      // The column kept its values under its new name, and the plugin's index stays on it.
      expect(after.indexes).toContain(INDEX);
    }, 120_000);

    it("a push refuses renaming the field a partial index of the plugin's names in its condition, keeping the index and the column", async () => {
      // MySQL has no partial indexes.
      if (dialect === "mysql") return;
      const url = await databaseFor(dialect);
      await boot(url, [single]);
      await boot(url, []);
      // Made once the plugin is gone, as its own DDL made it while it was there.
      const partial = "idx_dpg_code_set";
      await buildPluginIndex(
        url,
        partial,
        `(${q("code")}) WHERE ${q("code")} IS NOT NULL`
      );
      const before = await shapeOf(url);
      expect(before.indexes).toContain(partial);

      const pushed = await pushAnsweringRename(renamedSchema);

      expect(pushed.success).toBe(false);
      const said = pushed.error?.message ?? "";
      expect(said).toContain(partial);
      expect(said).toContain(PLUGIN);
      expect(said).toContain("its condition names");
      // Refused before anything ran: the column keeps its name, and the index its condition.
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("a push refuses renaming a column the plugin's index stands on into a JSON field, before the first statement, where the rename changes its type", async () => {
      const url = await databaseFor(dialect);
      await boot(url, [single]);
      await boot(url, []);
      // A column an earlier release named with a leading underscore and stored as text, the one
      // pair a rename may turn into JSON; the plugin indexed it.
      const legacy = "_payload";
      const textType = dialect === "mysql" ? "VARCHAR(255)" : "TEXT";
      await on(url, adapter =>
        adapter.executeQuery(
          `ALTER TABLE ${q(TABLE)} ADD COLUMN ${q(legacy)} ${textType}`
        )
      );
      const onLegacy = "idx_dpg_payload";
      await buildPluginIndex(url, onLegacy, `(${q(legacy)})`);
      const before = await shapeOf(url);
      expect(before.columns).toContain(legacy);
      expect(before.indexes).toContain(onLegacy);

      const pushed = await pushAnsweringRename({
        collections: {
          [SLUG]: {
            slug: SLUG,
            tableName: TABLE,
            fields: [...fields(true), json({ name: "payload" })],
          },
        },
        singles: {},
        components: {},
      });

      if (dialect === "sqlite") {
        // SQLite stores JSON as text: the rename changes no type, and the index follows it.
        expect(pushed.success, JSON.stringify(pushed)).toBe(true);
        const after = await shapeOf(url);
        expect(after.columns).toContain("payload");
        expect(after.indexes).toContain(onLegacy);
        return;
      }
      expect(pushed.success).toBe(false);
      const said = pushed.error?.message ?? "";
      expect(said).toContain(onLegacy);
      expect(said).toContain(`by changing the type of the column "${legacy}"`);
      // Nothing ran: MySQL commits a rename as it runs, so a refusal after it would leave it.
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("a push names the index where it asks whether the field was renamed, as dropping it takes the index", async () => {
      const url = await databaseFor(dialect);
      await boot(url, [single]);
      const before = await shapeOf(url);
      expect(before.indexes).toContain(INDEX);

      // No one to ask: the push says what it would have asked, the rename among it.
      await boot(url, []);
      const pushed = await applyDesiredSchema(renamedSchema as never, "code", {
        promptChannel: "terminal",
      });

      expect(pushed.success).toBe(false);
      const said = pushed.success ? "" : pushed.error.message;
      expect(said).toContain("code -> renamed");
      expect(said).toContain(
        `also removes the index "${INDEX}" that the plugin "${PLUGIN}" added to ${TABLE}`
      );
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("a push refuses removing the field where the index also stands on a field it keeps, changing nothing", async () => {
      const url = await databaseFor(dialect);
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.code`);
      await boot(url, [composite]);
      const before = await shapeOf(url);
      expect(before.indexes).toContain(COMPOSITE);

      await boot(url, []);
      const pushed = await push(false);

      expect(pushed.success).toBe(false);
      const said = pushed.success ? "" : pushed.error.message;
      for (const part of [
        COMPOSITE,
        PLUGIN,
        "no longer in the configuration",
      ]) {
        expect(said).toContain(part);
      }
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("a push refuses removing the field a key on the plugin's own table points at, with the index the key needs, changing nothing", async () => {
      const url = await databaseFor(dialect);
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.code`);
      await boot(url, [keyed]);
      await buildKey(url);
      const before = await shapeOf(url);
      // The controls: the unique index and the key into `code` are there.
      expect(before.indexes).toContain(UNIQUE);
      expect(before.keys).toEqual(["post_code"]);

      await boot(url, []);
      const pushed = await push(false);

      expect(pushed.success).toBe(false);
      const said = pushed.success ? "" : pushed.error.message;
      expect(said).toContain(KEY);
      expect(said).toContain(
        `The key is on the plugin "${PLUGIN}"'s own table, which is no longer in the configuration, so it cannot go with the app's change.`
      );
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    // -----------------------------------------------------------------------
    // nextly migrate:create and nextly migrate
    // -----------------------------------------------------------------------

    /** The app's configuration, with `plugin` or none, with `code` or not, and `extra` or not. */
    const configured = (
      plugin: unknown,
      withCode: boolean,
      withExtra = false
    ) =>
      defineConfig({
        ...(plugin === undefined ? {} : { plugins: [plugin as never] }),
        collections: [
          defineCollection({
            slug: SLUG,
            fields: fields(withCode, withExtra),
          }),
        ],
        db: { migrationsDir: "./migrations" },
      });

    /** A command run as the CLI runs it: its exit code, where it ended with one, and what it said. */
    async function command(
      config: unknown,
      work: (c: CommandContext) => Promise<void>
    ) {
      run.config = config;
      const said: string[] = [];
      const base = createLogger({ quiet: true });
      const capture = (message: string) => {
        said.push(message);
      };
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      const stderr = vi
        .spyOn(console, "error")
        .mockImplementation((...parts: unknown[]) => {
          said.push(parts.map(String).join(" "));
        });
      setNonInteractive(true);
      try {
        await work({
          logger: {
            ...base,
            info: capture,
            warn: capture,
            success: capture,
            error: capture,
          },
          options: {},
          cwd: dir,
        } as unknown as CommandContext);
        return { code: undefined as number | undefined, said: said.join("\n") };
      } catch (error) {
        const match = /^exit (\d+)$/.exec((error as Error).message);
        if (match) return { code: Number(match[1]), said: said.join("\n") };
        throw error;
      } finally {
        setNonInteractive(false);
        exit.mockRestore();
        stderr.mockRestore();
      }
    }
    const migrateCreate = (name: string, config: unknown) =>
      command(config, c =>
        runMigrateCreate(name, { cwd: dir, acceptDataLoss: true }, c)
      );
    const migrate = (config: unknown) =>
      command(config, c => runMigrate({ cwd: dir, acceptDataLoss: true }, c));
    const files = () =>
      readdirSync(join(dir, "migrations")).filter(name =>
        name.endsWith(".sql")
      );
    function wentThrough(ran: { code: number | undefined; said: string }) {
      expect(ran.code, ran.said).toBe(undefined);
    }

    /** A database the app's migrations set up with `plugin` configured. */
    async function migratedWith(plugin: unknown): Promise<string> {
      const url = await databaseFor(dialect);
      wentThrough(await migrateCreate("add_posts", configured(plugin, true)));
      wentThrough(await migrate(configured(plugin, true)));
      return url;
    }

    it.each([
      { kind: "index", plugin: single, index: INDEX },
      { kind: "unique index", plugin: keyed, index: UNIQUE },
    ])(
      "migrate:create and nextly migrate take a removed plugin's $kind with the field it alone stands on, naming it in the consent",
      async ({ plugin, index }) => {
        const url = await migratedWith(plugin);
        // The control: the app's migration made the index, recorded as the plugin's.
        expect((await shapeOf(url)).indexes).toContain(index);
        const named = `also removes the index "${index}" that the plugin "${PLUGIN}" added to ${TABLE}, whose plugin is no longer in the configuration`;

        const created = await migrateCreate(
          "remove_code",
          configured(undefined, false)
        );
        wentThrough(created);
        expect(created.said).toContain(named);
        const migrated = await migrate(configured(undefined, false));
        wentThrough(migrated);
        expect(migrated.said).toContain(named);

        const after = await shapeOf(url);
        expect(after.columns).not.toContain("code");
        expect(after.columns).toContain("rank");
        expect(after.indexes).not.toContain(index);
      },
      120_000
    );

    it("migrate:create refuses removing the field where the index also stands on a field it keeps, writing nothing", async () => {
      const url = await migratedWith(composite);
      const before = await shapeOf(url);
      expect(before.indexes).toContain(COMPOSITE);
      const written = files();

      const created = await migrateCreate(
        "remove_code",
        configured(undefined, false)
      );

      expect(created.code, created.said).not.toBe(undefined);
      for (const part of [
        COMPOSITE,
        PLUGIN,
        `The plugin "${PLUGIN}" is no longer in the configuration, so it cannot remove it first.`,
      ]) {
        expect(created.said).toContain(part);
      }
      expect(files()).toEqual(written);
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("migrate:create refuses removing the field a key on the plugin's own table points at, writing nothing", async () => {
      const url = await migratedWith(keyed);
      await buildKey(url);
      const before = await shapeOf(url);
      expect(before.keys).toEqual(["post_code"]);
      const written = files();

      const created = await migrateCreate(
        "remove_code",
        configured(undefined, false)
      );

      expect(created.code, created.said).not.toBe(undefined);
      expect(created.said).toContain(KEY);
      expect(created.said).toContain("own table");
      expect(files()).toEqual(written);
      expect(await shapeOf(url)).toEqual(before);
    }, 120_000);

    it("nextly migrate refuses a file, written where no database was read, removing the field a key on the plugin's own table points at, before its first statement", async () => {
      const url = await migratedWith(keyed);
      await buildKey(url);
      const before = await shapeOf(url);
      expect(before.indexes).toContain(UNIQUE);
      expect(before.keys).toEqual(["post_code"]);

      // An earlier pending file adds `extra`; then the file removing `code` is written where no
      // database could be read, so nothing judged it there.
      wentThrough(
        await migrateCreate("add_extra", configured(keyed, true, true))
      );
      use(
        dialect === "sqlite"
          ? `file:${join(dir, "absent.db")}`
          : url.replace(/\/[^/?]+(\?|$)/, "/nextly_dpg_never_made$1")
      );
      const created = await migrateCreate(
        "remove_code",
        configured(undefined, false, true)
      );
      wentThrough(created);
      use(url);
      const ran = await migrate(configured(undefined, false, true));

      expect(ran.code, ran.said).toBe(1);
      expect(ran.said).toContain(KEY);
      expect(ran.said).toContain("own table");
      // Nothing ran, the earlier pending file included: no `extra`, and the column, the unique
      // index and the key are as they were.
      expect(await shapeOf(url)).toEqual(before);
      expect((await shapeOf(url)).columns).not.toContain("extra");
    }, 120_000);
  }
);
