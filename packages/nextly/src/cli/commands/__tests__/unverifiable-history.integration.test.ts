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
  renameSync,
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
import { unverifiableHistoryNotice } from "../../../domains/schema/migrate/hand-written-history";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import { runProdMigrationsIfEnabled } from "../../../init/prod-migrations";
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
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";
import { runMigrateFresh } from "../migrate-fresh";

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

/** How a command ended: whether it was refused, its exit code where it exited, and all it said. */
interface Ended {
  refused: boolean;
  exit?: number;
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
    const exited = /^exit (\d+)$/.exec((error as Error).message);
    if (exited === null) said.push(formatCliError(toCliError(error)));
    return {
      refused: (error as Error).message !== "exit 0",
      ...(exited === null ? {} : { exit: Number(exited[1]) }),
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
const migrateCheck = (config: unknown, dialect: TestDialect) =>
  run(config, context => runMigrateCheck({ cwd: dir, dialect }, context));
const migrate = (config: unknown) =>
  run(config, context =>
    runMigrate({ cwd: dir, throwOnFailure: true }, context)
  );
/** `migrate:fresh`, each of `configs` loaded in turn. */
const migrateFresh = (
  [first, ...others]: readonly unknown[],
  options: { dryRun?: boolean; acceptDataLoss?: true }
) => {
  const fresh = run(first, context =>
    runMigrateFresh({ cwd: dir, ...options }, context)
  );
  loaded.configs.push(...others);
  return fresh;
};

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
    /** The type a text field's column has on this database. */
    const textType = dialect === "mysql" ? "varchar(255)" : "text";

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

    /** A production start of `config` that runs its migrations, and all it logs. */
    const productionStart = async (
      config: ReturnType<typeof postsWith>
    ): Promise<string[]> => {
      vi.stubEnv("NODE_ENV", "production");
      // A start reads the project from its own folder.
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
      const logged: string[] = [];
      const log = (message: string) => void logged.push(message);
      try {
        const started = await runProdMigrationsIfEnabled({
          adapter: adapter as never,
          config: {
            ...config,
            db: {
              runMigrationsOnBoot: true,
              migrationsDir: join(dir, "migrations"),
              uiSchemaFile: config.db.uiSchemaFile,
            },
          } as never,
          served: config as never,
          logger: { info: log, warn: log, error: log, debug: () => undefined },
          afterMigrations: async () => undefined,
        });
        expect(started, logged.join("\n")).toBe(true);
        return logged;
      } finally {
        cwd.mockRestore();
        vi.unstubAllEnvs();
      }
    };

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
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle ${textType};`
      );

      const applied = await migrate(postsWith(["subtitle"]));

      expect(applied.refused, applied.said).toBe(false);
      expect(applied.said).not.toContain("SCHEMA_DRIFT");
      expect(await columns()).toContain("subtitle");
    }, 120_000);

    // Nothing can be named as pending over such a history, so a column the configuration declares
    // and no migration makes goes missing from a deployed database. Each run that goes on says so.
    it("a field added with no migration beside it: nextly migrate, a production start and migrate:fresh go on, and each says once that it was not looked for", async () => {
      const file = await handWritten(
        "add_subtitle",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle ${textType};`
      );
      const notice = unverifiableHistoryNotice([file]);
      const times = (said: string) => said.split(notice).length - 1;
      const config = postsWith(["subtitle", "forgotten"]);

      const planned = await run(config, context =>
        runMigrate({ cwd: dir, throwOnFailure: true, dryRun: true }, context)
      );
      expect(planned.refused, planned.said).toBe(false);
      expect(times(planned.said), planned.said).toBe(1);

      const applied = await migrate(config);
      expect(applied.refused, applied.said).toBe(false);
      expect(times(applied.said), applied.said).toBe(1);
      // CONTROL: the column really is missing, which is what the notice warns of.
      expect(await columns()).toContain("subtitle");
      expect(await columns()).not.toContain("forgotten");

      const logged = await productionStart(config);
      expect(times(logged.join("\n")), logged.join("\n")).toBe(1);

      const freshPlan = await migrateFresh([config], { dryRun: true });
      expect(freshPlan.refused, freshPlan.said).toBe(false);
      expect(times(freshPlan.said), freshPlan.said).toBe(1);

