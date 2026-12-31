/**
 * `nextly migrate:status --schema` compares every table with the declared schema and, with
 * `--check`, is the gate a deploy reads by its exit code: 0 where every declared table matches the
 * database, 2 where one differs, on every configured dialect.
 *
 * The project is real: an app collection, Single and field group, written by `migrate:create`,
 * and a plugin whose tables (one with a default, an index and a foreign key to another, one keyed
 * by a serial) ship in a module the real generator wrote, with a column it adds to Nextly's own
 * `users` table and one to the field group's table, which a new site names `fg_<slug>`, all
 * applied by `nextly migrate`. A database the migrations just built must compare clean, Nextly's own tables included; each case then changes one element behind the
 * migrations' back, as a hand-run statement or a failed deploy would: a column dropped from the
 * app's table, an index dropped, a default changed and a foreign key dropped on the plugin's.
 *
 * What would separate a correct comparison from a broken one: a difference read as clean (exit 0),
 * so a deploy goes out against tables its code does not match; a clean database read as differing,
 * which a gate run on every deploy would fail forever; a declared side missing Nextly's, the app's
 * or a plugin's tables, which hides every difference on them; and any write, which the gate would
 * repeat on every deploy. So each case asserts the exact list of differences, not only the code,
 * and both the clean database and one with differences are compared whole before and after a run:
 * every table's columns, indexes and constraints, every row's values, the lock table's rows, and
 * on SQLite the files beside the database. A run that repaired what it found would pass a check on
 * a clean database, where there is nothing to repair; only the one with differences tells them
 * apart.
 *
 * The commands are driven themselves (`runMigrateCreate`, `runMigrate`, `runMigrateStatus`)
 * against a project folder and a database of the test's own; only the config file is not read
 * from disk.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { buildExtensionSchema } from "../../../domains/schema/extension/build-extension-schema";
import { col, defineTable } from "../../../domains/schema/extension/dsl";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import type { NextlySchemaSnapshot } from "../../../domains/schema/pipeline/diff/types";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import type { PluginMigration } from "../../../domains/schema/migrate/plugin/plugin-migration";
import { buildPluginMigration } from "../../../domains/schema/migrate-create/generate-plugin";
import { shutdownNextly } from "../../../init";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import type { mergeSetupResultIntoConfig as MergeSetupResultIntoConfig } from "../../utils/config-loader";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";
import { runMigrateStatus } from "../migrate-status";
import type { SchemaDifference } from "../migrate-status-schema";

type LoadedConfig = Parameters<typeof MergeSetupResultIntoConfig>[0];

/** The config the commands load, and the folder they run in. */
const state = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));

// As the real loader leaves it: the plugins folded into the config.
vi.mock("../../utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../utils/config-loader")>();
  return {
    ...original,
    loadConfig: async () => {
      const config = state.config as LoadedConfig;
      return {
        config: original.mergeSetupResultIntoConfig(
          config,
          config,
          config.plugins ?? []
        ),
        appConfig: config,
        pluginConsent: undefined,
        projectRoot: state.dir,
        dependencies: [],
      };
    },
  };
});

const PLUGIN = "@test/mss-plugin";
const PREFIX = "mss";
const LISTS = `${PREFIX}__lists`;
const ITEMS = `${PREFIX}__items`;
const COUNTERS = `${PREFIX}__counters`;
const INDEX = "idx_mss_items_label";
const FOREIGN_KEY = "fk_mss_items_list";

/** A declared unique index, which another index of the same shape can meet under another name. */
const lists = defineTable(
  "lists",
  { id: col.id(), title: col.shortText() },
  {
    indexes: [{ columns: ["title"], unique: true, name: "uq_mss_lists_title" }],
  }
);
/** A database-assigned key: PostgreSQL gives it a sequence default the declaration does not name. */
const counters = defineTable("counters", {
  id: col.serial(),
  label: col.shortText(),
});
/** A default, an index and a foreign key, each one element a case changes. */
const items = defineTable(
  "items",
  {
    id: col.id(),
    label: col.shortText(),
    score: col.integer({ default: 3 }),
    list_id: col.shortText(),
  },
  {
    indexes: [
      { columns: ["label"], name: INDEX },
      // The key's own column indexed, so MySQL keeps no index of its own for the key.
      { columns: ["list_id"], name: "idx_mss_items_list_id" },
    ],
    foreignKeys: [
      {
        columns: ["list_id"],
        references: { table: LISTS, columns: ["id"] },
        name: FOREIGN_KEY,
      },
    ],
  }
);

