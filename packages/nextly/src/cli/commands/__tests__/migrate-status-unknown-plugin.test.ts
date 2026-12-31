/**
 * `nextly migrate:status --check --plugin <name>` with a name the configuration does not list.
 * With no ledger row of that name there is nothing to compare, so the check cannot say "in step":
 * it ends as could-not-tell (1), naming the plugin.
 *
 * What would separate a correct gate from a broken one: a misspelt name reads as a plugin that
 * ships no migrations and has applied none, so the gate exits 0 before a deploy that checked
 * nothing. The controls: a listed plugin that ships no migrations is in step (0), so the 1 is the
 * unlisted name's; a listed plugin whose module is not applied is out of step (2); and a plugin the
 * configuration no longer lists whose row the ledger still keeps is judged from that row (2), so
 * the 1 needs both the unlisted name and the empty ledger.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { getSchemaEventsDdl } from "../../../domains/schema/events/schema-events-ddl";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runMigrateStatus } from "../migrate-status";

/** One module with no statements: all `pluginModuleEntries` needs to list it. */
const noteModule = {
  name: "001_notes",
  schemaVersion: 1,
  checksum: "",
  dialects: {},
  snapshot: {},
  before: {},
};

/** The plugins the loaded configuration lists. */
const configuredPlugins = [
  { name: "plain", version: "1.0.0" },
  {
    name: "notes",
    version: "1.0.0",
    contributes: { schema: { migrations: [noteModule] } },
  },
];

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: {
      ...defineConfig({ db: { migrationsDir: "./migrations" } }),
      plugins: configuredPlugins,
    },
    dependencies: [],
  }),
}));

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-status-unknown-plugin-"));
  path = join(dir, "site.db");
  // An empty database, as one no migrate has run on yet: nothing applied.
  new Database(path).close();
  mkdirSync(join(dir, "migrations"));
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", `file:${path}`);
  _resetEnvCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
  rmSync(dir, { recursive: true, force: true });
});

/** Records `filename` applied in the ledger, as a run of an earlier configuration left it. */
function recordApplied(filename: string): void {
  const db = new Database(path);
  try {
    for (const statement of getSchemaEventsDdl("sqlite")) db.exec(statement);
    db.prepare(
      "INSERT INTO nextly_schema_events (id, event_type, status, source, filename, sha256, started_at) VALUES (?, 'file_apply', 'applied', 'cli', ?, '', ?)"
    ).run("row-1", filename, Date.now());
  } finally {
    db.close();
  }
}

/** `nextly migrate:status --plugin <plugin>`, with `--check` where asked. */
async function status(
  plugin: string,
  check: boolean
): Promise<{ code: number; said: string }> {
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
    await runMigrateStatus({ check, plugin, cwd: dir }, context);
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

const IN_STEP = "Every migration in the folder is applied here";

describe("migrate:status --check --plugin with a name the configuration does not list", () => {
  it("and no ledger row of it: exit 1, naming the plugin, never the in-step verdict", async () => {
    const ran = await status("notse", true);

    expect(ran.code).toBe(1);
    expect(ran.said).toContain('Plugin "notse" is not among the plugins');
    expect(ran.said).not.toContain(IN_STEP);
  });

  it("a listed plugin that ships no migrations is in step: exit 0 (the control)", async () => {
    const ran = await status("plain", true);

    expect(ran.code).toBe(0);
    expect(ran.said).toContain(IN_STEP);
  });

  it("a listed plugin whose module is not applied is out of step: exit 2", async () => {
    const ran = await status("notes", true);

    expect(ran.code).toBe(2);
    expect(ran.said).toContain("plugin:notes/001_notes: not applied here");
  });

  it("an unlisted plugin the ledger still records is judged from its row: exit 2", async () => {
    recordApplied("plugin:gone/001_old");

    const ran = await status("gone", true);

    expect(ran.code).toBe(2);
    expect(ran.said).toContain(
      "plugin:gone/001_old: applied here but missing from the folder"
    );
  });

  it("without --check the unlisted name lists nothing and ends 0, as before", async () => {
    const ran = await status("notse", false);

    expect(ran.code).toBe(0);
    expect(ran.said).not.toContain("is not among the plugins");
  });
});
