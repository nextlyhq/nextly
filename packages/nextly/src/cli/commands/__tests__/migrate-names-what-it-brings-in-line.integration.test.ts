/**
 * `nextly migrate` names each stored definition it brings in line with the
 * newest applied migration, where something other than a migration had changed
 * or deleted it, and how it differed. Driven as the CLI drives it, with
 * migrations `nextly migrate:create` wrote, on every configured dialect.
 *
 * - A field changed and a row deleted are each named, and the run doesn't say
 *   there was nothing to migrate; the next run finds nothing and says so.
 * - What a migration of the run changes itself is not named: only the
 *   definition changed beside it is.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineConfig,
  defineSingle,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";

// `nextly migrate` as every installation runs it: per-language storage (`storage-layout`).
perLanguageStorageSuite();

/** The config the commands load, set before each run. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

const POSTS = "inline_posts";
const PAGES = "inline_pages";
const HOME = "inline_home";

/** The project: its posts with `extra` fields beside their own. */
const project = (...extra: string[]) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        fields: ["title", "summary", ...extra].map(name => text({ name })),
      }),
      defineCollection({ slug: PAGES, fields: [text({ name: "title" })] }),
    ],
    singles: [defineSingle({ slug: HOME, fields: [text({ name: "title" })] })],
    db: { migrationsDir: "./migrations" },
  });

describe.each(getConfiguredTestDialects())(
  "the stored definitions nextly migrate brings in line (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-in-line-"));
      mkdirSync(join(dir, "migrations"));
      url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      if (dialect !== "sqlite") {
        const made = await createScratchDatabase(dialect, "nextly_in_line");
        url = made.url;
        drop = made.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv(
        "NEXTLY_SECRET",
        "test-secret-must-be-at-least-32-characters-long!!"
      );
      _resetEnvCache();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.UTC(2026, 10, 11, 12, 0, 0)));
    });

    afterEach(async () => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      rmSync(dir, { recursive: true, force: true });
    });

    /** Runs a command on the project as `config` declares it; what it said. */
    async function run(
      config: ReturnType<typeof project>,
      command: (context: CommandContext) => Promise<void>
    ): Promise<string[]> {
      loaded.config = config;
      // A migration is named by the second it is written in.
      vi.setSystemTime(new Date(Date.now() + 1000));
      const said: string[] = [];
      const keep = (line: string) => void said.push(line);
      const logger = {
        ...createLogger({ quiet: true }),
        info: keep,
        warn: keep,
        success: keep,
        error: keep,
      };
      setNonInteractive(true);
      try {
        await command({ logger, options: {}, cwd: dir } as CommandContext);
      } finally {
        setNonInteractive(false);
      }
      return said;
    }
    const migrateCreate = (
      name: string,
      config: ReturnType<typeof project>
    ): Promise<string[]> =>
      run(config, context => runMigrateCreate(name, { cwd: dir }, context));
    const migrate = (config: ReturnType<typeof project>): Promise<string[]> =>
      run(config, context =>
        runMigrate({ cwd: dir, throwOnFailure: true }, context)
      );

    /** Runs each statement on the database, as something other than a migration would. */
    async function elsewhere(...statements: string[]): Promise<void> {
      const adapter = (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;
      try {
        for (const statement of statements) {
          await adapter.executeQuery(statement);
        }
      } finally {
        await adapter.disconnect();
      }
    }
    /** A collection's stored fields, replaced by its title, its slug and `other`. */
    const changed = (slug: string, other: string) =>
      `UPDATE dynamic_collections SET fields = '${JSON.stringify([
        { name: "title", type: "text" },
        { name: "slug", type: "text" },
        { name: other, type: "text" },
      ])}' WHERE slug = '${slug}'`;

    const inLine = (said: readonly string[]) =>
      said.filter(line => line.includes("brought in line"));

    it("are each named with what differed, and the run doesn't say there was nothing to do", async () => {
      await migrateCreate("start", project());
      expect(inLine(await migrate(project()))).toEqual([]);

      await elsewhere(
        changed(POSTS, "elsewhere"),
        `DELETE FROM dynamic_singles WHERE slug = '${HOME}'`
      );
      const said = await migrate(project());
      expect(inLine(said)).toEqual([
        `2 stored definitions brought in line with the newest applied migration: collection "${POSTS}" (missing field "summary", field "elsewhere" not in the record); single "${HOME}" (it had no registry row).`,
      ]);
      expect(said).toContain("No migration files to apply.");
      expect(said.join("\n")).not.toContain("Nothing to migrate");

      const again = await migrate(project());
      expect(inLine(again)).toEqual([]);
      expect(again).toContain("Nothing to migrate. Database is up to date.");
    }, 120_000);

    it("say that the settings differ where every field has its name in both", async () => {
      await migrateCreate("start", project());
      await migrate(project());

      await elsewhere(
        `UPDATE dynamic_collections SET description = 'Changed elsewhere' WHERE slug = '${PAGES}'`
      );
      expect(inLine(await migrate(project()))).toEqual([
        `1 stored definition brought in line with the newest applied migration: collection "${PAGES}" (its settings differ).`,
      ]);
      expect(inLine(await migrate(project()))).toEqual([]);
    }, 120_000);

    it("leave out what a migration of the run changes itself", async () => {
      await migrateCreate("start", project());
      await migrate(project());

      await migrateCreate("author", project("author"));
      await elsewhere(changed(PAGES, "elsewhere"));
      const said = await migrate(project("author"));
      expect(inLine(said)).toEqual([
        `1 stored definition brought in line with the newest applied migration: collection "${PAGES}" (field "elsewhere" not in the record).`,
      ]);
      expect(said.some(line => /^\d+ migrations? applied\.$/.test(line))).toBe(
        true
      );
    }, 120_000);
  }
);
