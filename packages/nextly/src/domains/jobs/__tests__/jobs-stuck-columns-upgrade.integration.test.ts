/**
 * A Stuck job's four columns reach a database created before they existed,
 * on every dialect, and every job that database already holds keeps working.
 *
 * A fresh database proves nothing: the push that creates it always had the
 * columns. So each test builds Nextly's tables with the real `migrateCore`,
 * puts `nextly_jobs` back in the shape the earlier release left (without the
 * four columns, and holding a job queued then), and upgrades it through
 * `nextly migrate`, whose engine is `migrateCore`.
 *
 * It must add the columns, keep the earlier job with every value it had (its
 * row read whole before the upgrade, compared column by column after) and the
 * new columns NULL, plan nothing that drops or rewrites `nextly_jobs`, and a
 * second run must plan nothing at all. The earlier job then runs to done.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateCore } from "../../../cli/commands/migrate";
import { createLogger } from "../../../cli/utils/logger";
import { resolveRegistryNameFromCatalog } from "../../field-groups/storage/resolve-storage-names";
import { ensureSchemaEventsTable } from "../../schema/events/schema-events-ddl";
import { planCoreReconcile } from "../../schema/migrate/core-reconcile";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../schema/pipeline/__tests__/helpers/schema-lock-world";
import { JobRegistry, defineJob } from "../job-registry";
import { JobsRepository } from "../jobs-repository";
import { runJobs } from "../run-jobs";

const COLUMNS = [
  "error_fingerprint",
  "stuck_since",
  "alerted_fingerprint",
  "alerted_at",
] as const;
const logger = createLogger({ quiet: true });

/** Rows from a raw query, whichever shape the dialect's driver returns. */
function rowsOf(result: unknown): Record<string, unknown>[] {
  const list = Array.isArray(result)
    ? result
    : ((result as { rows?: unknown[] }).rows ?? []);
  const rows = Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
  return rows as Record<string, unknown>[];
}

/** The column names the database itself reports on `nextly_jobs`. */
async function liveColumns(adapter: DrizzleAdapter): Promise<string[]> {
  const sql =
    adapter.dialect === "postgresql"
      ? `SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'nextly_jobs'`
      : adapter.dialect === "mysql"
        ? `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'nextly_jobs'`
        : `SELECT name FROM pragma_table_info('nextly_jobs')`;
  return rowsOf(await adapter.executeQuery(sql))
    .map(row => String(row.name ?? row.NAME ?? row.COLUMN_NAME ?? ""))
    .sort();
}

/** What the core reconcile would run now, without running it. */
async function plannedStatements(adapter: DrizzleAdapter): Promise<string[]> {
  const plan = await planCoreReconcile({
    db: adapter.getDrizzle(),
    dialect: adapter.dialect,
    fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
  });
  return plan.statements;
}

/** A value of `now` for a timestamp column, as each dialect stores one. */
function nowIn(adapter: DrizzleAdapter): string {
  return adapter.dialect === "sqlite"
    ? "CAST(strftime('%s','now') AS INTEGER)"
    : "CURRENT_TIMESTAMP";
}

describe.each(LOCK_DIALECTS)(
  "a Stuck job's columns on an existing %s database",
  dialect => {
    let world: LockWorld;
    let adapter: DrizzleAdapter;
    let migrationsDir: string;

    /** `nextly migrate`'s engine, as the command hands it its deps. */
    function migrate() {
      return migrateCore({
        extensionSchema: undefined,
        dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir,
        logger,
        lockMode: "wait",
        lockWaitMs: 30_000,
        ensureLedger: () => ensureSchemaEventsTable(adapter),
      });
    }

    /** The earlier job's row, read raw. */
    async function earlierJob(): Promise<Record<string, unknown>> {
      const [row] = rowsOf(
        await adapter.executeQuery(
          `SELECT * FROM nextly_jobs WHERE id = 'job-queued-earlier'`
        )
      );
      return row;
    }

    beforeEach(async () => {
      world = await lockWorld(dialect, { fresh: true });
      adapter = await world.connect();
      migrationsDir = mkdtempSync(join(tmpdir(), "nextly-job-stuck-"));
      await migrate();
      // The control: a database the current release builds has the columns,
      // so "the upgrade added them" is a claim about what the removal undid.
      const fresh = await liveColumns(adapter);
      for (const column of COLUMNS) expect(fresh).toContain(column);
      for (const column of COLUMNS) {
        await adapter.executeQuery(
          dialect === "mysql"
            ? `ALTER TABLE nextly_jobs DROP COLUMN ${column}`
            : `ALTER TABLE "nextly_jobs" DROP COLUMN "${column}"`
        );
      }
      const earlier = await liveColumns(adapter);
      for (const column of COLUMNS) expect(earlier).not.toContain(column);

      // A job queued by the earlier release, waiting for its first attempt.
      await adapter.executeQuery(
        `INSERT INTO nextly_jobs (id, slug, state, attempt_count, last_error, created_at, updated_at)
         VALUES ('job-queued-earlier', 'test:earlier', 'pending', 0, NULL, ${nowIn(adapter)}, ${nowIn(adapter)})`
      );
    }, 120_000);

    afterEach(async () => {
      await adapter.disconnect();
      rmSync(migrationsDir, { recursive: true, force: true });
      await world.dispose();
    }, 60_000);

    it("plans the four columns, and nothing that drops or rewrites nextly_jobs", async () => {
      const planned = await plannedStatements(adapter);

      for (const column of COLUMNS) {
        expect(
          planned.some(s => s.includes(column) && /add/i.test(s)),
          `the upgrade adds nextly_jobs.${column}`
        ).toBe(true);
      }
      for (const statement of planned) {
        expect(statement).not.toMatch(/drop table|drop column/i);
      }
    }, 60_000);

    it("gains them through nextly migrate, keeping the earlier job as it was, and the job still runs", async () => {
      const before = await earlierJob();
      expect(before).toMatchObject({ slug: "test:earlier", state: "pending" });

      const result = await migrate();

      expect(result.coreChanged).toBe(true);
      const after = await liveColumns(adapter);
      for (const column of COLUMNS) expect(after).toContain(column);
      const upgraded = await earlierJob();
      const kept = Object.fromEntries(
        Object.entries(upgraded).filter(
          ([name]) => !(COLUMNS as readonly string[]).includes(name)
        )
      );
      expect(kept).toEqual(before);
      for (const column of COLUMNS) expect(upgraded[column] ?? null).toBeNull();
      expect(await plannedStatements(adapter)).toEqual([]);
      expect((await migrate()).coreChanged).toBe(false);

      // The job queued before the upgrade runs and finishes after it.
      const ran: string[] = [];
      const registry = new JobRegistry();
      registry.register(
        defineJob({
          slug: "test:earlier",
          handler: async (_input, context) => {
            ran.push(context.jobId);
          },
        })
      );
      const repository = new JobsRepository(adapter as never);
      const outcome = await runJobs({
        store: repository,
        registry,
        runAs: { findUser: async () => null, listRoleSlugs: async () => [] },
        contentApi: {} as never,
        failureAlerts: {
          failed: async () => {},
          earlierFailures: async () => [],
          finished: async () => {},
          cancelled: async () => {},
        },
      });
      expect(ran).toEqual(["job-queued-earlier"]);
      expect(outcome.done).toBe(1);
    }, 120_000);
  }
);