/** The plugin's first module, written by the real generator for every dialect. */
async function pluginModule(): Promise<PluginMigration> {
  const tablesByDialect = {} as Parameters<
    typeof buildPluginMigration
  >[0]["tablesByDialect"];
  for (const dialect of ["postgresql", "mysql", "sqlite"] as const) {
    tablesByDialect[dialect] = (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([[PLUGIN, PREFIX]]),
        plugins: [
          {
            owner: { kind: "plugin", id: PLUGIN },
            tables: [lists, items, counters],
          },
        ],
      })
    ).specs;
  }
  const built = buildPluginMigration({
    pluginName: PLUGIN,
    schemaVersion: 1,
    name: "lists_and_items",
    now: new Date(Date.UTC(2026, 11, 1, 10, 0, 0)),
    tablesByDialect,
    existing: [],
  });
  if (built === null) throw new Error("the generator wrote no module");
  return built.module;
}

function siteConfig(
  module: PluginMigration,
  extraPlugins: readonly ReturnType<typeof definePlugin>[] = []
) {
  return defineConfig({
    collections: [
      defineCollection({
        slug: "mss_posts",
        fields: [text({ name: "title" }), text({ name: "summary" })],
      }),
    ],
    singles: [
      defineSingle({ slug: "mss_home", fields: [text({ name: "headline" })] }),
    ],
    plugins: [
      definePlugin({
        name: PLUGIN,
        version: "1.0.0",
        nextly: "*",
        schemaVersion: 1,
        contributes: {
          schema: {
            prefix: PREFIX,
            tables: [lists, items, counters],
            migrations: [module],
            // A column on one of Nextly's own tables, which rides the app's migrations.
            extend: [
              ({ schema }) => {
                schema.extendTable("users", {
                  columns: { mssHint: col.text({ nullable: true }) },
                });
                // A new site keeps a field group in `fg_<slug>`, which only the stored names say.
                schema.extendTable("fg_mss_card", {
                  columns: { mssNote: col.text({ nullable: true }) },
                });
              },
            ],
          },
        },
      }),
      ...extraPlugins,
    ],
    fieldGroups: [
      defineFieldGroup({
        slug: "mss_card",
        fields: [text({ name: "heading" })],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  });
}

/** What one status run ended with: its exit code, what it said, and its document under `--json`. */
interface Ran {
  code: number;
  said: string;
  differences: SchemaDifference[] | undefined;
}

describe.each(getConfiguredTestDialects())(
  "migrate:status --schema (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;
    let module: PluginMigration;
    let clock = 0;

    beforeEach(async () => {
      state.dir = mkdtempSync(join(tmpdir(), "nextly-mss-"));
      mkdirSync(join(state.dir, "migrations"));
      if (dialect === "sqlite") {
        url = `file:${join(state.dir, "site.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_mss");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      _resetEnvCache();
      // Each migration file is named by the clock.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12, 0, 0, 0)));
      module = await pluginModule();
      state.config = siteConfig(module);
      await migrateCreate();
      await migrate();
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      rmSync(state.dir, { recursive: true, force: true });
    }, 60_000);

    function tick(): void {
      clock += 1;
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12, 0, clock, 0)));
    }

    /** A command's context, with everything it says captured. */
    function command(): { context: CommandContext; said: string[] } {
      const said: string[] = [];
      const base = createLogger({ quiet: true });
      const capture = (message: string) => {
        said.push(message);
      };
      return {
        context: {
          logger: {
            ...base,
            info: capture,
            warn: capture,
            success: capture,
            error: capture,
          },
          options: {},
          cwd: state.dir,
        } as CommandContext,
        said,
      };
    }

    /** `nextly migrate:create`, which must succeed. */
    async function migrateCreate(name = "init"): Promise<void> {
      tick();
      const { context, said } = command();
      setNonInteractive(true);
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}\n${said.join("\n")}`);
      });
      try {
        await runMigrateCreate(name, { cwd: state.dir }, context);
      } finally {
        exit.mockRestore();
        setNonInteractive(false);
      }
    }

    /** `nextly migrate`, which must succeed. */
    async function migrate(): Promise<void> {
      tick();
      const { context, said } = command();
      await runMigrate({ cwd: state.dir, throwOnFailure: true }, context).catch(
        (error: unknown) => {
          throw new Error(`${(error as Error).message}\n${said.join("\n")}`, {
            cause: error,
          });
        }
      );
    }

    /**
     * `nextly migrate:status --schema`, with `--check` unless `check` is false, and with `--json`
     * where `json` is set: its exit code, what it said, and the document's differences.
     */
    async function status(
      flags: { check?: boolean; json?: boolean } = {}
    ): Promise<Ran> {
      const { context, said } = command();
      const printed: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation(value => {
        printed.push(String(value));
      });
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      let code: number;
      try {
        await runMigrateStatus(
          {
            cwd: state.dir,
            schema: true,
            check: flags.check ?? true,
            json: flags.json ?? false,
          },
          context
        );
        code = Number(process.exitCode ?? 0);
      } catch (error) {
        const match = /^exit (\d+)$/.exec((error as Error).message);
        if (match === null) throw error;
        code = Number(match[1]);
      } finally {
        process.exitCode = undefined;
        exit.mockRestore();
        log.mockRestore();
      }
      const document =
        flags.json === true && printed.length > 0
          ? (JSON.parse(printed.join("\n")) as {
              schema?: { differences: SchemaDifference[] };
            })
          : undefined;
      return {
        code,
        said: [...said, ...printed].join("\n"),
        differences: document?.schema?.differences,
      };
    }

    /** A connection of the test's own. */
    async function open(): Promise<DrizzleAdapter> {
      return (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;
    }

    /** Runs each statement on a connection of the test's own. */
    async function run(...statements: string[]): Promise<void> {
      const adapter = await open();
      try {
        for (const statement of statements) {
          await adapter.executeQuery(statement);
        }
      } finally {
        await adapter.disconnect();
      }
    }

    /**
     * Rebuilds a SQLite table from its own `CREATE TABLE` with `edit` applied, keeping its rows and
     * indexes: SQLite changes a default or a foreign key in no other way.
     */
    async function rebuildSqliteTable(
      table: string,
      edit: (createTable: string) => string
    ): Promise<void> {
      const adapter = await open();
      try {
        const rows = await adapter.executeQuery<{ type: string; sql: string }>(
          `SELECT type, sql FROM sqlite_master WHERE tbl_name = '${table}' AND sql IS NOT NULL`
        );
        const create = rows.find(row => row.type === "table")?.sql ?? "";
        const edited = edit(create);
        if (edited === create) {
          throw new Error(`the edit changed nothing in: ${create}`);
        }
        await adapter.executeQuery("PRAGMA foreign_keys = OFF");
        await adapter.executeQuery(
          `ALTER TABLE "${table}" RENAME TO "${table}__old"`
        );
        await adapter.executeQuery(edited);
        await adapter.executeQuery(
          `INSERT INTO "${table}" SELECT * FROM "${table}__old"`
        );
        await adapter.executeQuery(`DROP TABLE "${table}__old"`);
        for (const row of rows.filter(each => each.type === "index")) {
          await adapter.executeQuery(row.sql);
        }
        await adapter.executeQuery("PRAGMA foreign_keys = ON");
      } finally {
        await adapter.disconnect();
      }
    }

    /** Drops the serial table's primary key, however this dialect keeps it. */
    async function dropCountersPrimaryKey(): Promise<void> {
      if (dialect === "sqlite") {
        await rebuildSqliteTable(COUNTERS, create =>
          create.replace(/\s+PRIMARY KEY(\s+AUTOINCREMENT)?/i, "")
        );
        return;
      }
      const adapter = await open();
      let found: string | undefined;
      try {
        found = (
          await adapter.executeQuery<{ found: string }>(
            dialect === "postgresql"
              ? `SELECT conname AS found FROM pg_constraint WHERE conrelid = '${COUNTERS}'::regclass AND contype = 'p'`
              : `SELECT COLUMN_TYPE AS found FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${COUNTERS}' AND COLUMN_NAME = 'id'`
          )
        )[0]?.found;
      } finally {
        await adapter.disconnect();
      }
      if (found === undefined)
        throw new Error(`${COUNTERS} has no key to drop`);
      await run(
        dialect === "postgresql"
          ? `ALTER TABLE ${q(COUNTERS)} DROP CONSTRAINT ${q(found)}`
          : // MySQL keeps AUTO_INCREMENT on a key column only, so the column loses it first.
            `ALTER TABLE ${q(COUNTERS)} MODIFY ${q("id")} ${found} NOT NULL, DROP PRIMARY KEY`
      );
    }

    /** Drops the unique constraint on `email_templates.slug`, however this dialect keeps it. */
    async function dropSlugUniqueness(): Promise<void> {
      if (dialect === "sqlite") {
        const adapter = await open();
        let index: string | undefined;
        try {
          index = (
            await adapter.executeQuery<{ name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'email_templates' AND sql LIKE 'CREATE UNIQUE INDEX%slug%'"
            )
          )[0]?.name;
        } finally {
          await adapter.disconnect();
        }
        if (index !== undefined) {
          await run(`DROP INDEX ${q(index)}`);
          return;
        }
        await rebuildSqliteTable("email_templates", create =>
          create.replace(/(["`]slug["`][^,]*?)\s+UNIQUE/i, "$1")
        );
        return;
      }
      const adapter = await open();
      let name: string | undefined;
      try {
        name = (
          await adapter.executeQuery<{ name: string }>(
            dialect === "postgresql"
              ? "SELECT conname AS name FROM pg_constraint WHERE conrelid = 'email_templates'::regclass AND contype = 'u'"
              : "SELECT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'email_templates' AND COLUMN_NAME = 'slug' AND NON_UNIQUE = 0"
          )
        )[0]?.name;
      } finally {
        await adapter.disconnect();
      }
      if (name === undefined) {
        throw new Error(
          "email_templates.slug has no unique constraint to drop"
        );
      }
      await run(
        dialect === "postgresql"
          ? `ALTER TABLE ${q("email_templates")} DROP CONSTRAINT ${q(name)}`
          : `DROP INDEX ${q(name)} ON ${q("email_templates")}`
      );
    }

    /**
     * Everything a write could change: each table, its columns, indexes and constraints as the
     * catalog reads them, every row's values, and on SQLite the files beside the database.
     */
    async function fullState(): Promise<{
      schema: NextlySchemaSnapshot;
      rows: Record<string, string[]>;
      files: string[];
    }> {
      const adapter = await open();
      try {
        const tables = (await adapter.listTables()).sort();
        const read = await introspectLiveSnapshot(
          adapter.getDrizzle(),
          dialect,
          tables
        );
        const rows: Record<string, string[]> = {};
        for (const name of tables) {
          const all = await adapter.executeQuery<Record<string, unknown>>(
            `SELECT * FROM ${q(name)}`
          );
          rows[name] = all
            .map(row =>
              JSON.stringify(row, (_key, value: unknown) =>
                typeof value === "bigint" ? value.toString() : value
              )
            )
            .sort();
        }
        return {
          schema: {
            ...read,
            tables: [...read.tables].sort((a, b) =>
              a.name.localeCompare(b.name)
            ),
          },
          rows,
          files: dialect === "sqlite" ? readdirSync(state.dir).sort() : [],
        };
      } finally {
        await adapter.disconnect();
      }
    }

    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    /** The name the database holds the key from \`media.uploaded_by\` under. */
    async function uploaderKey(): Promise<string> {
      const adapter = await open();
      try {
        const live = await introspectLiveSnapshot(
          adapter.getDrizzle(),
          dialect,
          ["media"]
        );
        const key = live.tables[0]?.foreignKeys?.find(each =>
          each.columns.includes("uploaded_by")
        );
        if (key === undefined) throw new Error("media.uploaded_by has no key");
        return key.name;
      } finally {
        await adapter.disconnect();
      }
    }

    it("a database the migrations just built: exit 0, every declared table compared, nothing written", async () => {
      const before = await fullState();

      const checked = await status();
      const listed = await status({ check: false });
      const json = await status({ json: true });

      expect(checked.code, checked.said).toBe(0);
      expect(checked.said).toMatch(
        /Every declared table matches the database \(\d+ tables compared\)/
      );
      expect(listed.code, listed.said).toBe(0);
      expect(json.code, json.said).toBe(0);
      expect(json.differences).toEqual([]);
      expect(await fullState()).toEqual(before);
      // Nextly's own tables, the app's and the plugin's are each among those compared: each one
      // dropped is named, and nothing else is. A core table is named by the statements the core
      // upgrade would run to make it again, or, where that push falls back to its baseline, as absent.
      await run(
        `DROP TABLE ${q(ITEMS)}`,
        `DROP TABLE ${q("dc_mss_posts")}`,
        `DROP TABLE ${q("nextly_document_lock")}`
      );
      const dropped = await status({ json: true });
      expect(dropped.code, dropped.said).toBe(2);
      const differences = dropped.differences ?? [];
      expect(differences).toEqual(
        expect.arrayContaining([
          {
            kind: "-",
            table: ITEMS,
            detail: `table '${ITEMS}' absent from DB`,
          },
          {
            kind: "-",
            table: "dc_mss_posts",
            detail: "table 'dc_mss_posts' absent from DB",
          },
        ])
      );
      const core = differences.filter(
        each => each.table !== ITEMS && each.table !== "dc_mss_posts"
      );
      expect(core.length, JSON.stringify(core)).toBeGreaterThan(0);
      for (const each of core) {
        expect(each.table, JSON.stringify(each)).toBe("nextly_document_lock");
      }
      expect(core).toContainEqual(
        expect.objectContaining({
          detail: expect.stringMatching(
            /^(`nextly migrate` would run on Nextly's own tables: CREATE TABLE \W?nextly_document_lock\W? \(|table 'nextly_document_lock' absent from DB$)/
          ),
        })
      );
    }, 240_000);

    it("a column dropped from the app's table: exit 2 naming it, and exit 0 listing it without --check", async () => {
      await run(`ALTER TABLE ${q("dc_mss_posts")} DROP COLUMN ${q("summary")}`);

      const checked = await status({ json: true });
      const listed = await status({ check: false });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "-",
          table: "dc_mss_posts",
          detail: "dc_mss_posts.summary absent from DB",
        },
      ]);
      expect(listed.code, listed.said).toBe(0);
      expect(listed.said).toContain("- dc_mss_posts.summary absent from DB");
    }, 240_000);

    it("a column the plugin added to a core table, dropped: exit 2 naming it, and nothing else of Nextly's own", async () => {
      await run(`ALTER TABLE ${q("users")} DROP COLUMN ${q("mss_hint")}`);

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        { kind: "-", table: "users", detail: "users.mss_hint absent from DB" },
      ]);
    }, 240_000);

    it("a unique constraint the core snapshot does not model, dropped from Nextly's own table: exit 2 naming the table", async () => {
      // `email_templates.slug` is unique as a column constraint, which the core snapshot does not
      // record: only the core push, reading the database itself, sees it gone.
      await dropSlugUniqueness();

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      const differences = checked.differences ?? [];
      expect(differences.length, checked.said).toBeGreaterThan(0);
      for (const each of differences) {
        expect(each.table, JSON.stringify(each)).toBe("email_templates");
      }
    }, 240_000);

    // SQLite adds no key to a table that stands, so an upgrade puts none back there.
    it.skipIf(dialect === "sqlite")(
      "a key from media to users, gone as a stopped upgrade leaves it: exit 2 naming the add, and none once nextly migrate has run",
      async () => {
        const name = await uploaderKey();
        await run(
          dialect === "mysql"
            ? `ALTER TABLE media DROP FOREIGN KEY ${name}`
            : `ALTER TABLE media DROP CONSTRAINT "${name}"`
        );

        const checked = await status({ json: true });

        expect(checked.code, checked.said).toBe(2);
        expect(checked.differences, checked.said).toEqual([
          expect.objectContaining({
            table: "media",
            detail: expect.stringMatching(
              /`nextly migrate` would run .*ADD CONSTRAINT .*uploaded_by.* ON DELETE SET NULL/
            ),
          }),
        ]);

        await migrate();
        expect((await status()).code).toBe(0);
      },
      240_000
    );

    it("a column the plugin added to a field group's table, dropped: exit 2 naming it", async () => {
      await run(`ALTER TABLE ${q("fg_mss_card")} DROP COLUMN ${q("mss_note")}`);

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "-",
          table: "fg_mss_card",
          detail: "fg_mss_card.mss_note absent from DB",
        },
      ]);
    }, 240_000);

    it("a unique index added by hand under a name Nextly does not manage: exit 2 naming it", async () => {
      // The diff leaves such an index alone, since no migration made it; it still refuses rows the
      // declaration accepts.
      await run(
        `CREATE UNIQUE INDEX ${q("mss_items_label_key")} ON ${q(ITEMS)} (${q("label")})`
      );

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "+",
          table: ITEMS,
          detail: `index 'mss_items_label_key' on '${ITEMS}' present in DB`,
        },
      ]);
    }, 240_000);

    it("a declared unique index met by a unique index of the same shape under another name: not a difference; one of another shape is", async () => {
      // As after a rename by hand, or an earlier release's inline UNIQUE: the same columns in the
      // same order, unique, with no predicate on either side.
      await run(
        dialect === "mysql"
          ? `DROP INDEX ${q("uq_mss_lists_title")} ON ${q(LISTS)}`
          : `DROP INDEX ${q("uq_mss_lists_title")}`,
        `CREATE UNIQUE INDEX ${q("mss_lists_title_key")} ON ${q(LISTS)} (${q("title")})`
      );

      const met = await status({ json: true });

      expect(met.code, met.said).toBe(0);
      expect(met.differences).toEqual([]);

      // The control: unique over other columns enforces something the declaration does not.
      await run(
        `CREATE UNIQUE INDEX ${q("mss_lists_title_id_key")} ON ${q(LISTS)} (${q("title")}, ${q("id")})`
      );

      const other = await status({ json: true });

      expect(other.code, other.said).toBe(2);
      expect(other.differences).toEqual([
        {
          kind: "+",
          table: LISTS,
          detail: `index 'mss_lists_title_id_key' on '${LISTS}' present in DB`,
        },
      ]);
    }, 240_000);

    it("the per-document columns nextly migrate adds: a dropped _revision on a collection and an extra one on a plugin table are each named", async () => {
      await run(
        `ALTER TABLE ${q("dc_mss_posts")} DROP COLUMN ${q("_revision")}`
      );

      const dropped = await status({ json: true });

      expect(dropped.code, dropped.said).toBe(2);
      expect(dropped.differences).toEqual([
        {
          kind: "-",
          table: "dc_mss_posts",
          detail: "dc_mss_posts._revision absent from DB",
        },
      ]);

      await run(
        `ALTER TABLE ${q("dc_mss_posts")} ADD COLUMN ${q("_revision")} INTEGER DEFAULT 1 NOT NULL`,
        `ALTER TABLE ${q(LISTS)} ADD COLUMN ${q("_revision")} INTEGER`
      );

      const extra = await status({ json: true });

      expect(extra.code, extra.said).toBe(2);
      expect(extra.differences).toEqual([
        {
          kind: "+",
          table: LISTS,
          detail: `${LISTS}._revision present in DB`,
        },
      ]);
    }, 240_000);

    it("a database with differences: --schema --check names them and changes nothing, no lock row and no file", async () => {
      await run(
        `ALTER TABLE ${q("dc_mss_posts")} DROP COLUMN ${q("summary")}`,
        `ALTER TABLE ${q("dc_mss_posts")} DROP COLUMN ${q("_revision")}`,
        dialect === "mysql"
          ? `DROP INDEX ${q(INDEX)} ON ${q(ITEMS)}`
          : `DROP INDEX ${q(INDEX)}`,
        `INSERT INTO ${q(LISTS)} (${q("id")}, ${q("title")}) VALUES ('018f2c2e-0000-7000-8000-000000000001', 'kept as written')`
      );
      const before = await fullState();

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences?.length).toBe(3);
      const after = await fullState();
      // Every table, column, index and constraint, and every row, as it was.
      expect(after).toEqual(before);
      // The lock table's rows included: the check took no lock, not even for a moment it gave back.
      expect(after.rows.nextly_schema_lock ?? []).toEqual(
        before.rows.nextly_schema_lock ?? []
      );
    }, 240_000);

    it("a collection a removed plugin contributed stays compared, since the migrations keep its table", async () => {
      const keeper = definePlugin({
        name: "@test/mss-keeper",
        version: "1.0.0",
        nextly: "*",
        contributes: {
          collections: [
            defineCollection({
              slug: "mss_kept",
              fields: [text({ name: "note" })],
            }),
          ],
        },
      });
      state.config = siteConfig(module, [keeper]);
      await migrateCreate("add_kept");
      await migrate();
      // The plugin taken out of the configuration: its collection's table stays, as the
      // migrations keep it.
      state.config = siteConfig(module);

      const kept = await status({ json: true });

      expect(kept.code, kept.said).toBe(0);
      expect(kept.differences).toEqual([]);

      await run(`DROP TABLE ${q("dc_mss_kept")}`);

      const dropped = await status({ json: true });

      expect(dropped.code, dropped.said).toBe(2);
      expect(dropped.differences).toEqual([
        {
          kind: "-",
          table: "dc_mss_kept",
          detail: "table 'dc_mss_kept' absent from DB",
        },
      ]);
    }, 240_000);

    it("a collection's _revision whose default changed, then was removed: exit 2 naming its default each time", async () => {
      if (dialect === "sqlite") {
        await rebuildSqliteTable("dc_mss_posts", create =>
          create.replace(/(["`]_revision["`][^,]*?DEFAULT\s*\(?)1/i, "$14")
        );
      } else {
        await run(
          `ALTER TABLE ${q("dc_mss_posts")} ALTER COLUMN ${q("_revision")} SET DEFAULT 4`
        );
      }

      const changed = await status({ json: true });

      expect(changed.code, changed.said).toBe(2);
      expect(changed.differences).toEqual([
        {
          kind: "?",
          table: "dc_mss_posts",
          detail: expect.stringMatching(
            /^dc_mss_posts\._revision defaults to \W*4\W* in DB, not \W*1\W*$/
          ),
        },
      ]);

      if (dialect === "sqlite") {
        await rebuildSqliteTable("dc_mss_posts", create =>
          create.replace(/(["`]_revision["`][^,]*?)\s*DEFAULT\s*\(?4\)?/i, "$1")
        );
      } else {
        await run(
          `ALTER TABLE ${q("dc_mss_posts")} ALTER COLUMN ${q("_revision")} DROP DEFAULT`
        );
      }

      const removed = await status({ json: true });

      expect(removed.code, removed.said).toBe(2);
      expect(removed.differences).toEqual([
        {
          kind: "?",
          table: "dc_mss_posts",
          detail: expect.stringMatching(
            /^dc_mss_posts\._revision defaults to nothing in DB, not \W*1\W*$/
          ),
        },
      ]);
    }, 240_000);

    it("a translations table without _revision: not compared, exit 0", async () => {
      // The step gives a registered entity's translations table the per-document columns too, but
      // this command compares no translations table.
      await run(
        `CREATE TABLE ${q("dc_mss_posts_locales")} (${q("id")} VARCHAR(36) PRIMARY KEY)`
      );

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(0);
      expect(checked.differences).toEqual([]);
    }, 240_000);

    it("a unique index nobody declared on one of Nextly's own tables: exit 2 naming it", async () => {
      // MySQL indexes a TEXT column by a prefix only.
      await run(
        `CREATE UNIQUE INDEX ${q("manual_subject_unique")} ON ${q("email_templates")} (${q("subject")}${dialect === "mysql" ? "(100)" : ""})`
      );

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "+",
          table: "email_templates",
          detail:
            "index 'manual_subject_unique' on 'email_templates' present in DB",
        },
      ]);
    }, 240_000);

    it("a primary key dropped from the plugin's serial table: exit 2 naming it", async () => {
      await dropCountersPrimaryKey();

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toContainEqual({
        kind: "-",
        table: COUNTERS,
        detail: `primary key (id) on '${COUNTERS}' absent from DB`,
      });
      for (const each of checked.differences ?? []) {
        expect(each.table, JSON.stringify(each)).toBe(COUNTERS);
      }
    }, 240_000);

    it("an index dropped from the plugin's table: exit 2 naming it", async () => {
      await run(
        dialect === "mysql"
          ? `DROP INDEX ${q(INDEX)} ON ${q(ITEMS)}`
          : `DROP INDEX ${q(INDEX)}`
      );

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "-",
          table: ITEMS,
          detail: `index '${INDEX}' on '${ITEMS}' absent from DB`,
        },
      ]);
    }, 240_000);

    it("a default changed on the plugin's table: exit 2 naming the column", async () => {
      if (dialect === "sqlite") {
        await rebuildSqliteTable(ITEMS, create =>
          create.replace(/("score"[^,]*?DEFAULT\s*\(?)3/i, "$14")
        );
      } else {
        await run(
          `ALTER TABLE ${q(ITEMS)} ALTER COLUMN ${q("score")} SET DEFAULT 4`
        );
      }

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "?",
          table: ITEMS,
          detail: expect.stringMatching(
            new RegExp(
              `^${ITEMS}\\.score defaults to \\W*4\\W* in DB, not \\W*3\\W*$`
            )
          ),
        },
      ]);
    }, 240_000);

    it("a foreign key dropped from the plugin's table: exit 2 naming it", async () => {
      if (dialect === "sqlite") {
        await rebuildSqliteTable(ITEMS, create =>
          create.replace(
            /,\s*(CONSTRAINT\s+\S+\s+)?FOREIGN KEY\s*\([^)]*\)\s*REFERENCES\s*\S+?\s*\([^)]*\)(\s+ON\s+(DELETE|UPDATE)\s+(NO ACTION|CASCADE|SET NULL|RESTRICT))*/i,
            ""
          )
        );
      } else {
        await run(
          dialect === "mysql"
            ? `ALTER TABLE ${q(ITEMS)} DROP FOREIGN KEY ${q(FOREIGN_KEY)}`
            : `ALTER TABLE ${q(ITEMS)} DROP CONSTRAINT ${q(FOREIGN_KEY)}`
        );
      }

      const checked = await status({ json: true });

      expect(checked.code, checked.said).toBe(2);
      expect(checked.differences).toEqual([
        {
          kind: "-",
          table: ITEMS,
          detail: expect.stringMatching(
            new RegExp(`^foreign key '[^']+' on '${ITEMS}' absent from DB$`)
          ),
        },
      ]);
    }, 240_000);
  }
);
