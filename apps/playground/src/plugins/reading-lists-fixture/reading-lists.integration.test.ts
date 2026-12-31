/**
 * The reading-lists fixture plugin through its whole life on a site, with the
 * commands a deployment runs, on each dialect.
 *
 * A scratch site configures a `posts` collection and the plugin, and runs the
 * real `nextly` command against a database made for this file: the app's
 * migration is generated, then `migrate`, `plugins install` and
 * `plugins uninstall`, each way, run in the order a site meets them. After each
 * command the test reads the database's own catalog and the records Nextly
 * keeps, and boots the site in production over it, so every step is checked
 * against what the plugin and production-migration docs say it does, not
 * against what the command prints. Between commands the booted site uses the
 * plugin as its code does: lists and items through `ctx.db`, the `items`
 * relation, and the hidden `lastSavedAt` through `ctx.db.contributed`.
 *
 * Which dialects run: PostgreSQL when TEST_POSTGRES_URL is set, MySQL when
 * TEST_MYSQL_URL is set, and SQLite, on a file, when neither is, which is how
 * the integration legs divide the dialects between them. Each server dialect
 * gets a database of its own, created here and dropped at the end, so nothing
 * another suite wrote can answer for this one.
 */
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import Sqlite from "better-sqlite3";
import mysql from "mysql2/promise";
import pg from "pg";

import {
  NextlyError,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { createTestNextly } from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import { createAdapter } from "nextly/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createList,
  readList,
  removePost,
  lastSavedAt,
  savePost,
} from "./lists";
import { READING_LISTS_PLUGIN, readingListsFixturePlugin } from "./plugin";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const playground = resolve(here, "../../..");

/**
 * The file the `nextly` package names as its `bin`, found by resolving the
 * package as an import does and walking up to its manifest. A literal path
 * into `node_modules` assumes one install layout: there is no `.bin` under
 * Yarn PnP, and hoisting moves the package. Run by this Node, as the shim
 * pnpm writes into `.bin` does.
 */
function nextlyBin(): string {
  let dir = dirname(fileURLToPath(import.meta.resolve("nextly")));
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const { name, bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        bin?: string | Record<string, string>;
      };
      const entry = typeof bin === "string" ? bin : bin?.nextly;
      if (name === "nextly" && entry !== undefined) return join(dir, entry);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error("no package manifest named nextly above its entry");
    }
    dir = parent;
  }
}

type Dialect = "sqlite" | "postgresql" | "mysql";

/** The plugin's own tables, as the database names them. */
const OWN_TABLES = ["reading__list_items", "reading__lists"];

/**
 * What the plugin adds to the app's posts table, as `nextly_schema_owners`
 * records it: `[table, element kind, element name]`. `nextly migrate` records
 * these as the plugin's, as a development push does, and an uninstall keeps
 * the record, since the app's migrations carry them.
 */
const OWN_PARTS = [
  ["dc_posts", "column", "last_saved_at"],
  ["dc_posts", "index", "idx_dc_posts_last_saved_at"],
];

/** The plugin's own tables as owner records: a table row names no element. */
const OWN_TABLE_RECORDS = OWN_TABLES.map(table => [table, "table", ""]);

