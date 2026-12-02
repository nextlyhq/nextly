/**
 * `nextly migrate:status` only reads: pointed at a SQLite path where no database file is, it says
 * so and leaves the path as it found it, with no empty database created there.
 *
 * What would separate a correct command from a broken one: opening the path the way a run that
 * writes opens it, which creates the file, so the next `nextly migrate` meets an empty database it
 * did not make and a deploy check reads "nothing applied" from a database that was never there.
 * The run against a database that is there is the control: it shows the command reaches the open,
 * so the missing file is not left alone merely because the command stopped before it.
 *
 * On a database a migrate left in WAL mode, SQLite's own reader files (`-wal`, `-shm`) may appear
 * beside it, as they do for any reader; nothing else may. The database file stays byte for byte
 * what it was, and the WAL file holds no frame, so the database's content is unchanged.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrateStatus } from "../migrate-status";

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: defineConfig({ db: { migrationsDir: "./migrations" } }),
    dependencies: [],
  }),
}));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-status-no-file-"));
  vi.stubEnv("DB_DIALECT", "sqlite");
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** `nextly migrate:status` over the SQLite file at `path`: its exit code, if it exited, and what it said. */
async function status(
  path: string
): Promise<{ code: number | undefined; said: string }> {
  vi.stubEnv("DATABASE_URL", `file:${path}`);
  _resetEnvCache();
  const said: string[] = [];
  const capture = (message: string) => {
    said.push(String(message));
  };
  const context = {
    logger: {
      ...createLogger({ quiet: true }),
      error: capture,
      info: capture,
      success: capture,
      warn: capture,
      item: capture,
      keyValue: (key: string, value: unknown) => {
        said.push(`${key}: ${String(value)}`);
      },
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  const printed = vi.spyOn(console, "error").mockImplementation(message => {
    said.push(String(message));
  });
  const logged = vi.spyOn(console, "log").mockImplementation(message => {
    said.push(String(message));
  });
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await runMigrateStatus({ cwd: dir }, context);
    return { code: undefined, said: said.join("\n") };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said: said.join("\n") };
    throw error;
  } finally {
    exit.mockRestore();
    logged.mockRestore();
    printed.mockRestore();
  }
}

describe("migrate:status over a SQLite path", () => {
  it("reads a database that is there (the control)", async () => {
    const path = join(dir, "there.db");
    // An empty database, as one no migrate has run on yet.
    new Database(path).close();
    expect(existsSync(path)).toBe(true);

    const ran = await status(path);

    expect(ran.code).toBeUndefined();
    expect(ran.said).toContain("SQLite");
  });

  it("a database in WAL mode keeps its content, with only SQLite's reader files beside it", async () => {
    const path = join(dir, "wal.db");
    // As `nextly migrate` leaves one: WAL mode is kept in the file, and the last connection to
    // close folds the WAL back in and removes the two files beside it.
    const db = new Database(path);
    db.pragma("journal_mode = WAL");
    db.exec("CREATE TABLE kept (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO kept (id) VALUES (1)");
    db.close();
    const beside = () =>
      readdirSync(dir)
        .filter(name => name.startsWith("wal.db"))
        .sort();
    expect(beside()).toEqual(["wal.db"]);
    const before = readFileSync(path);

    const ran = await status(path);

    expect(ran.code).toBeUndefined();
    expect(ran.said).toContain("SQLite");
    // Only SQLite's own reader files may have appeared.
    expect(
      beside().filter(name => !["wal.db-wal", "wal.db-shm"].includes(name))
    ).toEqual(["wal.db"]);
    expect(readFileSync(path).equals(before)).toBe(true);
    // A WAL file past its 32-byte header holds frames: a write not yet folded into the database.
    const wal = join(dir, "wal.db-wal");
    if (existsSync(wal)) expect(statSync(wal).size).toBeLessThanOrEqual(32);
  });

  it("a SQLite path that does not exist still does not", async () => {
    const path = join(dir, "missing.db");

    const ran = await status(path);

    expect(existsSync(path)).toBe(false);
    // Could not run, naming the path it found nothing at: not an empty history read as "nothing
    // applied".
    expect(ran.code).toBe(1);
    expect(ran.said).toContain(path);
  });
});
