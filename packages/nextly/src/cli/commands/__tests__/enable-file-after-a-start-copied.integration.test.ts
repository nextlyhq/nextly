/**
 * A collection whose only translated field sits inside a group with no name, and whose recorded
 * migration state holds no translations table for it (an earlier release saw no translated field
 * there), is started in development before it is migrated: the start makes the translations
 * table and copies the main row's value in as the default language's. `migrate:create` then
 * writes an `enable` file, its recorded state having no table, and `nextly migrate` runs it.
 *
 * The file's copy is a plain insert of every entry's default-language row, which the rows the
 * start copied refuse. The start recorded its copy as finished, so the file runs without it, and
 * the value stays the default language's. Broken, `nextly migrate` fails on the rows the start
 * made, and the site cannot be migrated.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { NextlyError } from "../../../errors";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import type { mergeSetupResultIntoConfig as MergeSetupResultIntoConfig } from "../../utils/config-loader";
import { createCliAdapter } from "../../utils/adapter";
import { createLogger } from "../../utils/logger";
import { ensureLocalizedCompanions } from "../dev-build";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";

// `nextly migrate` as every installation runs it: per-language storage (`storage-layout`).
perLanguageStorageSuite();

type LoadedConfig = Parameters<typeof MergeSetupResultIntoConfig>[0];
type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));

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

const TABLE = "dc_enable_notes";
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };

/** The site's collection: `subtitle`, inside a group with no name, shared or translated. */
function configWith(subtitleShared: boolean) {
  return defineConfig({
    localization: LOCALIZATION,
    collections: [
      defineCollection({
        slug: "enable-notes",
        localized: true,
        fields: [
          text({ name: "title", localized: false }),
          {
            type: "group",
            fields: [
              text({
                name: "subtitle",
                ...(subtitleShared ? { localized: false } : {}),
              }),
            ],
          } as never,
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  });
}

describe.each(getConfiguredTestDialects())(
  "an enable file after a development start copied the value (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;
    let clock = 0;
    const q = dialect === "mysql" ? "`" : '"';
    const id = (name: string) => `${q}${name}${q}`;

    function tick(): void {
      clock += 1;
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 31, 9, 0, clock, 0)));
    }

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      clock = 0;
      tick();
      state.dir = mkdtempSync(join(tmpdir(), "nextly-enable-after-start-"));
      mkdirSync(join(state.dir, "migrations"));
      state.config = configWith(true);
      if (dialect === "sqlite") {
        url = `file:${join(state.dir, "site.db")}`;
        drop = async () => {};
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_enable");
        url = scratch.url;
        drop = () => scratch.drop();
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv(
        "NEXTLY_SECRET",
        process.env.NEXTLY_SECRET ??
          "test-secret-must-be-at-least-32-characters-long!!"
      );
      _resetEnvCache();
    }, 60_000);

    afterEach(async () => {
      setNonInteractive(false);
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      rmSync(state.dir, { recursive: true, force: true });
    });

    function command(): CommandContext {
      const base = createLogger({ quiet: true });
      const ignore = () => {};
      return {
        logger: {
          ...base,
          info: ignore,
          warn: ignore,
          success: ignore,
          error: ignore,
        },
        options: {},
        cwd: state.dir,
      } as CommandContext;
    }

    const messageOf = (error: unknown): string =>
      NextlyError.is(error)
        ? error.publicMessage
        : String((error as Error).message);

    async function withAdapter<T>(
      work: (adapter: DrizzleAdapter) => Promise<T>
    ): Promise<T> {
      const adapter = (await createAdapter({
        type: dialect,
        url,
      } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
      try {
        return await work(adapter);
      } finally {
        await adapter.disconnect();
      }
    }

    const sql = (statement: string) =>
      withAdapter(adapter => adapter.executeQuery<Row>(statement));

    async function capture(name: string): Promise<void> {
      tick();
      try {
        await runMigrateCreate(name, { cwd: state.dir }, command());
      } catch (error) {
        throw new Error(`migrate:create failed: ${messageOf(error)}`);
      }
    }

    const migrate = () =>
      runMigrate(
        { cwd: state.dir, throwOnFailure: true, backupConfirmed: true },
        command()
      ).then(
        () => "applied",
        (error: unknown) => messageOf(error)
      );

    it("runs the enable file without the copy the start made, and the value stays the default language's", async () => {
      setNonInteractive(true);
      // As an earlier release recorded it: `subtitle` on the main table, no translations table.
      await capture("notes");
      expect(await migrate()).toBe("applied");
      const now =
        dialect === "sqlite" ? String(Date.now()) : "CURRENT_TIMESTAMP";
      await sql(
        `INSERT INTO ${id(TABLE)} (${id("id")}, ${id("slug")}, ${id("title")}, ${id("subtitle")}, ${id("created_at")}, ${id("updated_at")}) VALUES ('note-1', 'first', 'Note', 'Kept', ${now}, ${now})`
      );

      // Now translated: a development start makes the translations table and copies the value.
      state.config = configWith(false);
      // On the connection a command opens, as a development start's pass runs on it.
      const started = await createCliAdapter({ dialect, databaseUrl: url });
      try {
        await ensureLocalizedCompanions(
          state.config as never,
          started,
          command(),
          "beforeApply"
        );
        await ensureLocalizedCompanions(
          state.config as never,
          started,
          command(),
          "afterApply"
        );
      } finally {
        await started.disconnect();
      }
      const [copied] = await sql(
        `SELECT ${id("subtitle")} AS ${id("subtitle")} FROM ${id(`${TABLE}_locales`)} WHERE ${id("_parent")} = 'note-1' AND ${id("_locale")} = 'en'`
      );
      expect(copied?.subtitle).toBe("Kept");

      // The main column goes once its values are in the translations table, which is asked for.
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", `${TABLE}.subtitle`);
      await capture("subtitle_translated");
      expect(await migrate()).toBe("applied");
      const rows = await sql(
        `SELECT ${id("_locale")} AS ${id("locale")}, ${id("subtitle")} AS ${id("subtitle")} FROM ${id(`${TABLE}_locales`)} WHERE ${id("_parent")} = 'note-1'`
      );
      expect(rows).toEqual([{ locale: "en", subtitle: "Kept" }]);
    }, 240_000);
  }
);
