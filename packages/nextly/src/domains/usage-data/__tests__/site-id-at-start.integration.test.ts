/**
 * The site ID is made by the first start whichever way the site boots, kept
 * by every later one, settled to one value when instances make it together,
 * and carried by a copy of the whole database; the install ID the project's
 * environment names is kept by the first start that finds it. On every
 * configured dialect.
 *
 * A database is migrated as a deployment leaves it, with no usage-data rows
 * (an existing site upgrading), then started in production through a real
 * entry point:
 *
 * - `getNextly`, the start the instrumentation hook and the Direct API run;
 * - a request to route handlers given no configuration, the cold boot that
 *   registers the services itself and runs none of `getNextly`'s tasks.
 *
 * The copy is the database's own copy, as a dump and restore makes it (a file
 * copy on SQLite, a template on PostgreSQL, every table's rows on MySQL),
 * started under another address and another database address: the ID it
 * keeps can only have come from the copied rows. A database never started
 * gets its own, so the shared ID is not one every site would have.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineCollection, defineConfig, text } from "../../../config";
import { readDialectUrl } from "../../../database/__tests__/integration/helpers/test-db";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { getService } from "../../../di/service-access";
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
import { sanitizeConfig } from "../../../shared/types/config";
import { currentSiteEnvironment } from "../../environments/current";
import { siteHeldGate } from "../../environments/held/gate";
import { databaseFingerprint } from "../../environments/stamp/fingerprint";
import { adoptStamp, readSiteRecord } from "../../environments/stamp/store";
import { MetaService } from "../../meta/services/meta-service";
import { databaseIdentity } from "../../schema/builder-save/saved-database";
import { USAGE_META_KEYS } from "../keys";
import { ensureSiteId } from "../site-id";
import { sendSiteUsage } from "../site-sends";

import { startReceiver, type Received } from "./usage-receiver";

const POSTS = defineCollection({
  slug: "usid_posts",
  fields: [text({ name: "title" })],
  access: { read: () => true },
});

/** How a boot is begun. */
const ENTRIES = [
  "getNextly",
  "a request to route handlers given no configuration",
] as const;
type Entry = (typeof ENTRIES)[number];

const HEX_128 = /^[0-9a-f]{32}$/;
const INSTALL_ONE = "0123456789abcdef0123456789abcdef";
const INSTALL_TWO = "fedcba9876543210fedcba9876543210";

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

async function ownDatabase(
  dialect: TestDialect,
  name: string
): Promise<OwnDatabase> {
  if (dialect === "sqlite") {
    const dir = mkdtempSync(join(tmpdir(), `nextly-${name}-`));
    return {
      url: `file:${join(dir, "site.db")}`,
      drop: async () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  return createScratchDatabase(dialect, `nextly_${name}`);
}

/**
 * A copy of the whole database `from`, as a dump and restore would make it,
 * in a database of its own.
 */
async function copyOf(
  dialect: TestDialect,
  from: OwnDatabase
): Promise<OwnDatabase> {
  if (dialect === "sqlite") {
    const to = await ownDatabase(dialect, "usid_copy");
    const source = from.url.replace(/^file:/, "");
    const target = to.url.replace(/^file:/, "");
    copyFileSync(source, target);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(source + suffix))
        copyFileSync(source + suffix, target + suffix);
    }
    return to;
  }
  const sourceName = new URL(from.url).pathname.slice(1);
  if (dialect === "postgresql") {
    const adminUrl = readDialectUrl("postgresql");
    if (adminUrl === null) throw new Error("TEST_POSTGRES_URL is unset");
    const { Pool } = await import("pg");
    const admin = new Pool({ connectionString: adminUrl });
    const name = `nextly_usid_copy_${randomBytes(8).toString("hex")}`;
    try {
      await admin.query(`CREATE DATABASE ${name} TEMPLATE ${sourceName}`);
    } catch (error) {
      // No copy to hand back, so nothing else would close the pool.
      await admin.end().catch(() => {});
      throw error;
    }
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    return {
      url: url.toString(),
      drop: async () => {
        await admin.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
        await admin.end().catch(() => {});
      },
    };
  }
  const to = await createScratchDatabase("mysql", "nextly_usid_copy");
  const targetName = new URL(to.url).pathname.slice(1);
  try {
    await copyMysqlTables(from.url, sourceName, targetName);
  } catch (error) {
    // The copy is handed to the caller's clean-up only once it is made, so a
    // copy that failed part way drops itself here.
    await to.drop();
    throw error;
  }
  return to;
}