/** Owner records in one order, so two lists compare by what they hold. */
function sortedRecords(records: string[][]): string[][] {
  const key = (record: string[]) => record.join("\u0000");
  return [...records].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

/** The posts collection the site declares, and the plugin adds a column to. */
const Posts = defineCollection({
  slug: "posts",
  fields: [
    text({ name: "title", required: true }),
    text({ name: "slug", required: true, unique: true }),
  ],
});

/** The dialects this run has a database for; see the file's header. */
function dialects(): Dialect[] {
  const servers: Dialect[] = [];
  if (process.env.TEST_POSTGRES_URL) servers.push("postgresql");
  if (process.env.TEST_MYSQL_URL) servers.push("mysql");
  return servers.length > 0 ? servers : ["sqlite"];
}

/**
 * A database made for this file, with the few reads the steps make of it,
 * each on a connection of its own so none is held while a command runs.
 */
interface Database {
  url: string;
  rows(sql: string): Promise<Record<string, unknown>[]>;
  tables(): Promise<string[]>;
  columns(table: string): Promise<string[]>;
  drop(): Promise<void>;
}

/** The server URL with its database name replaced. */
function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

async function makeDatabase(
  dialect: Dialect,
  scratch: string
): Promise<Database> {
  if (dialect === "sqlite") {
    const file = join(scratch, "site.sqlite");
    const rows = async (sql: string) => {
      const db = new Sqlite(file);
      try {
        const statement = db.prepare(sql);
        // A statement that returns no rows (an UPDATE) is run, not read.
        if (!statement.reader) {
          statement.run();
          return [];
        }
        return statement.all() as Record<string, unknown>[];
      } finally {
        db.close();
      }
    };
    return {
      url: `file:${file}`,
      rows,
      tables: async () =>
        (await rows("SELECT name FROM sqlite_master WHERE type = 'table'")).map(
          row => String(row.name)
        ),
      columns: async table =>
        (await rows(`PRAGMA table_info("${table}")`)).map(row =>
          String(row.name)
        ),
      drop: async () => {},
    };
  }

  const server =
    dialect === "postgresql"
      ? process.env.TEST_POSTGRES_URL!
      : process.env.TEST_MYSQL_URL!;
  const base = new URL(server).pathname.slice(1) || "nextly_test";
  // The base is cut, never the suffix, so the scratch name always differs from
  // the server's own database (63 is PostgreSQL's limit, under MySQL's 64);
  // and the check below holds that before anything is dropped.
  const suffix = "_reading_lists";
  const name = `${base.slice(0, 63 - suffix.length)}${suffix}`;
  if (name === base) {
    throw new Error(
      `The scratch database would be the server's own (${base}); refusing to drop it.`
    );
  }
  const url = withDatabase(server, name);

  if (dialect === "postgresql") {
    const admin = async (sql: string) => {
      const client = new pg.Client({ connectionString: server });
      await client.connect();
      try {
        await client.query(sql);
      } finally {
        await client.end();
      }
    };
    await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin(`CREATE DATABASE "${name}"`);
    const rows = async (sql: string) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        return (await client.query(sql)).rows as Record<string, unknown>[];
      } finally {
        await client.end();
      }
    };
    return {
      url,
      rows,
      tables: async () =>
        (
          await rows(
            "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'"
          )
        ).map(row => String(row.name)),
      columns: async table =>
        (
          await rows(
            `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}'`
          )
        ).map(row => String(row.name)),
      drop: () => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
    };
  }

  const admin = async (sql: string) => {
    const connection = await mysql.createConnection(server);
    try {
      await connection.query(sql);
    } finally {
      await connection.end();
    }
  };
  await admin(`DROP DATABASE IF EXISTS \`${name}\``);
  await admin(`CREATE DATABASE \`${name}\``);
  const rows = async (sql: string) => {
    const connection = await mysql.createConnection(url);
    try {
      const [result] = await connection.query(sql);
      return result as Record<string, unknown>[];
    } finally {
      await connection.end();
    }
  };
  return {
    url,
    rows,
    tables: async () =>
      (
        await rows(
          "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()"
        )
      ).map(row => String(row.name)),
    columns: async table =>
      (
        await rows(
          `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '${table}'`
        )
      ).map(row => String(row.name)),
    drop: () => admin(`DROP DATABASE IF EXISTS \`${name}\``),
  };
}

/** What a command ended with, failure included, so a step can assert either. */
interface Outcome {
  code: number;
  output: string;
}

/**
 * A scratch site whose config imports the fixture plugin from this folder,
 * linked to the playground's dependencies, and the `nextly` command run in it.
 */
