/**
 * An earlier release's required slug, made optional by an upgrade, from
 * `nextly migrate:create` to `nextly migrate`, on every configured dialect.
 *
 * On MySQL the earlier release made the slug NOT NULL under the server's
 * default collation and recorded no collation in its snapshot, so the
 * upgrade's file moves the slug to the exact collation and makes it nullable.
 * The collation step is a `MODIFY COLUMN`, which restates the whole column.
 * It used to restate the old NOT NULL ahead of the step that makes the column
 * nullable, and a development start, which applies the schema before any
 * migration runs, leaves the column the file meets nullable already, perhaps
 * holding NULLs. That NOT NULL was then refused as deleting the column, with
 * consent nobody could give where nobody is asked; given, a server in strict
 * mode stops the file at it, and any other writes '' over each NULL.
 *
 * What separates a correct upgrade from a plausible broken one: no consent is
 * asked on either road (the upgrade straight after the release, and a
 * development start before it), every value is kept (a NULL a development
 * start let in stays NULL, never ''), and both roads leave the slug with the
 * same type, collation and nullability.
 *
 * The commands are driven themselves (`runDbSync`, `runMigrateCreate`,
 * `runMigrate`) against a project directory and a database of the test's
 * own, as `migrate-create-required-field.integration.test.ts` drives them.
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { computeMigrationHash } from "../../../domains/schema/migrate-create/snapshot-io";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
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
import { runDbSync } from "../db-sync";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "/virtual/nextly.config.ts",
    dependencies: [],
  }),
  watchConfig: () => () => {},
}));

const SLUG = "up_items";
const TABLE = `dc_${SLUG}`;

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-slug-upgrade-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  // Each migration file is named by the clock; two runs inside one
  // millisecond would otherwise write the same name.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 15, 12, 0, 0, 0)));
});

afterEach(async () => {
  vi.useRealTimers();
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
 * A booted instance the commands reach through `DATABASE_URL`, declaring no
 * entity of its own: the table here comes from a migration. SQLite runs on a
 * file in the test's directory, since an in-memory database is unreachable
 * from the commands' connection.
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

/** Run `fn`, turning `process.exit` into a thrown `exit <code>`. */
async function exiting(fn: () => Promise<void>): Promise<number | undefined> {
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await fn();
    return undefined;
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return Number(match[1]);
    throw error;
  } finally {
    exit.mockRestore();
  }
}

/** The migration files `migrate:create` has written so far. */
const migrationFiles = (): string[] =>
  readdirSync(join(dir, "migrations")).filter(f => f.endsWith(".sql"));

/**
 * `nextly migrate:create --name=<name> --non-interactive` over `config`, with
 * no consent of any kind: it must write the file, which this returns.
 */
async function migrateCreate(config: unknown, name: string): Promise<string> {
  loaded.config = config;
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 15, 12, 0, 0, clock)));
  const { context, said } = command();
  // A refusal is printed in the CLI's error shape on standard error, past
  // the logger.
  const printed = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  setNonInteractive(true);
  const code = await exiting(() =>
    runMigrateCreate(name, { cwd: dir }, context)
  ).finally(() => {
    setNonInteractive(false);
    printed.mockRestore();
  });
  expect(code, said.join("\n")).toBeUndefined();
  const file = migrationFiles().find(f => f.endsWith(`_${name}.sql`));
  expect(file, `no migration named ${name}\n${said.join("\n")}`).toBeDefined();
  return file!;
}

/**
 * `nextly migrate --non-interactive` over `config`, with no consent: whether
 * it was refused, and the refusal as the CLI prints it, after what the run
 * said before it.
 */
async function migrate(
  config: unknown,
  consent?: string
): Promise<{ refused: boolean; said: string }> {
  loaded.config = config;
  const { context, said } = command();
  setNonInteractive(true);
  try {
    await runMigrate(
      {
        cwd: dir,
        throwOnFailure: true,
        ...(consent === undefined ? {} : { acceptDataLoss: consent }),
      },
      context
    );
    return { refused: false, said: said.join("\n") };
  } catch (error) {
    said.push(formatCliError(toCliError(error)));
    return { refused: true, said: said.join("\n") };
  } finally {
    setNonInteractive(false);
  }
}

/**
 * What a development start does before any migration runs: the schema of
 * `config` applied to the database itself (`nextly db:sync`, the same
 * apply), with nobody to ask. On MySQL it leaves the slug exact and
 * nullable, as it leaves a Page Builder slug.
 */
