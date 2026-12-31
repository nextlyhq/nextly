/**
 * A start whose retention windows differ from the ones the site last started
 * with writes one security row naming the windows before and after, and a
 * start with the same windows writes none, on every configured dialect.
 *
 * The windows are the ones the retention pass deletes on, set only in
 * configuration, so a shorter one arrives with a deploy and the first start
 * running it is where it is recorded. Each case migrates a database as a
 * deployment leaves it, then starts Nextly in production through a real entry
 * point, as the site's first start is tested (`site-first-start-on-every-
 * boot`): `getNextly`, and a request to route handlers given the
 * configuration. Rows are read on a connection of their own.
 *
 * Several instances starting at once with a new window write one row: two
 * checks are held until both have read the old windows, then both try to
 * record the new ones.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { getDialectTables } from "../../../database/index";
import { shutdownServices } from "../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import {
  resetDispatcherForTests,
  setHandlerConfig,
} from "../../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../../routeHandler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import type { NextlyConfig } from "../../../shared/types/config";
import { MetaService } from "../../meta/services/meta-service";
import { buildAuditLogWriter } from "../audit-log-writer";
import { resolveAuditRetentionConfig } from "../retention-config";
import {
  checkTransaction,
  RETENTION_WINDOWS_META_KEY,
  recordRetentionWindowChange,
  type RetentionWindowCheckDeps,
  type RetentionWindowOutcome,
} from "../retention-window-check";

const DAY = 24 * 60 * 60 * 1000;

const POSTS = defineCollection({
  slug: "rcr_posts",
  fields: [text({ name: "title" })],
  access: { read: () => true },
});

/** How a boot is begun. */
const ENTRIES = [
  "getNextly",
  "a request to route handlers given the configuration",
] as const;
type Entry = (typeof ENTRIES)[number];

/** The `audit.retention` a start is configured with. */
type Retention = NonNullable<NextlyConfig["audit"]>["retention"];

/** The Drizzle read the rows are taken with. */
interface SelectDb {
  select(): {
    from(table: unknown): {
      where(condition: unknown): Promise<Record<string, unknown>[]>;
    };
  };
}

/** One retention-change row, as read back. */
interface ChangeRow {
  actorKind: string | null;
  actorUserId: string | null;
  metadata: Record<string, unknown>;
}