function makeSite(scratch: string, databaseUrl: string) {
  symlinkSync(join(playground, "node_modules"), join(scratch, "node_modules"));
  const writeConfig = (withPlugin: boolean) =>
    writeFileSync(
      join(scratch, "nextly.config.ts"),
      [
        'import { defineCollection, defineConfig, text } from "nextly/config";',
        `import { readingListsFixturePlugin } from ${JSON.stringify(join(here, "plugin.ts"))};`,
        "const Posts = defineCollection({",
        '  slug: "posts",',
        "  fields: [",
        '    text({ name: "title", required: true }),',
        '    text({ name: "slug", required: true, unique: true }),',
        "  ],",
        "});",
        `export default defineConfig({ collections: [Posts], plugins: [${withPlugin ? "readingListsFixturePlugin" : ""}] });`,
        "",
      ].join("\n")
    );
  writeConfig(true);
  // This process's environment, pointed at the scratch site's database and
  // out of vitest's `test` mode: the commands run as a developer's do, and
  // the dialect is read from the URL.
  const environment: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "DB_DIALECT")
    ),
    NODE_ENV: "development",
    DATABASE_URL: databaseUrl,
  };
  return {
    writeConfig,
    migrationsDir: join(scratch, "src/db/migrations"),
    nextly: (...args: string[]): Promise<Outcome> =>
      run(process.execPath, [nextlyBin(), ...args], {
        cwd: scratch,
        env: environment,
        timeout: 150_000,
        maxBuffer: 32 * 1024 * 1024,
      }).then(
        ({ stdout, stderr }) => ({ code: 0, output: `${stdout}\n${stderr}` }),
        (error: { code?: number; stdout?: string; stderr?: string }) => ({
          code: typeof error.code === "number" ? error.code : -1,
          output: `${error.stdout ?? ""}\n${error.stderr ?? ""}`,
        })
      ),
  };
}

/** The error code a refusal carries, or `undefined` for a boot that started. */
function codeOf(failure: unknown): string | undefined {
  if (failure === undefined) return undefined;
  if (NextlyError.is(failure)) return failure.code;
  return failure instanceof Error ? failure.message : JSON.stringify(failure);
}

/**
 * The committed migration module carries exactly the schema the plugin
 * declares, as the generator judges it: given the module and the declaration,
 * it finds nothing to write. Run on a copy of the plugin's folder, so a drift
 * it finds is written there and never into the source tree. The generator
 * reads no database, so once, on the run without a server.
 */
