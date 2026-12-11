/**
 * `nextly migrate:status --check` with a migration file it cannot read: the file may be a
 * migration not applied here, so the check cannot say "in step". It ends as could-not-tell (1),
 * naming the file. The listing without `--check` leaves the file out, as it always has.
 *
 * What would separate a correct gate from a broken one: the unreadable file dropped from the
 * folder's list, so an empty database reads as "every migration applied" and the gate exits 0
 * before a deploy whose migrate then meets the file. The same file readable is the control: the
 * check reads it, finds it not applied, and exits 2, so the 1 is the unreadable file's.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { modeBitsDenyReads } from "../../../__tests__/helpers/unreadable-files";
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

const FILE = "20261203_000001_first.sql";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-status-unreadable-"));
  const path = join(dir, "site.db");
  // An empty database, as one no migrate has run on yet: nothing applied.
  new Database(path).close();
  mkdirSync(join(dir, "migrations"));
  writeFileSync(
    join(dir, "migrations", FILE),
    "-- Migration: 20261203_000001_first\n\n-- UP\nCREATE TABLE first (id INTEGER PRIMARY KEY);\n\n-- DOWN\nDROP TABLE first;\n"
  );
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${path}`);
  _resetEnvCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  // Readable again, so the folder can be removed.
  chmodSync(join(dir, "migrations", FILE), 0o644);
  rmSync(dir, { recursive: true, force: true });
});

/** `nextly migrate:status`, with `--check` where asked: its exit code and what it said. */
async function status(check: boolean): Promise<{ code: number; said: string }> {
  const said: string[] = [];
  const capture = (message: unknown) => {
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
      // The listing's rows, one line each, so a migration it lists is in what was said.
      table: (_headers: string[], rows: (string | number | boolean)[][]) => {
        for (const row of rows) said.push(row.map(String).join(" | "));
      },
    },
    options: {},
    cwd: dir,
  } as CommandContext;
  const printed = vi.spyOn(console, "error").mockImplementation(capture);
  const logged = vi.spyOn(console, "log").mockImplementation(capture);
  const exit = vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Error(`exit ${String(code)}`);
  });
  try {
    await runMigrateStatus({ check, cwd: dir }, context);
    return { code: Number(process.exitCode ?? 0), said: said.join("\n") };
  } catch (error) {
    const match = /^exit (\d+)$/.exec((error as Error).message);
    if (match) return { code: Number(match[1]), said: said.join("\n") };
    throw error;
  } finally {
    process.exitCode = undefined;
    exit.mockRestore();
    logged.mockRestore();
    printed.mockRestore();
  }
}

describe("a migration file migrate:status cannot read", () => {
  it("readable and not applied: --check exits 2, naming it (the control)", async () => {
    const ran = await status(true);

    expect(ran.code).toBe(2);
    expect(ran.said).toContain(
      `${FILE.replace(/\.sql$/, "")}: not applied here`
    );
  });

  // Where mode bits refuse no read (Windows, or root), the file cannot be made unreadable.
  it.skipIf(!modeBitsDenyReads)(
    "with --check: exit 1, naming the file, never the in-step verdict",
    async () => {
      chmodSync(join(dir, "migrations", FILE), 0o000);

      const ran = await status(true);

      expect(ran.code).toBe(1);
      // The read's own error, which names the file (`--json` says "Could not read the migration
      // file" with it).
      expect(ran.said).toContain(FILE);
      expect(ran.said).not.toContain(
        "Every migration in the folder is applied here"
      );
    }
  );

  it.skipIf(!modeBitsDenyReads)(
    "without --check: listed without it, as before",
    async () => {
      // The listing names a migration without `.sql`; readable, it lists this one (the control).
      const name = FILE.replace(/\.sql$/, "");
      expect((await status(false)).said).toContain(name);
      chmodSync(join(dir, "migrations", FILE), 0o000);

      const ran = await status(false);

      expect(ran.code).toBe(0);
      expect(ran.said).not.toContain(name);
    }
  );
});
