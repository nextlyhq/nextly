/**
 * A Schema Builder collection holding a text field inside a group with no name, as an earlier
 * release stored it, is upgraded by `nextly migrate` and then starts.
 *
 * An earlier release saw no translated field inside a group with no name, so it kept that field's
 * value on the main table, while the collection's other translated fields were in its
 * translations table. Now the field is translated, so the site holds a translatable value on its
 * main table: a start refuses the site until `nextly migrate` moves it, and `nextly migrate`'s
 * count must move it rather than refuse it. Its translations table has no column for the field,
 * so the main table holds the value's only copy: the run adds the column, copies each entry's
 * value into its default language's row, and drops the main column. A run that made the table
 * and stopped before its copy is finished the same way.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineConfig } from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  createDatabaseStatement,
  dropDatabaseStatement,
} from "../../../database/test-database-ddl";
import { clearServices } from "../../../di/register";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { resolveTransitionStore } from "../../../domains/i18n/migration/transition-recorder";
import {
  beginI18nTransition,
  forgetI18nTransition,
  settleI18nTransition,
} from "../../../domains/i18n/migration/transition-state";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { NextlyError } from "../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import type { UpgradeStepContext } from "../upgrade-step";
import { moveValuesPerLanguage } from "../upgrade-steps/localisation-values";

// `nextly migrate` and a start as every installation runs them: per-language storage.
perLanguageStorageSuite();

const run = vi.hoisted(() => ({
  dialect: "sqlite" as string,
  adapter: undefined as unknown,
  config: undefined as unknown,
}));

// The project's configuration, as the commands load it.
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: run.config,
    appConfig: run.config,
    pluginConsent: undefined,
    dependencies: [],
  }),
}));

vi.mock("../../utils/adapter", async importOriginal => {
  const original = await importOriginal<typeof import("../../utils/adapter")>();
  // The case's own connection, kept open after the command so the case can read the database.
  const open = async () =>
    Object.assign(Object.create(run.adapter as object) as object, {
      disconnect: async () => {},
    });
  return {
    ...original,
    validateDatabaseEnv: () => ({
      valid: true,
      dialect: run.dialect,
      databaseUrl: "unused",
    }),
    createCliAdapter: open,
    openCommandAdapter: open,
  };
});

const SERVER_URL_ENV = {
  postgresql: "TEST_POSTGRES_URL",
  mysql: "TEST_MYSQL_URL",
} as const;

const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const MIGRATIONS = "./database/history";
const DEFINITION_FILE = "./schema/builder.json";
const TABLE = "dc_upnotes";
const WORKING_DIRECTORY = process.cwd();

interface CaseDatabase {
  adapter: DrizzleAdapter;
  close(): Promise<void>;
}

/** A database of the case's own: a throwaway one, or in-memory SQLite. */
async function emptyDatabase(dialect: TestDialect): Promise<CaseDatabase> {
  if (dialect === "sqlite") {
    vi.stubEnv("DB_DIALECT", "sqlite");
    _resetEnvCache();
    const adapter = (await createAdapter({
      type: "sqlite",
      memory: true,
    } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
    return { adapter, close: () => adapter.disconnect() };
  }
  const serverUrl = process.env[SERVER_URL_ENV[dialect]];
  if (!serverUrl) throw new Error(`${SERVER_URL_ENV[dialect]} is not set`);
  const name = `nextly_up_${randomBytes(8).toString("hex")}`;
  vi.stubEnv("DATABASE_URL", serverUrl);
  vi.stubEnv("DB_DIALECT", dialect);
  _resetEnvCache();
  const server = await createAdapter({ type: dialect, url: serverUrl });
  const drop = async (): Promise<void> => {
    try {
      await server.executeQuery(dropDatabaseStatement(dialect, name));
    } finally {
      await server.disconnect();
    }
  };
  try {
    await server.executeQuery(createDatabaseStatement(dialect, name));
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    vi.stubEnv("DATABASE_URL", url.toString());
    _resetEnvCache();
    const adapter = (await createAdapter({
      type: dialect,
      url: url.toString(),
    })) as unknown as DrizzleAdapter;
    return {
      adapter,
      async close() {
        await adapter.disconnect().catch(() => {});
        await drop();
      },
    };
  } catch (error) {
    await drop().catch(() => {});
    throw error;
  }
}

const context = {
  logger: createLogger({ quiet: true }),
} as unknown as CommandContext;

describe.each(getConfiguredTestDialects())(
  "a Builder collection with a text field in a group with no name, upgraded (%s)",
  dialect => {
    let database: CaseDatabase | undefined;
    let project = "";
    let current: TestNextly | undefined;
    let entry = "";
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const sql = (statement: string) =>
      database!.adapter.executeQuery<Record<string, unknown>>(statement);
    /** The case's connection for a start, which its destroy leaves open for the next step. */
    const kept = () =>
      Object.assign(Object.create(database!.adapter as object) as object, {
        disconnect: async () => {},
      }) as never;

    beforeEach(async () => {
      run.dialect = dialect;
      project = await mkdtemp(join(tmpdir(), "nameless-upgrade-"));
      database = await emptyDatabase(dialect);
    }, 120_000);

    /**
     * The site, in development: `upnotes` made in the Builder, with `title`, and given `fields` by a
     * Builder save, and one entry written in English with `values`.
     */
    async function builderSite(
      fields: Record<string, unknown>[],
      values: Record<string, unknown>
    ): Promise<void> {
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        adapter: kept(),
        basePath: project,
        collections: [],
        localization: LOCALIZATION,
        db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION_FILE },
      });
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        {
          name: "upnotes",
          label: "Notes",
          fields: [{ name: "title", type: "text" }],
        }
      );
      // The Builder's change to the fields, which is how a site comes to hold a group with no
      // name: its create refuses one.
      await dispatchCollections(
        {} as ServiceContainer,
        "applySchemaChanges",
        { collectionName: "upnotes" },
        { fields, confirmed: true, schemaVersion: 1 }
      );
      const created = await current.nextly.create({
        collection: "upnotes",
        locale: "en",
        data: values,
      });
      entry = (created.item as { id: string }).id;
      await current.destroy();
      current = undefined;
      clearServices();
    }

    /** The collection with `subtitle` inside a group with no name. */
    const withNamelessGroup = () =>
      builderSite(
        [
          { name: "title", type: "text" },
          { type: "group", fields: [{ name: "subtitle", type: "text" }] },
        ],
        { title: "Note", subtitle: "Kept" }
      );

    afterEach(async () => {
      process.chdir(WORKING_DIRECTORY);
      setNonInteractive(false);
      await current?.destroy().catch(() => {});
      current = undefined;
      clearServices();
      await database?.close().catch(() => {});
      database = undefined;
      await rm(project, { recursive: true, force: true });
      vi.unstubAllEnvs();
      _resetEnvCache();
    }, 120_000);

    /** `subtitle` as an earlier release stored it: on the main row, and no column for it in the translations table. */
    async function asAnEarlierReleaseLeftIt(): Promise<void> {
      await sql(
        `ALTER TABLE ${q(`${TABLE}_locales`)} DROP COLUMN ${q("subtitle")}`
      );
      await sql(`ALTER TABLE ${q(TABLE)} ADD COLUMN ${q("subtitle")} TEXT`);
      await sql(
        `UPDATE ${q(TABLE)} SET ${q("subtitle")} = 'Kept' WHERE ${q("id")} = '${entry}'`
      );
    }

    /** A full `nextly migrate`, data steps included, with nobody to ask. */
    async function migrate(): Promise<string> {
      run.adapter = database!.adapter;
      run.config = defineConfig({
        collections: [],
        localization: LOCALIZATION,
        db: {
          migrationsDir: join(project, "database", "history"),
          uiSchemaFile: join(project, "schema", "builder.json"),
        },
      } as never);
      setNonInteractive(true);
      return runMigrate(
        {
          cwd: project,
          quiet: true,
          throwOnFailure: true,
          backupConfirmed: true,
        } as never,
        context
      ).then(
        () => "applied",
        (error: unknown) =>
          NextlyError.is(error)
            ? `${error.code}: ${error.publicMessage}`
            : String(error)
      );
    }

    /** A production start on the migrated database. */
    async function startedOn(): Promise<TestNextly> {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
      process.chdir(project);
      return createTestNextly({
        adapter: kept(),
        basePath: project,
        collections: [],
        localization: LOCALIZATION,
        db: { migrationsDir: MIGRATIONS, uiSchemaFile: DEFINITION_FILE },
      });
    }

    /** A production start on the migrated database, and the entry read in English. */
    async function startAndRead(): Promise<unknown> {
      current = await startedOn();
      const read = (await current.nextly.findByID({
        collection: "upnotes",
        id: entry,
        locale: "en",
      })) as { title?: unknown; subtitle?: unknown };
      return { title: read.title, subtitle: read.subtitle };
    }

    const english = async () =>
      (
        await sql(
          `SELECT ${q("subtitle")} AS ${q("subtitle")} FROM ${q(`${TABLE}_locales`)} WHERE ${q("_parent")} = '${entry}' AND ${q("_locale")} = 'en'`
        )
      )[0]?.subtitle;

    it("moves the value into the default language's row, and the site starts", async () => {
      await withNamelessGroup();
      await asAnEarlierReleaseLeftIt();

      expect(await migrate()).toBe("applied");
      expect(await english()).toBe("Kept");
      expect(await startAndRead()).toEqual({ title: "Note", subtitle: "Kept" });
    }, 240_000);

    it("finishes a copy a run stopped after making the translations table", async () => {
      await withNamelessGroup();
      await asAnEarlierReleaseLeftIt();
      // The run made the table and recorded the copy as begun, then stopped: no default-language
      // row has the value, and the record says `enabling`.
      await sql(`DELETE FROM ${q(`${TABLE}_locales`)}`);
      await sql(`ALTER TABLE ${q(TABLE)} ADD COLUMN ${q("title")} TEXT`);
      await sql(
        `UPDATE ${q(TABLE)} SET ${q("title")} = 'Note' WHERE ${q("id")} = '${entry}'`
      );
      await sql(
        `ALTER TABLE ${q(`${TABLE}_locales`)} ADD COLUMN ${q("subtitle")} TEXT`
      );
      const store = await resolveTransitionStore(database!.adapter as never);
      await forgetI18nTransition(store, "collection", "upnotes");
      await beginI18nTransition(store, {
        kind: "collection",
        slug: "upnotes",
        sourceLocale: "en",
      });

      expect(await migrate()).toBe("applied");
      expect(await english()).toBe("Kept");
      expect(await startAndRead()).toEqual({ title: "Note", subtitle: "Kept" });
    }, 240_000);

    // The values move (`moveValuesPerLanguage`, the data step `nextly migrate` runs) stopped
    // after adding the column and before copying into it, on an entity whose translations table
    // an earlier transition made and recorded as finished. On PostgreSQL and MySQL nothing rolls
    // the column back, so the next run finds it in both tables: it copies the value, rather than
    // taking that old record for this copy and dropping the main column, which holds the only
    // copy. (A whole `nextly migrate` adds such a column in its translations pass first, which
    // records the copy as owed before the column goes in.)
    it("copies the value on the next values move after one stopped between adding its column and the copy", async () => {
      await withNamelessGroup();
      await asAnEarlierReleaseLeftIt();
      const store = await resolveTransitionStore(database!.adapter as never);
      await forgetI18nTransition(store, "collection", "upnotes");
      const token = await beginI18nTransition(store, {
        kind: "collection",
        slug: "upnotes",
        sourceLocale: "en",
      });
      await settleI18nTransition(store, {
        kind: "collection",
        slug: "upnotes",
        token,
      });
      // The copy's insert refused, so the move stops after the column is added: the entry has no
      // default-language row, and a row made without `stop` is refused.
      await sql(`DELETE FROM ${q(`${TABLE}_locales`)}`);
      await sql(
        `ALTER TABLE ${q(`${TABLE}_locales`)} ADD COLUMN ${q("stop")} VARCHAR(10) CHECK (${q("stop")} IS NOT NULL)`
      );
      const step: UpgradeStepContext = {
        adapter: database!.adapter as never,
        db: database!.adapter.getDrizzle(),
        dialect,
        site: { localization: LOCALIZATION, collections: [] },
        log: () => {},
        warn: () => {},
      };
      await expect(moveValuesPerLanguage(step)).rejects.toBeDefined();

      await sql(
        `ALTER TABLE ${q(`${TABLE}_locales`)} DROP COLUMN ${q("stop")}`
      );
      await moveValuesPerLanguage(step);
      expect(await english()).toBe("Kept");
    }, 240_000);

    // An ordinary site, with no group with no name: the run and the start notice nothing, and
    // change neither table.
    it("leaves an ordinary site without such a group as it is", async () => {
      await builderSite(
        [
          { name: "title", type: "text" },
          { name: "body", type: "text" },
        ],
        { title: "Note", body: "Text" }
      );
      const tables = async () => {
        const main = await sql(`SELECT * FROM ${q(TABLE)}`);
        const translations = await sql(
          `SELECT * FROM ${q(`${TABLE}_locales`)}`
        );
        return {
          main: main.map(row => Object.keys(row).sort()),
          translations: translations.map(row => ({
            columns: Object.keys(row).sort(),
            title: row.title,
            body: row.body,
          })),
        };
      };
      const before = await tables();

      expect(await migrate()).toBe("applied");
      expect(await tables()).toEqual(before);
      current = await startedOn();
      const read = (await current.nextly.findByID({
        collection: "upnotes",
        id: entry,
        locale: "en",
      })) as { title?: unknown; body?: unknown };
      expect({ title: read.title, body: read.body }).toEqual({
        title: "Note",
        body: "Text",
      });
      expect(await tables()).toEqual(before);
    }, 240_000);
  }
);
