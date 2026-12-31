/**
 * `nextly migrate:status` prints every time in UTC and says so, whatever time zone the machine it
 * runs on is in, and how long each applied migration took, from the ledger.
 *
 * What would separate a right listing from a wrong one: the same run listed on a laptop in Karachi
 * and on a server in UTC, which must read alike. So the process is put in a zone five hours ahead,
 * and the printed time, read as UTC, must fall inside the moments the migration ran between; a
 * local time, or one a driver read back in the machine's zone, is hours outside them.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { ensureSchemaEventsTable } from "../../../domains/schema/events/schema-events-ddl";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { migrateCore } from "../migrate";
import { runMigrateStatus } from "../migrate-status";
import { recordRollbackFailed } from "../plugin-module-rollback";

/** The configuration the loader hands the command: the migrations folder alone. */
const loaded = vi.hoisted(() => ({ migrationsDir: "" }));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: defineConfig({ db: { migrationsDir: loaded.migrationsDir } }),
    dependencies: [],
  }),
}));

const FILE = "20261127_000001_first.sql";
/** A printed time: to the second, as the listing shows it. */
const TIME = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;

/** What one listing printed: its table, and every other line. */
interface Listing {
  headers: string[];
  rows: string[][];
  lines: string[];
}

/** The instant a printed time names, read as UTC. */
function asUtc(printed: string): number {
  return Date.parse(`${printed.replace(" ", "T")}Z`);
}

describe.each(LOCK_DIALECTS)(
  "the times migrate:status prints (%s)",
  dialect => {
    const table = `msu_${randomBytes(3).toString("hex")}_first`;
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let migrationsDir: string;

    beforeEach(async () => {
      vi.stubEnv("TZ", "Asia/Karachi");
      world = await lockWorld(dialect, { fresh: true });
      adapter = await world.connect();
      migrationsDir = mkdtempSync(join(tmpdir(), "nextly-status-utc-"));
      loaded.migrationsDir = migrationsDir;
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv(
        "DATABASE_URL",
        dialect === "sqlite" ? `file:${world.url}` : world.url
      );
      _resetEnvCache();
    }, 120_000);

    afterEach(async () => {
      vi.unstubAllEnvs();
      _resetEnvCache();
      await adapter.disconnect();
      rmSync(migrationsDir, { recursive: true, force: true });
      await world.dispose();
    }, 60_000);

    const ledger = () =>
      new SchemaEventsRepository(adapter.getDrizzle(), dialect);

    /** Applies one migration, and says between which two moments, to the second, it ran. */
    async function applyOne(): Promise<{ from: number; to: number }> {
      writeFileSync(
        join(migrationsDir, FILE),
        `-- UP\nCREATE TABLE ${table} (id INTEGER PRIMARY KEY);\n\n-- DOWN\nDROP TABLE ${table};\n`,
        "utf8"
      );
      const from = Math.floor(Date.now() / 1000) * 1000;
      await migrateCore({
        extensionSchema: undefined,
        dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir,
        logger: createLogger({ quiet: true }),
        lockMode: "wait",
        lockWaitMs: 30_000,
        ensureLedger: () => ensureSchemaEventsTable(adapter),
      });
      return { from, to: Date.now() };
    }

    async function list(): Promise<Listing> {
      const listing: Listing = { headers: [], rows: [], lines: [] };
      const line = (message: unknown) => {
        listing.lines.push(String(message));
      };
      await runMigrateStatus({ cwd: migrationsDir }, {
        logger: {
          ...createLogger({ quiet: true }),
          info: line,
          warn: line,
          error: line,
          success: line,
          table: (headers: string[], rows: unknown[][]) => {
            listing.headers = headers;
            listing.rows = rows.map(row => row.map(String));
          },
        },
        options: {},
        cwd: migrationsDir,
      } as unknown as CommandContext);
      return listing;
    }

    it("a migration's time is in UTC, the column says so, and its duration is the ledger's", async () => {
      // The premise: this process reads local times five hours ahead.
      expect(new Date().getTimezoneOffset()).toBe(-300);
      const ran = await applyOne();

      const { headers, rows } = await list();

      expect(headers).toEqual([
        "Migration",
        "Status",
        "Applied At (UTC)",
        "Duration",
      ]);
      const row = rows.find(
        ([filename]) => filename === FILE.replace(/\.sql$/, "")
      );
      const printed = asUtc(row?.[2] ?? "");
      expect(printed).toBeGreaterThanOrEqual(ran.from);
      expect(printed).toBeLessThanOrEqual(ran.to);

      const recorded = (await ledger().listFileApplies()).find(
        event => event.filename === FILE
      )?.durationMs;
      expect(recorded).toEqual(expect.any(Number));
      expect(row?.[3]).toBe(`${recorded}ms`);
    });

    it("a failed rollback's time is in UTC, and says so", async () => {
      await applyOne();
      // Past the migration's own second: a rollback is listed only when it came after.
      await new Promise(resolve => setTimeout(resolve, 1_100));
      const from = Math.floor(Date.now() / 1000) * 1000;
      await recordRollbackFailed({
        repo: ledger(),
        filename: FILE,
        dialect,
        note: "its DOWN failed",
      });
      const to = Date.now();

      const said = (await list()).lines.find(text =>
        text.includes("a rollback failed at")
      );

      expect(said).toMatch(
        new RegExp(`a rollback failed at ${TIME.source} UTC`)
      );
      const printed = asUtc(TIME.exec(said ?? "")?.[0] ?? "");
      expect(printed).toBeGreaterThanOrEqual(from);
      expect(printed).toBeLessThanOrEqual(to);
    });
  }
);
