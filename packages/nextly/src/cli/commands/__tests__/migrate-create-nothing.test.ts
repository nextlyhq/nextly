/**
 * `migrate:create` with no pending schema changes says so, writes nothing and
 * exits 0, and its `--help` says that before a script relies on it.
 *
 * The run is driven over the command itself, twice over one config: the first
 * run writes a migration, which is the control that this instrument sees a
 * write at all; the second finds nothing to capture. Every file under the
 * migrations folder, snapshots and companion files included, is compared
 * before and after the second run, so a run that wrote a snapshot or a stray
 * companion file without a migration is caught too.
 *
 * Here too, as the one file that drives the command: a blank migration's file
 * is named in the one style every migration file is (`file-names.test.ts`),
 * whatever name it is given.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { _resetEnvCache } from "../../../shared/lib/env";
import { addExitCodesHelp } from "../../exit-codes";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrateCreate } from "../migrate-create";
import { registerMigrateCreateCommand } from "../migrate-create.command";

const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
// `../program` imports every command, `migrate` with its whole graph among
// them; the run under test is handed its context, and the help is read from
// the command's own declaration.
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
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-nothing-to-capture-"));
  previousDialect = process.env.DB_DIALECT;
  previousUrl = process.env.DATABASE_URL;
  // `migrate:create` needs only the dialect; it never connects.
  process.env.DB_DIALECT = "sqlite";
  process.env.DATABASE_URL = `file:${join(dir, "unused.db")}`;
  _resetEnvCache();
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  if (previousDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = previousDialect;
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** What one run said, and the code it exited with, if any. */
interface Run {
  exit: number | undefined;
  said: string[];
}

/** `migrate:create <name>` over `config` with `options`, as `--non-interactive` runs it. */
async function migrateCreate(
  config: unknown,
  name = "change",
  options: { blank?: boolean } = {}
): Promise<Run> {
  loaded.config = config;
  // A clock a millisecond on per run, so no two runs share a file's timestamp.
  clock += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 9, 28, 12, 0, 0, clock)));
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  const logger = createLogger({ quiet: true });
  const said: string[] = [];
  for (const level of ["info", "warn", "success"] as const) {
    vi.spyOn(logger, level).mockImplementation((message: string) => {
      said.push(message);
    });
  }
  const context = { logger, options: {}, cwd: dir } as CommandContext;
  setNonInteractive(true);
  try {
    await runMigrateCreate(name, { cwd: dir, ...options }, context);
    return { exit: undefined, said };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { exit: Number(match[1]), said };
    throw error;
  } finally {
    setNonInteractive(false);
    exit.mockRestore();
  }
}

/** Every file under the migrations folder, by its path there, with its contents. */
function migrationsOnDisk(): Record<string, string> {
  const root = join(dir, "migrations");
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return files;
}

const project = defineConfig({
  collections: [
    defineCollection({ slug: "posts", fields: [text({ name: "headline" })] }),
  ],
  db: { migrationsDir: "./migrations" },
});

describe("migrate:create with no pending schema changes", () => {
  it("exits 0 and writes nothing", async () => {
    // The control: the first run captures the collection, so a write is seen.
    expect((await migrateCreate(project)).exit).toBeUndefined();
    const written = migrationsOnDisk();
    expect(
      Object.keys(written).filter(path => path.endsWith(".sql"))
    ).toHaveLength(1);
    expect(
      Object.keys(written).filter(path => path.endsWith(".snapshot.json"))
    ).toHaveLength(1);

    const again = await migrateCreate(project);
    expect(again.exit).toBe(0);
    expect(migrationsOnDisk()).toEqual(written);
    // It says so, rather than ending silent.
    expect(again.said).toContain(
      "No changes detected. Your config matches the latest snapshot."
    );
  });

  it("--help says so", () => {
    // The declaration as the program registers it, ended with its exit codes
    // as the program ends it.
    const program = new Command("nextly");
    registerMigrateCreateCommand(program);
    addExitCodesHelp(program);
    const command = program.commands.find(
      each => each.name() === "migrate:create"
    );
    expect(command).toBeDefined();
    let printed = "";
    command?.configureOutput({
      writeOut: text => {
        printed += text;
      },
      writeErr: text => {
        printed += text;
      },
    });
    command?.outputHelp();

    // Said once, before the exit codes, which end every command's help.
    const sentence =
      "With no pending schema changes it says so, writes nothing and exits 0.";
    expect(printed.split(sentence)).toHaveLength(2);
    expect(printed.indexOf(sentence)).toBeLessThan(
      printed.indexOf("Exit codes:")
    );
  });
});

describe("a blank migration's file", () => {
  it("is named in the one style, whatever name it is given", async () => {
    const run = await migrateCreate(project, "Seed Site-Settings", {
      blank: true,
    });
    expect(run.exit).toBeUndefined();
    // The clock above: 2026-10-28 12:00:00 UTC and this run's millisecond.
    const stamp = `20261028_120000_${String(clock).padStart(3, "0")}`;
    expect(Object.keys(migrationsOnDisk())).toEqual([
      `${stamp}_seed_site_settings.sql`,
    ]);
  });
});