async function developmentStart(config: unknown): Promise<void> {
  loaded.config = config;
  clearCachedSnapshot();
  clearLiveSnapshots();
  const { context, said } = command();
  setNonInteractive(true);
  let failed: unknown;
  try {
    await runDbSync(
      { cwd: dir, autoSync: true } as Parameters<typeof runDbSync>[0],
      context
    );
  } catch (error) {
    failed = error;
  } finally {
    setNonInteractive(false);
  }
  expect(failed, said.join("\n")).toBeUndefined();
}

const q = (dialect: TestDialect, name: string): string =>
  dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

/** The slug column as the database holds it. */
async function slugColumn(
  dialect: TestDialect
): Promise<{ type: string; nullable: boolean; collation: string | null }> {
  if (dialect === "sqlite") {
    const rows = (await instance!.adapter.executeQuery(
      `SELECT type, "notnull" AS nn FROM pragma_table_info('${TABLE}') WHERE name = 'slug'`
    )) as Array<{ type: string; nn: number }>;
    return {
      type: rows[0].type.toLowerCase(),
      nullable: Number(rows[0].nn) === 0,
      collation: null,
    };
  }
  if (dialect === "postgresql") {
    const rows = (await instance!.adapter.executeQuery(
      `SELECT data_type AS type, character_maximum_length AS len, is_nullable AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${TABLE}' AND column_name = 'slug'`
    )) as Array<{ type: string; len: number | null; n: string }>;
    return {
      type: `${rows[0].type}${rows[0].len === null ? "" : `(${rows[0].len})`}`,
      nullable: rows[0].n === "YES",
      collation: null,
    };
  }
  const rows = (await instance!.adapter.executeQuery(
    `SELECT COLUMN_TYPE AS type, IS_NULLABLE AS n, COLLATION_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${TABLE}' AND COLUMN_NAME = 'slug'`
  )) as Array<{ type: string; n: string; c: string | null }>;
  return {
    type: rows[0].type.toLowerCase(),
    nullable: rows[0].n === "YES",
    collation: rows[0].c,
  };
}

/** Each row's slug, by id. */
async function slugs(
  dialect: TestDialect
): Promise<Record<string, string | null>> {
  const rows = (await instance!.adapter.executeQuery(
    `SELECT ${q(dialect, "id")} AS id, ${q(dialect, "slug")} AS v FROM ${q(dialect, TABLE)}`
  )) as Array<{ id: string; v: string | null }>;
  return Object.fromEntries(rows.map(r => [r.id, r.v]));
}

/** Rows written straight to the table, as entries saved before. */
async function insert(
  dialect: TestDialect,
  rows: ReadonlyArray<{ id: string; slug: string | null }>
): Promise<void> {
  const values = rows
    .map(r => `('${r.id}', 'T', ${r.slug === null ? "NULL" : `'${r.slug}'`})`)
    .join(", ");
  await instance!.adapter.executeQuery(
    `INSERT INTO ${q(dialect, TABLE)} (${["id", "title", "slug"]
      .map(c => q(dialect, c))
      .join(", ")}) VALUES ${values}`
  );
}

const items = (required: boolean) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: SLUG,
        fields: [
          text({ name: "title" }),
          text({ name: "slug", required, unique: true }),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  });

/**
 * The database and migration history an earlier release left on MySQL: the
 * slug under the server's default collation, and a snapshot that records no
 * collation for it. Elsewhere the history this release writes is that
 * release's.
 */
async function asAnEarlierReleaseLeftIt(dialect: TestDialect): Promise<void> {
  if (dialect !== "mysql") return;
  await instance!.adapter.executeQuery(
    `ALTER TABLE \`${TABLE}\` MODIFY COLUMN \`slug\` varchar(255) COLLATE utf8mb4_0900_ai_ci NOT NULL`
  );
  const meta = join(dir, "migrations", "meta");
  let stripped = 0;
  for (const name of readdirSync(meta).filter(f => f.endsWith(".json"))) {
    const path = join(meta, name);
    const snapshot = JSON.parse(readFileSync(path, "utf8")) as {
      snapshot?: {
        tables?: Array<{
          name: string;
          columns: Array<{ name: string; collation?: string }>;
        }>;
      };
    };
    const slug = snapshot.snapshot?.tables
      ?.find(table => table.name === TABLE)
      ?.columns.find(column => column.name === "slug");
    if (slug === undefined) continue;
    expect(slug.collation).toBe("utf8mb4_0900_bin");
    delete slug.collation;
    writeFileSync(path, JSON.stringify(snapshot, null, 2));
    stripped += 1;
  }
  expect(stripped).toBe(1);
}

