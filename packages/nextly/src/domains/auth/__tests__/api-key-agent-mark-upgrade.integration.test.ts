/**
 * The API key's agent mark reaches a database created before it existed, on
 * every dialect, and every key that database already holds stays an
 * ordinary key.
 *
 * A fresh database proves nothing: the push that creates it always had the
 * column. So each test builds Nextly's tables with the real `migrateCore`,
 * puts `api_keys` back in the shape the earlier release left (no mark, and a
 * key made then), and upgrades it the two ways an install upgrades: `nextly
 * migrate`, whose engine is `migrateCore`, and a development boot, which
 * hands `migrateCore` its own deps.
 *
 * Each must add the column, keep the earlier key with every value it had
 * (its row read whole before the upgrade, compared column by column after)
 * and the mark off, plan nothing that drops or rewrites `api_keys`, and a second
 * run must plan nothing at all.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateCore } from "../../../cli/commands/migrate";
import { createLogger } from "../../../cli/utils/logger";
import { migrateAtDevBoot } from "../../../init/boot-apply";
import { resolveRegistryNameFromCatalog } from "../../field-groups/storage/resolve-storage-names";
import { ensureSchemaEventsTable } from "../../schema/events/schema-events-ddl";
import { planCoreReconcile } from "../../schema/migrate/core-reconcile";
import { pluginMigrationArgs } from "../../schema/migrate/plugin/run-plugin-migrations";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../schema/pipeline/__tests__/helpers/schema-lock-world";

const COLUMN = "for_agent";
const logger = createLogger({ quiet: true });

/** Rows from a raw query, whichever shape the dialect's driver returns. */
function rowsOf(result: unknown): Record<string, unknown>[] {
  const list = Array.isArray(result)
    ? result
    : ((result as { rows?: unknown[] }).rows ?? []);
  const rows = Array.isArray(list[0]) ? (list[0] as unknown[]) : list;
  return rows as Record<string, unknown>[];
}

/** The column names the database itself reports on `api_keys`. */
async function liveColumns(adapter: DrizzleAdapter): Promise<string[]> {
  const sql =
    adapter.dialect === "postgresql"
      ? `SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'api_keys'`
      : adapter.dialect === "mysql"
        ? `SELECT column_name AS name FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'api_keys'`
        : `SELECT name FROM pragma_table_info('api_keys')`;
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
  "the API key's agent mark on an existing %s database",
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

    /** The development boot's migrate step, as the boot hands it its deps. */
    async function devBoot() {
      return migrateAtDevBoot({
        migrateCore,
        adapter,
        extensionSchema: undefined,
        pluginMigrations: await pluginMigrationArgs([]),
        migrationsDir,
        logger,
        label: "[test]",
      });
    }

    /** The earlier key's row, read raw. */
    async function earlierKey(): Promise<Record<string, unknown>> {
      const [row] = rowsOf(
        await adapter.executeQuery(
          `SELECT * FROM api_keys WHERE id = 'key-made-earlier'`
        )
      );
      return row;
    }

    /**
     * The earlier key after the upgrade: every column it held before, its
     * hash, prefix, access, maker, state and times among them, holding the
     * same value, and the new mark off.
     */
    async function expectKeptAndUnmarked(
      before: Record<string, unknown>
    ): Promise<void> {
      // The control: the row was read, with the values inserted.
      expect(before).toMatchObject({
        name: "Earlier key",
        key_hash: "a".repeat(64),
        key_prefix: "nx_live_earlier0",
        token_type: "full-access",
        user_id: "maker-earlier",
      });
      expect(Object.keys(before)).not.toContain(COLUMN);
      const { [COLUMN]: mark, ...kept } = await earlierKey();
      expect(kept).toEqual(before);
      expect(Boolean(mark)).toBe(false);
    }

    beforeEach(async () => {
      world = await lockWorld(dialect, { fresh: true });
      adapter = await world.connect();
      migrationsDir = mkdtempSync(join(tmpdir(), "nextly-key-mark-"));
      await migrate();
      // The control: a database the current release builds has the mark, so
      // "the upgrade added it" is a claim about what the removal undid.
      expect(await liveColumns(adapter)).toContain(COLUMN);
      await adapter.executeQuery(
        dialect === "mysql"
          ? `ALTER TABLE api_keys DROP COLUMN ${COLUMN}`
          : `ALTER TABLE "api_keys" DROP COLUMN "${COLUMN}"`
      );
      expect(await liveColumns(adapter)).not.toContain(COLUMN);

      const yes = dialect === "postgresql" ? "true" : "1";
      await adapter.executeQuery(
        `INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at)
         VALUES ('maker-earlier', 'maker@example.test', ${yes}, 0, ${nowIn(adapter)}, ${nowIn(adapter)})`
      );
      await adapter.executeQuery(
        `INSERT INTO api_keys (id, name, key_hash, key_prefix, token_type, user_id, is_active, created_at, updated_at)
         VALUES ('key-made-earlier', 'Earlier key', '${"a".repeat(64)}', 'nx_live_earlier0', 'full-access', 'maker-earlier', ${yes}, ${nowIn(adapter)}, ${nowIn(adapter)})`
      );
    }, 120_000);

    afterEach(async () => {
      await adapter.disconnect();
      rmSync(migrationsDir, { recursive: true, force: true });
      await world.dispose();
    }, 60_000);

    it("plans the column, and nothing that drops or rewrites api_keys", async () => {
      const planned = await plannedStatements(adapter);

      expect(
        planned.some(s => s.includes(COLUMN) && /add/i.test(s)),
        "the upgrade adds api_keys.for_agent"
      ).toBe(true);
      for (const statement of planned) {
        expect(statement).not.toMatch(/drop table|drop column/i);
      }
    }, 60_000);

    it("gains it through nextly migrate, keeping the earlier key as it was and unmarked", async () => {
      const before = await earlierKey();
      const result = await migrate();

      expect(result.coreChanged).toBe(true);
      expect(await liveColumns(adapter)).toContain(COLUMN);
      await expectKeptAndUnmarked(before);
      expect(await plannedStatements(adapter)).toEqual([]);
      expect((await migrate()).coreChanged).toBe(false);
    }, 120_000);

    it("gains it through a development boot, and a second boot plans nothing", async () => {
      const before = await earlierKey();
      await devBoot();

      expect(await liveColumns(adapter)).toContain(COLUMN);
      await expectKeptAndUnmarked(before);
      expect(await plannedStatements(adapter)).toEqual([]);
      expect((await devBoot()).coreChanged).toBe(false);
    }, 120_000);
  }
);
