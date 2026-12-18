/**
 * The `nextly` commands and a declared index on a text field, in a collection that is not
 * translated, on a site with no `localization` block, on the storage layout every installation
 * runs (`perLanguageStorageSuite`).
 *
 * Every site keeps its text fields per language, a collection that is not translated included, so
 * an unmarked text field's column is in the collection's `_locales` table and an index on the main
 * table cannot name it. The configuration is refused before anything is written, with the reason
 * and the fix (`localized: false` on the key). A key marked so keeps its column, and its index, on
 * the main table, and the translations table's migration leaves it out.
 *
 * Each run owns its database, reached by the commands through `DATABASE_URL` as an app's would.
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

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineConfig, number, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { clearServices, shutdownServices } from "../../../di/register";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { clearConfigCache } from "../../utils/config-loader";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";
import { runMigrate } from "../migrate";
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";

perLanguageStorageSuite();

// The configuration file's module, as the bundler would hand it over: the loader itself is real,
// so the commands judge the configuration as they judge an app's before doing anything.
const bundleAndRequire = vi.hoisted(() => vi.fn());
vi.mock("../../utils/config-bundler", () => ({ bundleAndRequire }));

const SLUG = "ipl_watches";

/** Watches indexed on `account` and `n`; `account` marked `localized: false` or left unmarked. */
function watches(account: "unmarked" | "shared") {
  return [
    defineCollection({
      slug: SLUG,
      fields: [
        text({ name: "label" }),
        account === "shared"
          ? text({ name: "account", localized: false })
          : text({ name: "account" }),
        number({ name: "n" }),
      ],
      indexes: [{ fields: ["account", "n"] }],
    }),
  ];
}

/** No `localization` block: a site in one language, with nothing translated. */
const configOf = (collections: ReturnType<typeof watches>) =>
  defineConfig({ collections, db: { migrationsDir: "./migrations" } });

let dir: string;
let configPath: string;
let closers: Array<() => Promise<void>> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-index-per-language-"));
  mkdirSync(join(dir, "migrations"));
  configPath = join(dir, "nextly.config.ts");
  // The loader stats the configuration's path before it bundles it.
  writeFileSync(configPath, "");
  clearConfigCache();
});

afterEach(async () => {
  await shutdownServices().catch(() => {});
  for (const close of closers.splice(0)) await close();
  vi.unstubAllEnvs();
  _resetEnvCache();
  setNonInteractive(false);
  bundleAndRequire.mockReset();
  clearConfigCache();
  rmSync(dir, { recursive: true, force: true });
});

/** A database of this test's own, which the commands reach through `DATABASE_URL`. */
async function openDatabase(dialect: TestDialect): Promise<string> {
  let url: string;
  if (dialect === "sqlite") {
    url = `file:${join(dir, "app.db")}`;
  } else {
    const scratch = await createScratchDatabase(dialect, "nextly_ipl_index");
    url = scratch.url;
    closers.push(() => scratch.drop());
  }
  vi.stubEnv("DB_DIALECT", dialect);
  vi.stubEnv("DATABASE_URL", url);
  // A direct URL left in the environment is paired with `DATABASE_URL`, and
  // the commands' schema work would connect to it rather than to this test's
  // database: each is unset for the test and restored by `unstubAllEnvs`.
  for (const name of [
    "DATABASE_URL_UNPOOLED",
    "POSTGRES_URL",
    "POSTGRES_URL_NON_POOLING",
  ]) {
    vi.stubEnv(name, undefined);
  }
  _resetEnvCache();
  return url;
}

/** Start the app over the database at `url` with no collections, so its own tables exist. */
async function start(dialect: TestDialect, url: string): Promise<void> {
  await shutdownServices().catch(() => {});
  clearServices();
  const adapter = (await createAdapter({
    type: dialect,
    url,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
  closers.unshift(() => adapter.disconnect().catch(() => {}));
  const app = await createTestNextly({
    adapter: adapter as never,
  } as Parameters<typeof createTestNextly>[0]);
  // Destroyed first, before its adapter is closed and the database dropped.
  closers.unshift(() => app.destroy().catch(() => {}));
}

/** A command's context, and everything it said. */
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
      cwd: dir,
    } as CommandContext,
    said,
  };
}

