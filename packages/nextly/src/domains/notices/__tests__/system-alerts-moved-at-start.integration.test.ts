/**
 * The super admins' one-time notice that system alerts moved, recorded by a
 * real start whichever way the site boots, and recorded once:
 *
 * - `getNextly`, the start the instrumentation hook and the Direct API run;
 * - a request to the route handlers given no configuration, the cold boot
 *   that registers the services itself and runs none of `getNextly`'s
 *   post-init tasks.
 *
 * The database is migrated and seeded as a deployment leaves it, with a super
 * admin whose account was made the day before the "Receive system alerts"
 * permission, as an upgraded site's is. Started in production, each way
 * records the notice for that super admin, and a second start records
 * nothing more. On every configured dialect.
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
import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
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
import { noticesTables } from "../../../schemas/notices";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { SYSTEM_ALERTS_MOVED_NOTICE } from "../system-alerts-moved-notice";

const DAY = 24 * 60 * 60 * 1000;
const OWNER = "samas-owner";

const POSTS = defineCollection({
  slug: "samas_posts",
  fields: [text({ name: "title" })],
  access: { read: () => true },
});

/** The typed read this needs, on any dialect's Drizzle handle. */
interface NoticesReader {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): PromiseLike<Record<string, unknown>[]>;
    };
  };
}

/** How a start is begun. */
const WAYS = [
  "getNextly",
  "a request to the route handlers given no configuration",
] as const;

describe.each(getConfiguredTestDialects())(
  "the system alerts notice at a start (%s)",
  (dialect: TestDialect) => {
    let dropDatabase: (() => Promise<void>) | undefined;

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await dropDatabase?.();
      dropDatabase = undefined;
    });

    const connect = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    /** A database of the test's own, named by the environment as a deployment's is. */
    async function deployedDatabase(): Promise<string> {
      let url: string;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-samas-"));
        url = `file:${join(dir, "site.db")}`;
        dropDatabase = async () =>
          rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_samas");
        url = scratch.url;
        dropDatabase = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
      return url;
    }

    /**
     * Migrate and seed `url` as a deployment leaves it, with a super admin
     * whose account was made the day before the permission: an upgraded
     * site's.
     */
    async function upgradedSite(url: string): Promise<void> {
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await connect(url);
      try {
        const t = await createTestNextly({
          adapter: setup as never,
          collections: [POSTS],
          seedPublic: true,
        });
        await superAdminUser(t, OWNER);
        await t.adapter.updateCount(
          "users",
          { createdAt: new Date(Date.now() - DAY) },
          { and: [{ column: "id", op: "=", value: OWNER }] }
        );
        await shutdownServices();
      } finally {
        await setup.disconnect().catch(() => undefined);
      }
    }

    /** One production start begun the way `way` says, settled, then shut down. */
    async function startedBy(way: (typeof WAYS)[number]): Promise<void> {
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      try {
        if (way === "getNextly") {
          const config = defineConfig({ collections: [POSTS] });
          await getNextly({ config: sanitizeConfig(config) as never });
        } else {
          setHandlerConfig(null as never);
          const route = ["collections", "samas_posts", "entries"];
          await createDynamicHandlers().GET(
            new Request(`http://localhost/api/${route.join("/")}`),
            { params: Promise.resolve({ params: route }) }
          );
        }
        await startSettled();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
      }
    }

    /**
     * Whose moved notices the database holds, read on a connection of its
     * own through the dialect's own table, as no running instance has
     * registered it there.
     */
    async function toldIn(url: string): Promise<string[]> {
      const reader = await connect(url);
      try {
        const { nextlyNotices } = noticesTables(dialect);
        const rows = await reader
          .getDrizzle<NoticesReader>()
          .select({ userId: nextlyNotices.userId })
          .from(nextlyNotices)
          .where(eq(nextlyNotices.kind, SYSTEM_ALERTS_MOVED_NOTICE.key));
        return rows.map(row => String(row.userId));
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    it.each(WAYS)(
      "a start begun by %s tells the super admin of an upgraded site once, and the next start tells them nothing more",
      async way => {
        const url = await deployedDatabase();
        await upgradedSite(url);
        // The control: nothing told them before the start under test.
        expect(await toldIn(url)).toEqual([]);

        await startedBy(way);
        expect(await toldIn(url)).toEqual([OWNER]);

        await startedBy(way);
        expect(await toldIn(url)).toEqual([OWNER]);
      },
      180_000
    );
  }
);
