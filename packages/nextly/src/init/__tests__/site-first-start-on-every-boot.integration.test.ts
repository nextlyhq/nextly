/**
 * The site's first start is recorded whichever way the site boots, and kept
 * across later boots, on every configured dialect.
 *
 * A database is migrated as a deployment leaves it, with no first start
 * recorded (an existing site upgrading to a release that records it), then
 * started in production twice through a real entry point:
 *
 * - `getNextly`, the start the instrumentation hook and the Direct API run;
 * - a request to route handlers given no configuration, the cold boot that
 *   registers the services itself and runs none of `getNextly`'s post-init
 *   tasks.
 *
 * The first boot writes `site.firstStartedAt`; the second leaves it as it was.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../config";
import { createAdapter } from "../../database/factory";
import { shutdownServices } from "../../di/register";
import { SITE_FIRST_STARTED_AT_KEY } from "../../domains/health/scheduled-work-times";
import { MetaService } from "../../domains/meta/services/meta-service";
import { getNextly, shutdownNextly, startSettled } from "../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import {
  resetDispatcherForTests,
  setHandlerConfig,
} from "../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../routeHandler";
import { _resetEnvCache } from "../../shared/lib/env";
import { consoleLogger } from "../../shared/types";
import { sanitizeConfig } from "../../shared/types/config";

const POSTS = defineCollection({
  slug: "sfs_posts",
  fields: [text({ name: "title" })],
  access: { read: () => true },
});

/** How a boot is begun. */
const ENTRIES = [
  "getNextly",
  "a request to route handlers given no configuration",
] as const;
type Entry = (typeof ENTRIES)[number];

describe.each(getConfiguredTestDialects())(
  "the site's first start, on every boot (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;

    const adapterFor = (): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    beforeEach(async () => {
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), "nextly-sfs-"));
        url = `file:${join(dir, "start.db")}`;
        drop = async () => rmSync(dir, { recursive: true, force: true });
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_sfs");
        url = scratch.url;
        drop = scratch.drop;
      }
      // The request path opens the database the environment names.
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // A production start validates its address before it opens the database.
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

    /** Migrate the database as a deployment leaves it, seeded once. */
    async function migrated(): Promise<void> {
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor();
      await createTestNextly({
        adapter: setup as never,
        collections: [POSTS],
        seedPublic: true,
      });
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
    }

    /** One production boot begun as `entry` says, settled and shut down. */
    async function boot(entry: Entry): Promise<void> {
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      try {
        if (entry === "getNextly") {
          await getNextly({
            config: sanitizeConfig(
              defineConfig({ collections: [POSTS] })
            ) as never,
          });
        } else {
          // Route handlers in a process never given a configuration, so the
          // request registers the services itself rather than through
          // `getNextly`.
          setHandlerConfig(null as never);
          const path = ["collections", "sfs_posts", "entries"];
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

    /** The stored first start, read on a connection of its own. */
    async function firstStart(): Promise<unknown> {
      const reader = await adapterFor();
      try {
        const entry = await new MetaService(reader, consoleLogger).getEntry(
          SITE_FIRST_STARTED_AT_KEY
        );
        return entry.present ? entry.value : undefined;
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    it.each(ENTRIES)(
      "is written by the first boot begun by %s, and kept by the next",
      async entry => {
        await migrated();
        // The control: nothing recorded it before the boot under test.
        expect(await firstStart()).toBeUndefined();

        const before = Date.now();
        await boot(entry);
        const written = await firstStart();
        expect(typeof written).toBe("string");
        // The stored value is the instant as millisecond ISO text, written
        // after `before` was taken.
        expect(new Date(String(written)).getTime()).toBeGreaterThanOrEqual(
          before
        );

        await boot(entry);
        expect(await firstStart()).toBe(written);
      },
      180_000
    );
  }
);
