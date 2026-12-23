/**
 * A site made before a collection with Draft/Published kept its required
 * fields' columns nullable, brought up to date by the schema plan itself:
 * `nextly migrate:create` writes the change and `nextly migrate` applies it,
 * on every configured dialect.
 *
 * The earlier release is stood in for by the one mapping it differed in: the
 * column a required field of a collection with drafts gets
 * (`asDraftRowColumnField`), which then kept `required` on the column. The
 * first migration is written and applied with it, and rows are stored. Then
 * the current mapping plans the change, and:
 *
 * - the required columns of the collection with drafts accept NULL;
 * - every stored row of both collections reads the same as before;
 * - the collection without drafts is not touched: its required column is
 *   still NOT NULL, and the migration names no statement for its table.
 *
 * The commands are driven as `migrate-create-required-field.integration.test.ts`
 * drives them, against a project directory and a database of the test's own.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, number, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { toCliError } from "../../../cli/errors/from-thrown";
import { formatCliError } from "../../../cli/errors/render";
import type { CommandContext } from "../../../cli/program";
import { createLogger } from "../../../cli/utils/logger";
import { runMigrate } from "../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../cli/commands/migrate-create";

/** The config the commands load, and whether the earlier mapping stands. */
const state = vi.hoisted(() => ({
  config: undefined as unknown,
  earlierRelease: false,
}));
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({ config: state.config, dependencies: [] }),
}));
// The earlier release kept `required` on the column of every collection.
vi.mock(
  "../../schema/services/field-column-descriptor",
  async importOriginal => {
    const actual =
      await importOriginal<
        typeof import("../../schema/services/field-column-descriptor")
      >();
    return {
      ...actual,
      asDraftRowColumnField: <F extends { required?: boolean }>(
        field: F,
        keepsDrafts: boolean
      ): F =>
        state.earlierRelease
          ? field
          : actual.asDraftRowColumnField(field, keepsDrafts),
    };
  }
);

const DRAFTS = "dc_guides";
const NO_DRAFTS = "dc_handbooks";

let dir: string;
let instance: TestNextly | undefined;
let previousDialect: string | undefined;
let previousUrl: string | undefined;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-draft-columns-"));
  mkdirSync(join(dir, "migrations"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12, 0, 0, 0)));
});

afterEach(async () => {
  vi.useRealTimers();
  state.earlierRelease = false;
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
 * entity of its own: the tables come from migrations. SQLite runs on a file in
 * the test's directory, which the commands' own connection can reach.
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

/** Run `fn`, turning `process.exit` into its code. */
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

/** `nextly migrate:create --name=<name> --non-interactive`: the file it wrote. */
async function migrateCreate(name: string): Promise<string> {
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 12, 0, 0, clock)));
  const { context, said } = command();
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
  const file = readdirSync(join(dir, "migrations")).find(f =>
    f.endsWith(`_${name}.sql`)
  );
  expect(file, `no migration named ${name}\n${said.join("\n")}`).toBeDefined();
  return file!;
}

/** `nextly migrate --non-interactive`, which must apply every pending file. */
async function migrate(): Promise<void> {
  const { context, said } = command();
  setNonInteractive(true);
  try {
    await runMigrate({ cwd: dir, throwOnFailure: true }, context);
  } catch (error) {
    said.push(formatCliError(toCliError(error)));
    expect.fail(said.join("\n"));
  } finally {
    setNonInteractive(false);
  }
}

const q = (dialect: TestDialect, name: string): string =>
  dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

/** Every stored row of `table`, by id, as the database returns them. */
async function rowsOf(dialect: TestDialect, table: string): Promise<unknown[]> {
  return (await instance!.adapter.executeQuery(
    `SELECT * FROM ${q(dialect, table)} ORDER BY ${q(dialect, "id")}`
  )) as unknown[];
}