describe.runIf(dialects().includes("sqlite"))(
  "the reading-lists fixture's migration module",
  () => {
    it("leaves the generator nothing to generate", async () => {
      const scratch = mkdtempSync(join(tmpdir(), "reading-lists-drift-"));
      try {
        const copy = join(scratch, "reading-lists-fixture");
        cpSync(here, copy, {
          recursive: true,
          filter: source => !source.includes("node_modules"),
        });
        symlinkSync(
          join(playground, "node_modules"),
          join(scratch, "node_modules")
        );
        const shipped = readdirSync(join(copy, "migrations")).sort();
        const outcome = await run(
          process.execPath,
          [
            nextlyBin(),
            "migrate:create",
            "--plugin",
            "./reading-lists-fixture/plugin.ts",
            "--name",
            "drift_check",
            "--non-interactive",
          ],
          { cwd: scratch, timeout: 120_000 }
        );
        expect(outcome.stdout).toContain("No schema changes detected");
        expect(
          readdirSync(join(copy, "migrations"))
            .filter(file => file !== "node_modules")
            .sort()
        ).toEqual(shipped);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });
  }
);

describe.each(dialects())("the reading-lists fixture on %s", dialect => {
  let scratch: string;
  let db: Database;
  let site: ReturnType<typeof makeSite>;
  /** The post the booted site saves, by id, once the install step made it. */
  let postId: string;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "reading-lists-"));
    db = await makeDatabase(dialect, scratch);
    site = makeSite(scratch, db.url);
  });

  afterAll(async () => {
    await db?.drop();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  /**
   * Boot the site in production over the database, as a deployment's start
   * does, with the plugin's context handed to `steps`. Resolves to the error
   * the boot stopped with, or `undefined` once `steps` have run.
   */
  async function boot(
    steps?: (
      ctx: PluginContext,
      nextly: Awaited<ReturnType<typeof createTestNextly>>
    ) => Promise<void>,
    plugins: PluginDefinition[] = [readingListsFixturePlugin]
  ): Promise<unknown> {
    // A throwaway secret for these boots alone, never a real one.
    const production: Record<string, string> = {
      NODE_ENV: "production",
      NEXTLY_SECRET: "test-only-secret-for-the-reading-lists-boot-0123456789",
      NEXT_PUBLIC_APP_URL: "http://localhost",
      DATABASE_URL: db.url,
    };
    const previous = Object.fromEntries(
      Object.keys(production).map(key => [key, process.env[key]])
    );
    Object.assign(process.env, production);
    let context: PluginContext | undefined;
    const withContext = plugins.map(plugin =>
      plugin.name === READING_LISTS_PLUGIN
        ? {
            ...plugin,
            init: async (ctx: PluginContext) => {
              context = ctx;
              await plugin.init?.(ctx);
            },
          }
        : plugin
    );
    try {
      const adapter = await createAdapter({ type: dialect, url: db.url });
      const booted = await createTestNextly({
        adapter,
        collections: [Posts],
        plugins: withContext,
      });
      try {
        if (steps) {
          // A boot that never initialised the plugin would skip every check
          // `steps` make, so that is a failure of its own.
          if (context === undefined) {
            throw new Error("The plugin was not initialised by the boot.");
          }
          await steps(context, booted);
        }
      } finally {
        await booted.destroy();
      }
      return undefined;
    } catch (error) {
      return error;
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  /** How many rows a count query finds. */
  async function count(sql: string): Promise<number> {
    const [row] = await db.rows(sql);
    return Number(row?.n ?? 0);
  }

  /** The plugin's owner records, tables and elements alike, in one order. */
  const ownerRecords = async () =>
    sortedRecords(
      (
        await db.rows(
          `SELECT table_name AS t, element_kind AS k, element_name AS e FROM nextly_schema_owners WHERE owner_id = '${READING_LISTS_PLUGIN}'`
        )
      ).map(row => [String(row.t), String(row.k), String(row.e)])
    );
  const moduleRows = () =>
    count(
      `SELECT COUNT(*) AS n FROM nextly_schema_events WHERE event_type = 'file_apply' AND filename LIKE 'plugin:${READING_LISTS_PLUGIN}/%'`
    );
  const lifecycleEvents = () =>
    count(
      `SELECT COUNT(*) AS n FROM nextly_schema_events WHERE event_type = 'plugin_lifecycle' AND filename = 'plugin-lifecycle:${READING_LISTS_PLUGIN}'`
    );
  const ownTables = async () =>
    (await db.tables()).filter(name => OWN_TABLES.includes(name)).sort();
  /** How many items hold the post, counted in the table. */
  const held = () =>
    count(
      `SELECT COUNT(*) AS n FROM reading__list_items WHERE post_id = '${postId}'`
    );
  /** Whether the post's hidden column holds a time, read from the table. */
  const savedTimeStored = async () => {
    const [row] = await db.rows(
      `SELECT last_saved_at AS t FROM dc_posts WHERE id = '${postId}'`
    );
    if (row === undefined) throw new Error("The post is not in the table.");
    return row.t !== null;
  };

  it("generates the app's migration with the hidden column, and none of the plugin's tables", async () => {
    const outcome = await site.nextly(
      "migrate:create",
      "--name",
      "init",
      "--non-interactive"
    );
    expect(outcome.code, outcome.output).toBe(0);

    const files = readdirSync(site.migrationsDir)
      .filter(name => name.endsWith(".sql"))
      .sort();
    // The posts table's migration, and the two that make its per-language
    // table for the translatable title and slug, as every site keeps them.
    expect(files.map(name => name.replace(/^\d{8}_\d{6}_\d{3}_/, ""))).toEqual([
      "init.sql",
      "create_localization_posts.sql",
      "unique_localization_posts.sql",
    ]);
    const read = (name: string) =>
      readFileSync(join(site.migrationsDir, name), "utf8");
    const [app, ...localization] = files;
    // A plugin's addition to a collection's table travels with the app's
    // migrations, and its own tables with its own modules.
    const sql = read(app);
    expect(sql).toMatch(/last_saved_at/);
    expect(sql).toMatch(/dc_posts_last_saved_at/);
    expect(sql).not.toMatch(/reading__/);
    // The hidden column is the plugin's, not a translatable field: it stays
    // on the posts table and is in no per-language table.
    for (const name of localization) {
      expect(read(name)).not.toMatch(/last_saved_at|reading__/);
    }
  });

  it("migrate applies the plugin's module and the app's migration, but does not install the plugin", async () => {
    const outcome = await site.nextly("migrate");
    expect(outcome.code, outcome.output).toBe(0);

    expect(await ownTables()).toEqual(OWN_TABLES);
    expect(await db.columns("dc_posts")).toContain("last_saved_at");
    expect(await moduleRows()).toBe(1);
    // What the plugin added to the app's table is recorded as the plugin's by
    // the migration that made it, beside its own tables, so a database set up
    // by migrations alone knows whose those parts are.
    expect(await ownerRecords()).toEqual(
      sortedRecords([...OWN_PARTS, ...OWN_TABLE_RECORDS])
    );
    expect(await lifecycleEvents()).toBe(0);
    expect(codeOf(await boot())).toBe("PLUGIN_NOT_INSTALLED");
  });

  it("install records the plugin, and the site then boots and uses its tables", async () => {
    const outcome = await site.nextly(
      "plugins",
      "install",
      READING_LISTS_PLUGIN
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await ownerRecords()).toEqual(
      sortedRecords([...OWN_PARTS, ...OWN_TABLE_RECORDS])
    );
    expect(await lifecycleEvents()).toBe(1);

    const failure = await boot(async (ctx, t) => {
      const user = await t.nextly.users.create({
        email: "reader@example.com",
        password: "Password123!",
        data: { name: "Reader", isActive: true },
      });
      const post = await t.nextly.create({
        collection: "posts",
        data: { title: "Saved", slug: "saved" },
      });
      postId = String(post.item.id);

      const list = await createList(ctx.db, user.item.id, "Weekend");
      expect(await lastSavedAt(ctx.db, postId)).toBeNull();
      await savePost(ctx.db, list.id, postId);

      // The relation reads the list with its item in one query.
      const read = await readList(ctx.db, list.id);
      expect(read?.items.map(item => item.postId)).toEqual([postId]);
      // The hidden column records the save, and no entry read shows it.
      expect(await lastSavedAt(ctx.db, postId)).toBeInstanceOf(Date);
      const entry = (await t.nextly.findByID({
        collection: "posts",
        id: postId,
      })) as Record<string, unknown>;
      // The read is the post itself, so the absence below is about the column.
      expect(entry.title).toBe("Saved");
      expect(entry).not.toHaveProperty("lastSavedAt");
      expect(entry).not.toHaveProperty("last_saved_at");
      // The table's unique index refuses the same post twice on a list.
      await expect(savePost(ctx.db, list.id, postId)).rejects.toThrow();
      // Taking it off removes the item; the post keeps when it was saved.
      await removePost(ctx.db, list.id, postId);
      expect((await readList(ctx.db, list.id))?.items).toEqual([]);
      expect(await lastSavedAt(ctx.db, postId)).toBeInstanceOf(Date);
      await savePost(ctx.db, list.id, postId);

      // Two saves of the post at once, to two lists, both land.
      const leaver = await t.nextly.users.create({
        email: "leaver@example.com",
        password: "Password123!",
        data: { name: "Leaver", isActive: true },
      });
      const first = await createList(ctx.db, leaver.item.id, "One");
      const second = await createList(ctx.db, leaver.item.id, "Two");
      await Promise.all([
        savePost(ctx.db, first.id, postId),
        savePost(ctx.db, second.id, postId),
      ]);
      expect(await held()).toBe(3);
      // Deleting a person takes their lists, and through the lists' key their
      // items, with them.
      await t.nextly.users.delete({ id: leaver.item.id });
      expect(await readList(ctx.db, first.id)).toBeNull();
      expect(await readList(ctx.db, second.id)).toBeNull();
      expect(await held()).toBe(1);
    });
    expect(codeOf(failure)).toBeUndefined();
    expect(await savedTimeStored()).toBe(true);
  });

  it("an install run again changes nothing and records no second install", async () => {
    const outcome = await site.nextly(
      "plugins",
      "install",
      READING_LISTS_PLUGIN
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await lifecycleEvents()).toBe(1);
    expect(await moduleRows()).toBe(1);
  });

  it("a full uninstall without consent is refused and changes nothing", async () => {
    const outcome = await site.nextly(
      "plugins",
      "uninstall",
      READING_LISTS_PLUGIN
    );
    expect(outcome.code).not.toBe(0);
    expect(outcome.output).toContain("PLUGIN_UNINSTALL_UNCONFIRMED");
    expect(await ownTables()).toEqual(OWN_TABLES);
    expect(await count("SELECT COUNT(*) AS n FROM reading__list_items")).toBe(
      1
    );
  });

  it("uninstall --keep-data keeps the tables, their rows and the hidden column's values", async () => {
    const outcome = await site.nextly(
      "plugins",
      "uninstall",
      READING_LISTS_PLUGIN,
      "--keep-data"
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await ownTables()).toEqual(OWN_TABLES);
    expect(await count("SELECT COUNT(*) AS n FROM reading__list_items")).toBe(
      1
    );
    expect(await savedTimeStored()).toBe(true);
    expect(await moduleRows()).toBe(1);
    // Still in the config, so a start refuses it until it is installed again
    // or removed.
    expect(codeOf(await boot())).toBe("PLUGIN_SCHEMA_UNINSTALLED");
  });

  it("an install after it is a full install: onInstall runs and finds the kept rows", async () => {
    // Clear the post's time while the plugin is uninstalled, so only the
    // install hook's backfill from the kept item can put one back.
    await db.rows(
      `UPDATE dc_posts SET last_saved_at = NULL WHERE id = '${postId}'`
    );
    expect(await savedTimeStored()).toBe(false);

    const outcome = await site.nextly(
      "plugins",
      "install",
      READING_LISTS_PLUGIN
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await savedTimeStored()).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM reading__list_items")).toBe(
      1
    );
    expect(codeOf(await boot())).toBeUndefined();
  });

  it("a full uninstall with consent drops the tables and forgets them, and leaves the app's column recorded as the plugin's", async () => {
    const outcome = await site.nextly(
      "plugins",
      "uninstall",
      READING_LISTS_PLUGIN,
      `--accept-data-loss=${OWN_TABLES.join(",")}`
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await ownTables()).toEqual([]);
    // The tables' records go with the tables. What the app's migrations carry
    // stays, and so does the record that it is the plugin's: a development
    // push and the core upgrade keep it by that record once the plugin leaves
    // the config. The uninstall names what it leaves.
    expect(await ownerRecords()).toEqual(sortedRecords(OWN_PARTS));
    expect(outcome.output).toContain(
      'Left in place, as the app\'s migrations carry them: column "last_saved_at" on dc_posts, index "idx_dc_posts_last_saved_at" on dc_posts.'
    );
    expect(await moduleRows()).toBe(0);
    // The hidden column came with the app's migration, so it stays until the
    // app's own migrations remove it.
    expect(await db.columns("dc_posts")).toContain("last_saved_at");
    // What it records happened, so the values stay with it.
    expect(await savedTimeStored()).toBe(true);
    expect(codeOf(await boot())).toBe("PLUGIN_SCHEMA_UNINSTALLED");
  });

  it("an install after a full uninstall creates the tables again from the first module", async () => {
    const outcome = await site.nextly(
      "plugins",
      "install",
      READING_LISTS_PLUGIN
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await ownTables()).toEqual(OWN_TABLES);
    expect(await moduleRows()).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM reading__list_items")).toBe(
      0
    );

    const failure = await boot(async ctx => {
      const [owner] = await db.rows("SELECT id FROM users");
      const list = await createList(ctx.db, String(owner?.id), "Again");
      await savePost(ctx.db, list.id, postId);
      expect((await readList(ctx.db, list.id))?.items).toHaveLength(1);
    });
    expect(codeOf(failure)).toBeUndefined();
  });

  it("once the plugin is uninstalled and removed, the app's next migration keeps its column, still recorded as the plugin's", async () => {
    const uninstall = await site.nextly(
      "plugins",
      "uninstall",
      READING_LISTS_PLUGIN,
      `--accept-data-loss=${OWN_TABLES.join(",")}`
    );
    expect(uninstall.code, uninstall.output).toBe(0);
    site.writeConfig(false);
    const filesBefore = readdirSync(site.migrationsDir).sort();

    // The app's change never takes a part a plugin no longer in the config
    // added, even with a data-loss consent naming it: the migration history
    // records whose the column and its index are, so the next migration keeps
    // them. Removing a departed plugin's data is a step of its own.
    const create = await site.nextly(
      "migrate:create",
      "--name",
      "remove_reading_lists",
      "--non-interactive",
      "--accept-data-loss=dc_posts.last_saved_at"
    );
    expect(create.code, create.output).toBe(0);
    expect(readdirSync(site.migrationsDir).sort()).toEqual(filesBefore);
    const migrate = await site.nextly(
      "migrate",
      "--accept-data-loss=dc_posts.last_saved_at"
    );
    expect(migrate.code, migrate.output).toBe(0);
    expect(await db.columns("dc_posts")).toContain("last_saved_at");
    expect(await ownerRecords()).toEqual(sortedRecords(OWN_PARTS));
    expect(codeOf(await boot(undefined, []))).toBeUndefined();
  });
});
