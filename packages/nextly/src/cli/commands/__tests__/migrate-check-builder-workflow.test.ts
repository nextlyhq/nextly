/**
 * `migrate:check` and the review workflow a Schema Builder collection names in the definition
 * file.
 *
 * - A workflow the site does not define, or a collection that would not keep drafts, is a warning
 *   naming the collection, the file and the workflow, and the check still passes (exit 0): a
 *   deploy would start the collection with no workflow, which the developer should know before
 *   deleting a workflow from code.
 * - A workflow the site defines is no warning (the control).
 * - A workflow chosen or changed with nothing else is a settings change: the check fails until a
 *   migration records it, and the migration `migrate:create` writes sets the registry row's
 *   `workflow`, so the choice reaches a deployed database through `nextly migrate`.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrateCheck } from "../migrate-check";
import { runMigrateCreate } from "../migrate-create";

const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
// `../program` imports every command; the commands under test are handed their context here.
vi.mock("../../program", () => ({
  createContext: () => ({
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      success: () => {},
    },
  }),
}));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

let dir: string;
let previousDialect: string | undefined;
let previousUrl: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-check-workflow-"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  // Neither command connects; each needs only the dialect.
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = `file:${join(dir, "unused.db")}`;
  _resetEnvCache();
});

afterEach(() => {
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** Run a command; its exit code, if any, and every line it said, warnings included. */
async function run(
  command: (context: CommandContext) => Promise<void>
): Promise<{ code: number | undefined; said: string[] }> {
  loaded.config = defineConfig({ db: { migrationsDir: "./migrations" } });
  const said: string[] = [];
  const capture = (message: string) => {
    said.push(message);
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      error: capture,
      info: capture,
      success: capture,
      warn: capture,
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  const printed = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await command(context);
    return { code: undefined, said };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said };
    throw error;
  } finally {
    exit.mockRestore();
    printed.mockRestore();
  }
}

/** The definition file with one Builder collection, `extra` its settings. */
async function definition(extra: Record<string, unknown>): Promise<void> {
  await writeFile(
    join(dir, "ui-schema.json"),
    JSON.stringify({
      version: 1,
      collections: [
        {
          slug: "news",
          labels: { singular: "News item", plural: "News" },
          fields: [{ name: "headline", type: "text" }],
          ...extra,
        },
      ],
    })
  );
}

const create = () =>
  run(context => {
    setNonInteractive(true);
    return runMigrateCreate("create", { cwd: dir }, context).finally(() =>
      setNonInteractive(false)
    );
  });
const check = () => run(context => runMigrateCheck({ cwd: dir }, context));

/** Every statement the migrations folder holds. */
async function migrationsSql(): Promise<string> {
  const folder = join(dir, "migrations");
  const files = readdirSync(folder).filter(name => name.endsWith(".sql"));
  return (
    await Promise.all(files.map(name => readFile(join(folder, name), "utf-8")))
  ).join("\n");
}

describe("migrate:check and a Builder collection's workflow", () => {
  it("warns of a workflow the site does not define, naming the collection, the file and the workflow, and passes", async () => {
    await definition({ status: true, versions: true, workflow: "legal" });
    expect((await create()).code).toBeUndefined();

    const { code, said } = await check();

    expect(code).toBeUndefined();
    expect(said).toContainEqual(
      expect.stringContaining(
        "Collection `news` names the workflow `legal` in ./ui-schema.json, which cannot be used: the site defines no workflow named `legal`"
      )
    );
  });

  it("warns of a collection that would not keep drafts, in the Schema Builder's words", async () => {
    await definition({ status: false, versions: true, workflow: "review" });
    expect((await create()).code).toBeUndefined();

    const { code, said } = await check();

    expect(code).toBeUndefined();
    expect(said).toContainEqual(
      expect.stringContaining(
        "turn on Status and Version history for this collection in the Schema Builder"
      )
    );
  });

  it("says nothing of a workflow the site can give it", async () => {
    await definition({ status: true, versions: true, workflow: "review" });
    expect((await create()).code).toBeUndefined();

    const { code, said } = await check();

    expect(code).toBeUndefined();
    expect(said.join("\n")).not.toContain("names the workflow");
  });

  it("asks for a migration when only the workflow changed, and that migration sets it on the row", async () => {
    await definition({ status: true, versions: true });
    expect((await create()).code).toBeUndefined();
    expect(await migrationsSql()).not.toContain("'review'");

    await definition({ status: true, versions: true, workflow: "review" });
    const before = await check();
    expect(before.code).toBe(1);
    expect(before.said.join("\n")).toContain("news: workflow");

    expect((await create()).code).toBeUndefined();
    const sql = await migrationsSql();
    expect(sql).toMatch(/"workflow"[^;]*'review'/);
    expect((await check()).code).toBeUndefined();
  });
});
