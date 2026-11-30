/**
 * A hand-written migration that changes the schema, with no snapshot accounting for it, makes the
 * migration history unverifiable: the newest snapshot is not the schema the migrations make, so
 * no difference between it and the configuration is a change no migration records. While it
 * holds, no surface reports a pending schema change. A hand-written migration that changes rows
 * alone leaves the history verifiable.
 *
 * The commands are driven themselves against a project directory and a database of the test's
 * own, on every configured dialect.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { toCliError } from "../../errors/from-thrown";
import { formatCliError } from "../../errors/render";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";

/** The configs the commands load, in the order they are started. */
const loaded = vi.hoisted(() => ({ configs: [] as unknown[] }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.configs.shift(),
    dependencies: [],
  }),
}));

// This file's own table.
const POSTS = "uh_posts";
const POSTS_TABLE = `dc_${POSTS}`;

/** The project with `fields` on its one collection, beside its title. */
const postsWith = (fields: string[]) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: POSTS,
        fields: [
          text({ name: "title" }),
          // Kept on the collection's own table, where the hand-written migrations add them: a
          // translatable field's column is its translations table's.
          ...fields.map(name => text({ name, localized: false })),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  } as Parameters<typeof defineConfig>[0]);
const BASE = postsWith([]);

const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;
/** What the commands printed as errors: a refusal a command exits on. */
let printed: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-unverifiable-history-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  loaded.configs.length = 0;
});

afterEach(async () => {
  await instance?.destroy();
  instance = undefined;
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A booted instance the commands reach through `DATABASE_URL`. SQLite runs on a file in the
 * test's directory, since an in-memory database is unreachable from the commands' connection.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  if (dialect !== "sqlite") return createTestNextly({ dialect });
  const url = `file:${join(dir, "test.db")}`;
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = url;
  _resetEnvCache();
  const adapter = await createAdapter({ type: "sqlite", url } as Parameters<
    typeof createAdapter
  >[0]);
  return createTestNextly({ adapter });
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
        item: capture,
      },
      options: {},
      cwd: dir,
    } as CommandContext,
    said,
  };
}

/** How a command ended: whether it was refused, and all it said and printed. */
interface Ended {
  refused: boolean;
  said: string;
}

/** Runs a command over `config`, with its refusal as the CLI prints it. */
async function run(
  config: unknown,
  work: (context: CommandContext) => Promise<void>
): Promise<Ended> {
  loaded.configs.push(config);
  printed = [];
  const { context, said } = command();
  const all = () => [...said, ...printed].join("\n");
  try {
    await work(context);
    return { refused: false, said: all() };
  } catch (error) {
    if (!/^exit \d+$/.test((error as Error).message)) {
      said.push(formatCliError(toCliError(error)));
    }
    return {
      refused: (error as Error).message !== "exit 0",
      said: all(),
    };
  }
}

const migrateCreate = (config: unknown, name: string) =>
  run(config, context => runMigrateCreate(name, { cwd: dir }, context));
const migrateCreateBlank = (config: unknown, name: string) =>
  run(config, context =>
    runMigrateCreate(name, { cwd: dir, blank: true }, context)
  );
const migrate = (config: unknown) =>
  run(config, context =>
    runMigrate({ cwd: dir, throwOnFailure: true }, context)
  );

/** The migration files in the folder, in run order. */
const sqlFiles = () =>
  readdirSync(join(dir, "migrations"))
    .filter(f => f.endsWith(".sql"))
    .sort();

/** The migration whose name ends `_<name>.sql`. */
const fileOf = (name: string) =>
  sqlFiles().find(file => file.endsWith(`_${name}.sql`)) ?? `no ${name}`;

/**
 * Writes a hand-written migration named `name` as a developer does: `migrate:create --blank`,
 * then `up` written into its UP section.
 */
async function handWritten(name: string, up: string): Promise<string> {
  const created = await migrateCreateBlank(BASE, name);
  expect(created.refused, created.said).toBe(false);
  const file = fileOf(name);
  const path = join(dir, "migrations", file);
  const content = readFileSync(path, "utf-8");
  expect(content).toContain("-- UP\n");
  writeFileSync(path, content.replace("-- UP\n", `-- UP\n${up}\n`));
  return file;
}

describe.each(getConfiguredTestDialects())(
  "a hand-written migration no snapshot accounts for (%s)",
  dialect => {
    let adapter: DrizzleAdapter;

    /** The columns the database's posts table has. */
    const columns = async () =>
      (
        await introspectLiveSnapshot(
          adapter.getDrizzle(),
          dialect === "postgresql" ? "postgresql" : dialect,
          [POSTS_TABLE]
        )
      ).tables[0].columns.map(column => column.name);

    beforeEach(async () => {
      setNonInteractive(true);
      vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      printed = [];
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        printed.push(args.map(String).join(" "));
      });
      instance = await boot(dialect);
      adapter = instance.adapter as unknown as DrizzleAdapter;
      const created = await migrateCreate(BASE, "base");
      expect(created.refused, created.said).toBe(false);
      const applied = await migrate(BASE);
      expect(applied.refused, applied.said).toBe(false);
      // A later file is named for a later millisecond.
      await pause(5);
    });

    afterEach(() => {
      setNonInteractive(false);
      vi.restoreAllMocks();
    });

    // The column the configuration declares is what the hand-written migration makes: listed as
    // a change no migration records, `nextly migrate` would refuse a history that makes it.
    it("a hand-written migration adding a column the configuration declares: nextly migrate applies it and refuses no pending change", async () => {
      await handWritten(
        "add_subtitle",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle text;`
      );

      const applied = await migrate(postsWith(["subtitle"]));

      expect(applied.refused, applied.said).toBe(false);
      expect(applied.said).not.toContain("SCHEMA_DRIFT");
      expect(await columns()).toContain("subtitle");
    }, 120_000);

    it("a hand-written backfill leaves a change no migration records refused by nextly migrate", async () => {
      await handWritten(
        "backfill",
        `UPDATE ${POSTS_TABLE} SET title = 'untitled' WHERE title IS NULL;`
      );

      const refused = await migrate(postsWith(["subtitle"]));

      expect(refused.refused).toBe(true);
      expect(refused.said).toContain("SCHEMA_DRIFT");
      expect(await columns()).not.toContain("subtitle");
    }, 120_000);
  }
);