/**
 * Run `fn` as a command: `process.exit` becomes its code, and what it prints to standard error is
 * kept with what it said.
 */
async function ran(
  said: string[],
  fn: () => Promise<void>
): Promise<number | undefined> {
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  const printed = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(chunk => {
      said.push(String(chunk));
      return true;
    });
  const logged = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  try {
    await fn();
    return undefined;
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return Number(match[1]);
    said.push(String(error));
    return -1;
  } finally {
    exit.mockRestore();
    printed.mockRestore();
    logged.mockRestore();
  }
}

/** `migrate:create` with `name` over `collections`; how it ended and what it said. */
async function create(
  name: string,
  collections: ReturnType<typeof watches>
): Promise<{ code: number | undefined; said: string }> {
  bundleAndRequire.mockResolvedValue({
    mod: { default: configOf(collections) },
    dependencies: [],
  });
  clearConfigCache();
  setNonInteractive(true);
  const run = command();
  const code = await ran(run.said, () =>
    runMigrateCreate(name, { cwd: dir, config: configPath }, run.context)
  );
  return { code, said: run.said.join("\n") };
}

/** The migration files written so far. */
const files = () => readdirSync(join(dir, "migrations"));

/** The SQL of the one written file whose name ends `_<name>.sql`. */
function sqlOf(name: string): string {
  const matches = files().filter(f => f.endsWith(`_${name}.sql`));
  expect(matches, files().join(", ")).toHaveLength(1);
  return readFileSync(join(dir, "migrations", matches[0]), "utf8");
}

describe.each(getConfiguredTestDialects())(
  "an index on a text field of a collection that is not translated (%s)",
  dialect => {
    it("is refused before anything is written, naming why and the fix", async () => {
      const url = await openDatabase(dialect);
      await start(dialect, url);
      const before = files();

      const refused = await create("create_watches", watches("unmarked"));

      expect(refused.code, refused.said).not.toBeUndefined();
      expect(refused.said).toContain(
        "Every site keeps its text fields (text, textarea, rich text, email, code) per language, a collection that is not translated included."
      );
      expect(refused.said).toContain('add localized: false to "account"');
      expect(files()).toEqual(before);
    });

    it.each([
      ["db:sync", runDbSync],
      ["migrate", runMigrate],
      ["migrate:check", runMigrateCheck],
    ] as const)("is refused by %s, naming the fix", async (_, run) => {
      await openDatabase(dialect);
      bundleAndRequire.mockResolvedValue({
        mod: { default: configOf(watches("unmarked")) },
        dependencies: [],
      });
      setNonInteractive(true);
      const { context, said } = command();

      const code = await ran(said, () =>
        run({ cwd: dir, config: configPath }, context)
      );

      expect(code, said.join("\n")).not.toBeUndefined();
      expect(said.join("\n")).toContain('add localized: false to "account"');
    });

    it("is built on the main table once the key says localized: false", async () => {
      const url = await openDatabase(dialect);
      await start(dialect, url);

      const made = await create("create_watches", watches("shared"));
      expect(made.code, made.said).toBeUndefined();

      // The main table's migration holds the key and the index over it.
      const main = sqlOf("create_watches");
      expect(main).toMatch(/\baccount\b/);
      expect(main).toMatch(/INDEX[^;]*\baccount\b[^;]*\bn\b/i);

      // The translations table keeps the unmarked text field, never the key.
      const translations = sqlOf(`create_localization_${SLUG}`);
      expect(translations).toMatch(/\blabel\b/);
      expect(translations).not.toMatch(/\baccount\b/);

      setNonInteractive(true);
      const run = command();
      expect(
        await ran(run.said, () =>
          runMigrate({ cwd: dir, config: configPath }, run.context)
        ),
        run.said.join("\n")
      ).toBeUndefined();
    });
  }
);