/** Whether `column` of `table` accepts NULL, as the database reports it. */
async function acceptsNull(
  dialect: TestDialect,
  table: string,
  column: string
): Promise<boolean> {
  if (dialect === "sqlite") {
    const rows = (await instance!.adapter.executeQuery(
      `PRAGMA table_info("${table}")`
    )) as Array<{ name: string; notnull: number }>;
    const found = rows.find(row => row.name === column);
    expect(found, `${table}.${column}`).toBeDefined();
    return found!.notnull === 0;
  }
  const rows = (await instance!.adapter.executeQuery(
    dialect === "mysql"
      ? `SELECT IS_NULLABLE AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '${table}' AND column_name = '${column}'`
      : `SELECT is_nullable AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}' AND column_name = '${column}'`
  )) as Array<{ n: string }>;
  expect(rows, `${table}.${column}`).toHaveLength(1);
  return rows[0].n === "YES";
}

const config = defineConfig({
  collections: [
    defineCollection({
      slug: "guides",
      status: true,
      fields: [
        text({ name: "title" }),
        text({ name: "summary", required: true }),
        number({ name: "rating", required: true }),
      ],
    }),
    defineCollection({
      slug: "handbooks",
      fields: [
        text({ name: "title" }),
        text({ name: "summary", required: true }),
        number({ name: "rating", required: true }),
      ],
    }),
  ],
  db: { migrationsDir: "./migrations" },
});

describe.each(getConfiguredTestDialects())(
  "required columns of a collection with drafts, brought up to date (%s)",
  dialect => {
    it("accept NULL after the plan, every stored row reads the same, and a collection without drafts is untouched", async () => {
      instance = await boot(dialect);
      state.config = config;

      // The earlier release: required columns NOT NULL in both collections.
      state.earlierRelease = true;
      await migrateCreate("create_tables");
      await migrate();
      state.earlierRelease = false;
      for (const table of [DRAFTS, NO_DRAFTS]) {
        expect(await acceptsNull(dialect, table, "summary")).toBe(false);
        expect(await acceptsNull(dialect, table, "rating")).toBe(false);
      }

      // Entries saved under it.
      const insert = (table: string, columns: string[], values: string) =>
        instance!.adapter.executeQuery(
          `INSERT INTO ${q(dialect, table)} (${columns
            .map(c => q(dialect, c))
            .join(", ")}) VALUES ${values}`
        );
      await insert(
        DRAFTS,
        ["id", "slug", "title", "summary", "rating", "status"],
        "('g1', 'g1', 'Live', 'one', 1, 'published'), ('g2', 'g2', 'Draft', 'two', 2, 'draft')"
      );
      await insert(
        NO_DRAFTS,
        ["id", "slug", "title", "summary", "rating"],
        "('h1', 'h1', 'Kept', 'three', 3)"
      );
      const before = {
        drafts: await rowsOf(dialect, DRAFTS),
        noDrafts: await rowsOf(dialect, NO_DRAFTS),
      };
      expect(before.drafts).toHaveLength(2);
      expect(before.noDrafts).toHaveLength(1);

      // The current mapping: the plan writes the change, and it applies.
      const file = await migrateCreate("draft_columns");
      const sql = readFileSync(join(dir, "migrations", file), "utf8");
      expect(sql).toContain(DRAFTS);
      expect(sql).not.toContain(NO_DRAFTS);
      await migrate();

      expect(await acceptsNull(dialect, DRAFTS, "summary")).toBe(true);
      expect(await acceptsNull(dialect, DRAFTS, "rating")).toBe(true);
      expect(await acceptsNull(dialect, NO_DRAFTS, "summary")).toBe(false);
      expect(await acceptsNull(dialect, NO_DRAFTS, "rating")).toBe(false);
      expect(await rowsOf(dialect, DRAFTS)).toEqual(before.drafts);
      expect(await rowsOf(dialect, NO_DRAFTS)).toEqual(before.noDrafts);
    });
  }
);