describe.each(getConfiguredTestDialects())(
  "an earlier release's required slug made optional, from migrate:create to migrate (%s)",
  dialect => {
    beforeEach(async () => {
      instance = await boot(dialect);
      await migrateCreate(items(true), "create_items");
      const created = await migrate(items(true));
      expect(created.refused, created.said).toBe(false);
      await asAnEarlierReleaseLeftIt(dialect);
      await insert(dialect, [
        { id: "r1", slug: "about" },
        { id: "r2", slug: "café" },
      ]);
    });

    /** The slug as both roads must leave it. */
    const upgraded = {
      type: dialect === "mysql" ? "varchar(255)" : "text",
      nullable: true,
      collation: dialect === "mysql" ? "utf8mb4_0900_bin" : null,
    };

    it("straight after the release: asks no consent and keeps every value", async () => {
      const file = await migrateCreate(items(false), "upgrade");
      const run = await migrate(items(false));
      expect(run.refused, `${file}\n${run.said}`).toBe(false);
      expect(await slugColumn(dialect)).toEqual(upgraded);
      expect(await slugs(dialect)).toEqual({ r1: "about", r2: "café" });
    });

    it("after a development start applied the schema first: asks no consent, and a NULL it let in stays NULL", async () => {
      // The order a project upgraded and started in development meets: the
      // start applies the new schema, an entry is saved without a slug, and
      // only then are the migration written and run.
      await developmentStart(items(false));
      // The premise: the start left the slug as the upgrade will.
      expect(await slugColumn(dialect)).toEqual(upgraded);
      await insert(dialect, [{ id: "r3", slug: null }]);

      const file = await migrateCreate(items(false), "upgrade");
      const run = await migrate(items(false));
      expect(run.refused, `${file}\n${run.said}`).toBe(false);
      expect(run.said).not.toContain("DATA_LOSS_CONSENT_REQUIRED");
      expect(await slugColumn(dialect)).toEqual(upgraded);
      expect(await slugs(dialect)).toEqual({
        r1: "about",
        r2: "café",
        r3: null,
      });
    });

    it.runIf(dialect === "mysql")(
      "a file an earlier release wrote, restating NOT NULL over a NULL a development start let in: consent is asked for the NULLs, and given, nothing runs",
      async () => {
        await developmentStart(items(false));
        await insert(dialect, [{ id: "r3", slug: null }]);
        const file = await migrateCreate(items(false), "upgrade");

        // The collation step as 0.0.2-alpha.90 wrote it, the column's old NOT NULL restated, with
        // the checksum its snapshot recorded then.
        const sqlPath = join(dir, "migrations", file);
        const written = readFileSync(sqlPath, "utf8");
        const relaxed = `ALTER TABLE \`${TABLE}\` MODIFY COLUMN \`slug\` varchar(255) COLLATE utf8mb4_0900_bin;`;
        expect(written).toContain(relaxed);
        const earlier = written.replace(
          relaxed,
          relaxed.replace(";", " NOT NULL;")
        );
        writeFileSync(sqlPath, earlier);
        const snapshotPath = join(
          dir,
          "migrations",
          "meta",
          file.replace(/\.sql$/, ".snapshot.json")
        );
        const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
          migrationHash: string;
        };
        snapshot.migrationHash = computeMigrationHash(earlier);
        writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));

        // Named for what it puts at stake, the column's NULLs, and not as the column deleted.
        const unconsented = await migrate(items(false));
        expect(unconsented.refused, unconsented.said).toBe(true);
        expect(unconsented.said).toContain("DATA_LOSS_CONSENT_REQUIRED");
        expect(unconsented.said).toContain(
          `- column ${TABLE}.slug made NOT NULL`
        );

        // Given, the NULL row stops the run before any statement: no server blanks it.
        const consented = await migrate(items(false), `${TABLE}.slug`);
        expect(consented.refused, consented.said).toBe(true);
        expect(consented.said).toContain("REQUIRED_COLUMN_HAS_NULLS");
        expect(await slugColumn(dialect)).toEqual(upgraded);
        expect(await slugs(dialect)).toEqual({
          r1: "about",
          r2: "café",
          r3: null,
        });
      }
    );
  }
);