/** Every table of `sourceName`, with its rows, into `targetName`. */
async function copyMysqlTables(
  sourceUrl: string,
  sourceName: string,
  targetName: string
): Promise<void> {
  const { createConnection } = await import("mysql2/promise");
  const conn = await createConnection({ uri: sourceUrl });
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    const [tables] = await conn.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'",
      [sourceName]
    );
    for (const { name } of tables as Array<{ name: string }>) {
      await conn.query(
        `CREATE TABLE \`${targetName}\`.\`${name}\` LIKE \`${sourceName}\`.\`${name}\``
      );
      await conn.query(
        `INSERT INTO \`${targetName}\`.\`${name}\` SELECT * FROM \`${sourceName}\`.\`${name}\``
      );
    }
  } finally {
    await conn.end();
  }
}

describe.each(getConfiguredTestDialects())(
  "the site's usage-data identity at start (%s)",
  (dialect: TestDialect) => {
    let own: OwnDatabase[] = [];

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    beforeEach(() => {
      own = [];
    });

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.unstubAllEnvs();
      _resetEnvCache();
      for (const db of own) await db.drop();
    });

    async function database(name: string): Promise<OwnDatabase> {
      const db = await ownDatabase(dialect, name);
      own.push(db);
      return db;
    }

    /** Point the environment at `url`, as a deployment's own does. */
    function deployedAt(url: string, address: string): void {
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", address);
      _resetEnvCache();
    }

    /** Migrate the database as a deployment leaves it, seeded once. */
    async function migrated(url: string): Promise<void> {
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      const setup = await adapterFor(url);
      await createTestNextly({
        adapter: setup as never,
        collections: [POSTS],
        seedPublic: true,
      });
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
    }

    /** One production boot begun as `entry` says, settled and shut down. */
    async function boot(
      entry: Entry,
      whileUp?: () => Promise<void>
    ): Promise<void> {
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
          setHandlerConfig(null as never);
          const path = ["collections", "usid_posts", "entries"];
          await createDynamicHandlers().GET(
            new Request(`http://localhost/api/${path.join("/")}`),
            { params: Promise.resolve({ params: path }) }
          );
        }
        await startSettled();
        await whileUp?.();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
      }
    }

    /** A stored `usage.` value, read on a connection of its own. */
    async function storedIn(url: string, key: string): Promise<unknown> {
      const reader = await adapterFor(url);
      try {
        const entry = await new MetaService(reader, consoleLogger).getEntry(
          key
        );
        return entry.present ? entry.value : undefined;
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    it.each(ENTRIES)(
      "the first boot begun by %s makes the site ID and keeps the install ID, and the next keeps both",
      async entry => {
        const db = await database("usid");
        deployedAt(db.url, "http://localhost:3000");
        await migrated(db.url);
        // The controls: nothing wrote either before the boot under test.
        expect(await storedIn(db.url, USAGE_META_KEYS.siteId)).toBeUndefined();
        expect(
          await storedIn(db.url, USAGE_META_KEYS.installId)
        ).toBeUndefined();

        vi.stubEnv("NEXTLY_INSTALL_ID", INSTALL_ONE);
        await boot(entry);
        const siteId = await storedIn(db.url, USAGE_META_KEYS.siteId);
        expect(siteId).toMatch(HEX_128);
        expect(await storedIn(db.url, USAGE_META_KEYS.installId)).toBe(
          INSTALL_ONE
        );

        vi.stubEnv("NEXTLY_INSTALL_ID", INSTALL_TWO);
        await boot(entry);
        expect(await storedIn(db.url, USAGE_META_KEYS.siteId)).toBe(siteId);
        expect(await storedIn(db.url, USAGE_META_KEYS.installId)).toBe(
          INSTALL_ONE
        );
      },
      180_000
    );

    it("a copy of the whole database, started at another address, keeps the site ID; a database of its own gets another", async () => {
      const original = await database("usid");
      deployedAt(original.url, "http://localhost:3000");
      await migrated(original.url);
      await boot("getNextly");
      const siteId = await storedIn(original.url, USAGE_META_KEYS.siteId);
      expect(siteId).toMatch(HEX_128);

      const copy = await copyOf(dialect, original);
      own.push(copy);
      deployedAt(copy.url, "https://copy.example.com");
      await boot("getNextly");
      expect(await storedIn(copy.url, USAGE_META_KEYS.siteId)).toBe(siteId);

      // The control: the same start on a database of its own makes another.
      const other = await database("usid_other");
      deployedAt(other.url, "http://localhost:3000");
      await migrated(other.url);
      await boot("getNextly");
      const otherId = await storedIn(other.url, USAGE_META_KEYS.siteId);
      expect(otherId).toMatch(HEX_128);
      expect(otherId).not.toBe(siteId);
    }, 240_000);

    /**
     * One day's run after a request on the site that is up, sent to
     * `endpoint`: what the after-response run gives a site, its environment
     * and whether it is held read from the site's own environment service and
     * held gate; only its administrator and its counts are answered here, as
     * the summary's site ID and environment are what is compared.
     */
    async function summaryRun(day: string, endpoint: string): Promise<void> {
      const adapter = getService("adapter");
      await sendSiteUsage(
        {
          meta: getService("metaService"),
          env: {},
          now: () => new Date(`${day}T08:00:00.000Z`),
          nextlyVersion: "1.2.3",
          database: adapter.dialect,
          hasAdministrator: async () => true,
          held: () => siteHeldGate.now(),
          environment: async () => (await currentSiteEnvironment()).environment,
          counts: async () => ({
            collections: 1,
            singles: 0,
            publishedDocuments: 0,
          }),
          plugins: () => [],
          session: { endpoint },
        },
        { mutating: false }
      );
    }

    it("a restored copy, held until adopted, then sends the site's ID with its own environment, claimed in its own database", async () => {
      const receiver = await startReceiver();
      const summaries = () =>
        receiver.events
          .filter((event: Received) => event.event === "daily_summary")
          .map(event => [event.distinct_id, event.properties.environment]);
      try {
        const original = await database("usid");
        deployedAt(original.url, "http://localhost:3000");
        await migrated(original.url);
        vi.stubEnv("NEXTLY_ENV", "production");
        await boot("getNextly", () =>
          summaryRun("2026-12-10", receiver.endpoint)
        );
        const siteId = await storedIn(original.url, USAGE_META_KEYS.siteId);
        expect(siteId).toMatch(HEX_128);
        expect(summaries()).toEqual([[siteId, "production"]]);

        // A dump of the whole database restored as another site and started
        // as staging: its stamp says production, so it starts held, and a
        // held site sends nothing.
        const copy = await copyOf(dialect, original);
        own.push(copy);
        deployedAt(copy.url, "https://staging.example.com");
        vi.stubEnv("NEXTLY_ENV", "staging");
        await boot("getNextly", async () => {
          expect((await currentSiteEnvironment()).held).toBe(true);
          await summaryRun("2026-12-11", receiver.endpoint);
        });
        expect(summaries()).toHaveLength(1);

        // Adopted as staging, as a person adopts a copy: its stamp becomes
        // its own, and the next start is not held.
        const writer = await adapterFor(copy.url);
        try {
          const meta = new MetaService(writer, consoleLogger);
          const found = await readSiteRecord(meta);
          const stamp = found.kind === "present" ? found.record.stamp : null;
          if (stamp === null) throw new Error("the copy has no stamp");
          const adopted = await adoptStamp(
            meta,
            stamp,
            {
              ...stamp,
              environment: "staging",
              environmentSource: "config",
              stampedAt: new Date().toISOString(),
              databaseFingerprint: await databaseFingerprint(
                writer,
                databaseIdentity(copy.url)
              ),
            },
            new Date()
          );
          expect(adopted.kind).toBe("adopted");
        } finally {
          await writer.disconnect().catch(() => undefined);
        }

        // The same day as the held one: the copy's own claim, made in its own
        // database, with the environment its own service decides.
        await boot("getNextly", async () => {
          expect((await currentSiteEnvironment()).held).toBe(false);
          await summaryRun("2026-12-11", receiver.endpoint);
        });
        // And the original's own, that day, in its database.
        deployedAt(original.url, "http://localhost:3000");
        vi.stubEnv("NEXTLY_ENV", "production");
        await boot("getNextly", () =>
          summaryRun("2026-12-11", receiver.endpoint)
        );
        expect(summaries()).toEqual([
          [siteId, "production"],
          [siteId, "staging"],
          [siteId, "production"],
        ]);
      } finally {
        await receiver.close();
      }
    }, 300_000);

    it("two instances making the first site ID together end with one, which both answer", async () => {
      const db = await database("usid_race");
      deployedAt(db.url, "http://localhost:3000");
      await migrated(db.url);
      const [a, b] = [await adapterFor(db.url), await adapterFor(db.url)];
      try {
        const metaA = new MetaService(a, consoleLogger);
        const metaB = new MetaService(b, consoleLogger);
        for (let round = 0; round < 10; round++) {
          await metaA.delete(USAGE_META_KEYS.siteId);
          const [fromA, fromB] = await Promise.all([
            ensureSiteId(metaA),
            ensureSiteId(metaB),
          ]);
          expect(fromA).toMatch(HEX_128);
          expect(fromB).toBe(fromA);
          expect(await storedIn(db.url, USAGE_META_KEYS.siteId)).toBe(fromA);
        }
      } finally {
        await a.disconnect().catch(() => undefined);
        await b.disconnect().catch(() => undefined);
      }
    }, 180_000);
  }
);