      // Its own reading of the configuration, then that of the run inside.
      const fresh = await migrateFresh([config, config], {
        acceptDataLoss: true,
      });
      expect(fresh.refused, fresh.said).toBe(false);
      expect(times(fresh.said), fresh.said).toBe(1);
    }, 300_000);

    it("a history every snapshot accounts for: nextly migrate and a production start say nothing of it", async () => {
      await handWritten(
        "backfill",
        `UPDATE ${POSTS_TABLE} SET title = 'untitled' WHERE title IS NULL;`
      );

      const applied = await migrate(BASE);
      expect(applied.refused, applied.said).toBe(false);
      const logged = await productionStart(BASE);

      expect([applied.said, ...logged].join("\n")).not.toContain(
        "No snapshot accounts for"
      );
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

    it("a hand-written migration adding a column the configuration declares: migrate:check exits 2, names it and `nextly migrations snapshot`, lists no pending change", async () => {
      const file = await handWritten(
        "add_subtitle",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle ${textType};`
      );

      const checked = await migrateCheck(postsWith(["subtitle"]), dialect);

      expect(checked.exit, checked.said).toBe(2);
      expect(checked.said).toContain("(MIGRATION_HISTORY_UNVERIFIABLE)");
      expect(checked.said).toContain(`  ${file}`);
      expect(checked.said).toContain("run `nextly migrations snapshot`");
      expect(checked.said).toContain(
        "Pending schema changes can't be listed until one does, so none are."
      );
      // The column the migration adds is not listed as a change no migration records, which the
      // backfill case below shows the same configuration is, where nothing makes it.
      expect(checked.said).not.toContain("SCHEMA_DRIFT");
      expect(checked.said).not.toContain("not in a migration");
    }, 120_000);

    it("migrate:create writes no file and exits 1", async () => {
      const file = await handWritten(
        "add_subtitle",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle ${textType};`
      );
      const folder = () => [
        ...readdirSync(join(dir, "migrations")),
        ...readdirSync(join(dir, "migrations", "meta")),
      ];
      const before = folder().sort();
      await pause(5);

      const created = await migrateCreate(postsWith(["subtitle"]), "again");

      expect(created.exit, created.said).toBe(1);
      expect(created.said).toContain("(MIGRATION_HISTORY_UNVERIFIABLE)");
      expect(created.said).toContain(`  ${file}`);
      expect(created.said).toContain("Nothing was written.");
      expect(folder().sort()).toEqual(before);
    }, 120_000);

    it("a hand-written backfill passes migrate:check", async () => {
      await handWritten(
        "backfill",
        `UPDATE ${POSTS_TABLE} SET title = 'untitled' WHERE title IS NULL;`
      );

      const passed = await migrateCheck(BASE, dialect);

      expect(passed.refused, passed.said).toBe(false);
      expect(passed.said).toContain("migrate:check OK");
      // And the history stays verifiable: a column the configuration adds is listed as a change
      // no migration records, which no migration makes.
      const listed = await migrateCheck(postsWith(["subtitle"]), dialect);
      expect(listed.exit, listed.said).toBe(2);
      expect(listed.said).toContain("SCHEMA_DRIFT");
      expect(listed.said).not.toContain("MIGRATION_HISTORY_UNVERIFIABLE");
    }, 120_000);

    // Two branches from one snapshot: one adds a hand-written migration, the other generates a
    // migration whose snapshot was recorded without it and whose name sorts after it. The later
    // snapshot does not account for the hand-written migration, whatever the order of the names.
    it("merge of a hand-written and a later-sorting generated migration from one snapshot is unverifiable", async () => {
      const file = await handWritten(
        "add_subtitle",
        `ALTER TABLE ${POSTS_TABLE} ADD COLUMN subtitle ${textType};`
      );
      // The other branch, which never had the hand-written migration.
      const aside = join(dir, file);
      renameSync(join(dir, "migrations", file), aside);
      await pause(5);
      const generated = await migrateCreate(
        postsWith(["summary"]),
        "add_summary"
      );
      expect(generated.refused, generated.said).toBe(false);
      renameSync(aside, join(dir, "migrations", file));
      const summary = fileOf("add_summary");
      expect(sqlFiles()).toEqual([fileOf("base"), file, summary]);

      const checked = await migrateCheck(
        postsWith(["summary", "subtitle"]),
        dialect
      );

      expect(checked.exit, checked.said).toBe(2);
      expect(checked.said).toContain("(MIGRATION_HISTORY_UNVERIFIABLE)");
      expect(checked.said).toContain(`  ${file}`);
      expect(checked.said).not.toContain(`  ${summary}`);
      expect(checked.said).not.toContain("SCHEMA_DRIFT");
    }, 120_000);
  }
);