describe.each(getConfiguredTestDialects())(
  "a retention window change at start (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;

    const adapterFor = (): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-rcr-"));
        url = `file:${join(dir, "start.db")}`;
        drop = async () => rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_rcr");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
    });

    /** Migrate the database as a deployment leaves it. */
    async function migrated(): Promise<void> {
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor();
      await createTestNextly({ adapter: setup as never, collections: [POSTS] });
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
    }

    /** One production boot with `retention`, begun as `entry` says. */
    async function boot(entry: Entry, retention?: Retention): Promise<void> {
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      // `defineConfig` validates and sanitizes, as an app's own config file
      // is; sanitizing its result again would resolve the windows a second
      // time from a config that no longer carries `audit`.
      const config = defineConfig({
        collections: [POSTS],
        ...(retention === undefined ? {} : { audit: { retention } }),
      });
      try {
        if (entry === "getNextly") {
          await getNextly({ config: config as never });
        } else {
          setHandlerConfig(config as never);
          const path = ["collections", "rcr_posts", "entries"];
          await createDynamicHandlers().GET(
            new Request(`http://localhost/api/${path.join("/")}`),
            { params: Promise.resolve({ params: path }) }
          );
        }
        await startSettled();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
      }
    }

    /** What the database holds: the recorded windows and the change rows. */
    async function stored(): Promise<{
      windows: unknown;
      rows: ChangeRow[];
    }> {
      const reader = await adapterFor();
      try {
        const entry = await new MetaService(reader, consoleLogger).getEntry(
          RETENTION_WINDOWS_META_KEY
        );
        const { auditLog } = getDialectTables(dialect);
        const db = reader.getDrizzle() as unknown as SelectDb;
        const rows = await db
          .select()
          .from(auditLog)
          .where(eq(auditLog.kind, "audit-retention-changed"));
        return {
          windows: entry.present ? entry.value : undefined,
          rows: rows.map(row => ({
            actorKind: row.actorKind == null ? null : String(row.actorKind),
            actorUserId:
              row.actorUserId == null ? null : String(row.actorUserId),
            metadata:
              typeof row.metadata === "string"
                ? (JSON.parse(row.metadata) as Record<string, unknown>)
                : (row.metadata as Record<string, unknown>),
          })),
        };
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    it.each(ENTRIES)(
      "records a changed window once, and nothing for the same one, begun by %s",
      async entry => {
        await migrated();
        // The control: nothing recorded before the boots under test.
        expect(await stored()).toEqual({ windows: undefined, rows: [] });

        // A first start on the defaults records them and writes no row.
        await boot(entry);
        expect(await stored()).toEqual({
          windows: { activity: 90, auth: 180, agentReads: 30 },
          rows: [],
        });

        // The same windows again: nothing.
        await boot(entry);
        expect((await stored()).rows).toEqual([]);

        // A shorter activity window, and the security log kept forever.
        const changed: Retention = {
          activityMaxAgeMs: 30 * DAY,
          authMaxAgeMs: false,
        };
        await boot(entry, changed);
        const after = await stored();
        expect(after.windows).toEqual({
          activity: 30,
          auth: "forever",
          agentReads: 30,
        });
        expect(after.rows).toEqual([
          {
            actorKind: "system",
            actorUserId: null,
            metadata: {
              activityBefore: 90,
              activityAfter: 30,
              authBefore: 180,
              authAfter: "forever",
              agentReadsBefore: 30,
              agentReadsAfter: 30,
            },
          },
        ]);

        // Started again with it: still the one row.
        await boot(entry, changed);
        expect((await stored()).rows).toHaveLength(1);
      },
      300_000
    );

    it("records a site's first custom window once, with nothing before it", async () => {
      await migrated();
      await boot("getNextly", { activityMaxAgeMs: 45 * DAY });
      expect((await stored()).rows).toEqual([
        {
          actorKind: "system",
          actorUserId: null,
          metadata: { activityAfter: 45, authAfter: 180, agentReadsAfter: 30 },
        },
      ]);
    }, 300_000);

    it("leaves neither the record nor the row when the start fails after writing them", async () => {
      await migrated();
      await boot("getNextly");
      const before = await stored();
      const adapter = await adapterFor();
      try {
        const writer = buildAuditLogWriter(name =>
          name === "adapter" ? adapter : undefined
        );
        await expect(
          recordRetentionWindowChange(
            {
              meta: new MetaService(adapter, consoleLogger),
              transaction: checkTransaction(adapter),
              // The row is written in the check's transaction, then the
              // start fails before that transaction ends.
              audit: {
                write: async (event, options) => {
                  await writer.write(event, options);
                  throw new Error("the start failed");
                },
              },
            },
            resolveAuditRetentionConfig({ activityMaxAgeMs: 12 * DAY })
          )
        ).rejects.toThrow("the start failed");
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
      // One transaction held both, so the failure took both back.
      expect(await stored()).toEqual(before);
    }, 300_000);

    it("writes the row at a later start when the log could not store it", async () => {
      await migrated();
      await boot("getNextly");
      const before = await stored();
      const adapter = await adapterFor();
      const check = () =>
        recordRetentionWindowChange(
          {
            meta: new MetaService(adapter, consoleLogger),
            transaction: checkTransaction(adapter),
            audit: buildAuditLogWriter(name =>
              name === "adapter" ? adapter : undefined
            ),
          },
          resolveAuditRetentionConfig({ activityMaxAgeMs: 14 * DAY })
        );
      try {
        // The security log out of reach, as a database behind the code or a
        // lock that timed out leaves it: the row's insert fails.
        await adapter.executeQuery(
          "ALTER TABLE audit_log RENAME TO rcr_audit_log_away"
        );
        let failed = false;
        try {
          await check();
        } catch {
          failed = true;
        }
        await adapter.executeQuery(
          "ALTER TABLE rcr_audit_log_away RENAME TO audit_log"
        );
        // The check failed, and took its record of the windows with it.
        expect(failed).toBe(true);
        expect(await stored()).toEqual(before);

        // So the next start finds the windows still changed, and records them.
        expect(await check()).toBe("recorded");
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
      expect(
        (await stored()).rows.map(row => row.metadata.activityAfter)
      ).toEqual([14]);
    }, 300_000);

    /**
     * Two instances starting at once with `activities` as their activity
     * windows, in days, each held after its first read until both have read,
     * so both decide from the same record before either moves it. Answers
     * what each start found and what the database then holds.
     */
    async function startTogether(activities: readonly [number, number]) {
      await migrated();
      await boot("getNextly");
      // Two instances: a connection each, as two processes starting have.
      const instances = [await adapterFor(), await adapterFor()];
      let arrived = 0;
      try {
        let release: () => void = () => undefined;
        const bothRead = new Promise<void>(resolve => {
          release = resolve;
        });
        const deps = (adapter: DrizzleAdapter): RetentionWindowCheckDeps => {
          const meta = new MetaService(adapter, consoleLogger);
          let first = true;
          return {
            meta: {
              getEntry: async <T>(
                key: string,
                executor?: unknown,
                options?: { lock?: boolean }
              ) => {
                const entry = await meta.getEntry<T>(key, executor, options);
                if (first) {
                  first = false;
                  arrived += 1;
                  if (arrived === 2) release();
                  await Promise.race([
                    bothRead,
                    new Promise(resolve => setTimeout(resolve, 10_000)),
                  ]);
                }
                return entry;
              },
              insertIfAbsent: (key, value, executor) =>
                meta.insertIfAbsent(key, value, executor),
              compareAndSet: (key, expected, next, executor) =>
                meta.compareAndSet(key, expected, next, executor),
            },
            transaction: checkTransaction(adapter),
            // The writer resolves its adapter by name; nothing else is
            // registered, so the retention pass it offers has nothing to run.
            audit: buildAuditLogWriter(name =>
              name === "adapter" ? adapter : undefined
            ),
          };
        };
        const outcomes: RetentionWindowOutcome[] = await Promise.all(
          instances.map((adapter, index) =>
            recordRetentionWindowChange(
              deps(adapter),
              resolveAuditRetentionConfig({
                activityMaxAgeMs: activities[index] * DAY,
              })
            )
          )
        );
        return { outcomes, arrived, ...(await stored()) };
      } finally {
        for (const adapter of instances) {
          await adapter.disconnect().catch(() => undefined);
        }
      }
    }

    // Two starts at once need two connections, which SQLite's one writer
    // never has: its transactions take turns.
    it.skipIf(dialect === "sqlite")(
      "writes one row when two starts record the same new window at once",
      async () => {
        const { outcomes, arrived, rows } = await startTogether([10, 10]);
        // Both read the old windows: the barrier opened, not the timeout.
        expect(arrived).toBe(2);
        expect([...outcomes].sort()).toEqual(["recorded", "taken"]);
        expect(rows.map(row => row.metadata.activityAfter)).toEqual([10]);
      },
      300_000
    );

    it.skipIf(dialect === "sqlite")(
      "records both changes when two starts record different windows at once",
      async () => {
        // Overlapping deploys with different configurations: neither start
        // may prune with windows no row describes.
        const { outcomes, arrived, rows, windows } = await startTogether([
          7, 60,
        ]);
        expect(arrived).toBe(2);
        expect(outcomes).toEqual(["recorded", "recorded"]);
        // Two rows, chained: the second names the first's windows as the ones
        // before. Which start won is the database's to decide, so the chain
        // is read from the rows rather than assumed.
        expect(rows).toHaveLength(2);
        const first = rows.find(row => row.metadata.activityBefore === 90);
        const second = rows.find(row => row !== first);
        expect(first?.metadata.activityAfter).toBeOneOf([7, 60]);
        expect(second?.metadata).toMatchObject({
          activityBefore: first?.metadata.activityAfter,
          activityAfter: first?.metadata.activityAfter === 7 ? 60 : 7,
        });
        // The record ends at the windows the last of them recorded.
        expect(windows).toEqual({
          activity: second?.metadata.activityAfter,
          auth: 180,
          // Agents' reads go with the activity log where it is kept shorter.
          agentReads: second?.metadata.activityAfter === 7 ? 7 : 30,
        });
      },
      300_000
    );
  }
);
