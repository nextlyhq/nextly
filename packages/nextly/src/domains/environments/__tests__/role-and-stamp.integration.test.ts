/**
 * A site's role and its database's stamp, through the real start and the real
 * `nextly migrate`, on every configured dialect. The test databases are on
 * this machine (a SQLite file, PostgreSQL and MySQL on loopback), as a
 * developer's and a single server's are.
 *
 * - A start with each `NEXTLY_SITE_ROLE` has that role and stamps it; a
 *   Vercel preview deploy stamps `preview` and its project's identity.
 * - A first `next dev` on an unstamped database stamps `local`, a first
 *   `next start` stamps `production`: a single server's site keeps
 *   production's defaults, so it keeps sending email after the upgrade.
 * - A database stamped `production` started under `next dev`, and one stamped
 *   `local` started under `next start`, start held, the stamp unchanged.
 * - A database stamped `production` started as staging, or as production under
 *   another Vercel project, starts held, the stamp unchanged.
 * - `NEXTLY_SITE_ROLE=prod` starts held, names the value and the four roles in
 *   the start-up log, and stamps nothing.
 * - A staging site in production mode keeps the Schema Builder off: the role
 *   never changes what the run mode decides.
 * - A deploy's first `nextly migrate` stamps the database, and the start after
 *   it reads that one stamp; a `migrate` the deploy names no role for leaves
 *   the stamp to the first start.
 * - Two first starts together leave one stamp, the first one's, which both
 *   read.
 * - The development mark is refused on a `staging` and a `production` stamp,
 *   the row left as it was.
 * - The previous release's database (the upgrade gate's baseline) is stamped by
 *   its first decision on this release, and not held for want of a stamp.
 */

// Set before anything reads it (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { runMigrate } from "../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../cli/program";
import type { mergeSetupResultIntoConfig as MergeSetupResultIntoConfig } from "../../../cli/utils/config-loader";
import { createLogger } from "../../../cli/utils/logger";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { builderRefusal } from "../../../shared/builder-access";
import { refuseSchemaChangeInProduction } from "../../../shared/builder-refusal";
import { _resetEnvCache } from "../../../shared/lib/env";
import { consoleLogger } from "../../../shared/types";
import { sanitizeConfig } from "../../../shared/types/config";
import { setNonInteractive } from "../../schema/migrate/can-prompt";
import { MetaService } from "../../meta/services/meta-service";
import { USAGE_META_KEYS } from "../../usage-data/keys";
import { ensureSiteId } from "../../usage-data/site-id";
import { currentSiteRole } from "../role/current";
import { SITE_ROLES } from "../role/roles";
import { decideSiteRole, type SiteRoleState } from "../role/service";
import type { SiteStamp } from "../stamp/shape";
import {
  readSiteRecord,
  setDevelopmentMark,
  type StoredSiteRecord,
} from "../stamp/store";

type LoadedConfig = Parameters<typeof MergeSetupResultIntoConfig>[0];

/** The config `nextly migrate` loads, and the folder it runs in. */
const state = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));

vi.mock("../../../cli/utils/config-loader", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../../cli/utils/config-loader")>();
  return {
    ...original,
    loadConfig: async () => {
      const config = state.config as LoadedConfig;
      return {
        config: original.mergeSetupResultIntoConfig(
          config,
          config,
          config.plugins ?? []
        ),
        appConfig: config,
        pluginConsent: undefined,
        projectRoot: state.dir,
        dependencies: [],
      };
    },
  };
});

const POSTS = defineCollection({
  slug: "rst_posts",
  fields: [text({ name: "title" })],
  access: { read: () => true },
});

const CONFIG = () =>
  defineConfig({
    collections: [POSTS],
    db: { migrationsDir: "./migrations" },
  });

const KEY = "site.stamp";
const HEX_128 = /^[0-9a-f]{32}$/;

/** Every variable the role is read from, unset unless a case sets it. */
const ROLE_VARIABLES = [
  "NEXTLY_SITE_ROLE",
  "VERCEL_ENV",
  "VERCEL_TARGET_ENV",
  "VERCEL_PROJECT_ID",
] as const;

type RoleEnv = Partial<Record<(typeof ROLE_VARIABLES)[number], string>>;

/** A database of the test's own, and how to remove it. */
interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

describe.each(getConfiguredTestDialects())(
  "a site's role and its database's stamp (%s)",
  (dialect: TestDialect) => {
    let own: OwnDatabase[] = [];

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      for (const db of own) await db.drop();
      own = [];
      if (state.dir) rmSync(state.dir, { recursive: true, force: true });
      state.dir = "";
    }, 60_000);

    const adapterFor = (url: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    async function database(name: string): Promise<OwnDatabase> {
      let db: OwnDatabase;
      if (dialect === "sqlite") {
        const dir = mkdtempSync(join(tmpdir(), `nextly-${name}-`));
        db = {
          url: `file:${join(dir, "site.db")}`,
          drop: async () => rmSync(dir, { recursive: true, force: true }),
        };
      } else {
        db = await createScratchDatabase(dialect, `nextly_${name}`);
      }
      own.push(db);
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", db.url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
      return db;
    }

    /** Migrate the database as a deployment leaves it, unstamped. */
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

    /** A new database, migrated and never started. */
    async function newSite(name: string): Promise<OwnDatabase> {
      const db = await database(name);
      await migrated(db.url);
      return db;
    }

    /**
     * One start begun as `next dev` or `next start` with `env` its role
     * variables, through `getNextly`, settled, its role read, and shut down.
     */
    async function start(
      mode: "next dev" | "next start",
      env: RoleEnv = {}
    ): Promise<SiteRoleState & { storedAtStart: StoredSiteRecord }> {
      vi.stubEnv(
        "NODE_ENV",
        mode === "next dev" ? "development" : "production"
      );
      vi.stubEnv("NEXTLY_DISABLE_HMR", "1");
      for (const name of ROLE_VARIABLES) vi.stubEnv(name, env[name]);
      _resetEnvCache();
      try {
        await getNextly({
          config: sanitizeConfig(CONFIG()) as never,
        });
        await startSettled();
        // What the start itself left in the database, read before this test
        // asks the role, since an ask would decide (and stamp) on its own.
        const storedAtStart = await stored(String(process.env.DATABASE_URL));
        // The answer the start decided, which every later ask reads.
        return { ...(await currentSiteRole()), storedAtStart };
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
      }
    }

    /** The site's record as stored, read on a connection of its own. */
    async function stored(url: string): Promise<StoredSiteRecord> {
      const reader = await adapterFor(url);
      try {
        return await readSiteRecord(new MetaService(reader, consoleLogger));
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    /** The stamp as stored, or a failure naming what was found instead. */
    async function stampIn(url: string): Promise<SiteStamp> {
      const found = await stored(url);
      if (found.kind !== "present" || found.record.stamp === null) {
        throw new Error(`no stamp stored: ${JSON.stringify(found)}`);
      }
      return found.record.stamp;
    }

    /** The row's value exactly as stored. */
    async function rawRow(url: string): Promise<unknown> {
      const reader = await adapterFor(url);
      try {
        const entry = await new MetaService(reader, consoleLogger).getEntry(
          KEY
        );
        return entry.present ? entry.value : undefined;
      } finally {
        await reader.disconnect().catch(() => undefined);
      }
    }

    it.each(SITE_ROLES)(
      "a start with NEXTLY_SITE_ROLE=%s has that role, from config, and stamps it once",
      async role => {
        const db = await newSite("rst_value");
        expect(await stored(db.url)).toEqual({ kind: "absent" });

        const first = await start("next start", { NEXTLY_SITE_ROLE: role });
        expect(first).toMatchObject({
          role,
          source: "config",
          held: false,
          stampedNow: true,
          storedAtStart: { kind: "present", record: { stamp: { role } } },
        });
        const stamp = await stampIn(db.url);
        const reader = await adapterFor(db.url);
        const siteId = await new MetaService(reader, consoleLogger)
          .get<string>(USAGE_META_KEYS.siteId)
          .finally(() => reader.disconnect().catch(() => undefined));
        expect(siteId).toMatch(HEX_128);
        expect(stamp).toEqual({
          role,
          roleSource: "config",
          siteId,
          stampedAt: expect.any(String),
          stampedBy: "start",
          hostProject: null,
          storageFingerprint: expect.stringMatching(/^sha256:[0-9a-f]{32}$/),
          adoptedFrom: null,
        });

        const again = await start("next start", { NEXTLY_SITE_ROLE: role });
        expect(again).toMatchObject({ role, held: false, stampedNow: false });
        expect(await stampIn(db.url)).toEqual(stamp);
      },
      180_000
    );

    it("a Vercel preview deploy stamps preview, from the host, with its project's identity", async () => {
      const db = await newSite("rst_host");
      const state = await start("next start", {
        VERCEL_ENV: "preview",
        VERCEL_PROJECT_ID: "prj_harbor",
      });
      expect(state).toMatchObject({ role: "preview", source: "host" });
      expect(await stampIn(db.url)).toMatchObject({
        role: "preview",
        roleSource: "host",
        hostProject: { host: "vercel", id: "prj_harbor" },
      });
    }, 180_000);

    it.each([
      ["next dev", "local"],
      ["next start", "production"],
    ] as const)(
      "a first %s on a database on this machine, with nothing set, stamps %s",
      async (mode, role) => {
        const db = await newSite("rst_first");
        const state = await start(mode);
        expect(state).toMatchObject({
          role,
          source: "database-location",
          held: false,
          stampedNow: true,
          // Production's defaults on a single server: its email is sent.
          defaults: {
            email: role === "production" ? "normal" : "log",
          },
          // Written by the start itself.
          storedAtStart: {
            kind: "present",
            record: { stamp: { role, roleSource: "database-location" } },
          },
        });
        expect(await stampIn(db.url)).toMatchObject({
          role,
          roleSource: "database-location",
        });
      },
      180_000
    );

    it.each([
      ["production", "next start", "next dev", "local"],
      ["local", "next dev", "next start", "production"],
    ] as const)(
      "a database stamped %s (by its first %s) started under %s is held as %s, the stamp unchanged",
      async (stamped, firstMode, laterMode, role) => {
        const db = await newSite("rst_differs");
        await start(firstMode);
        const before = await rawRow(db.url);
        expect((await stampIn(db.url)).role).toBe(stamped);

        const later = await start(laterMode);
        expect(later).toMatchObject({
          role,
          held: true,
          heldReason: { kind: "differs-from-stamp", stamped, role },
          stampedNow: false,
        });
        expect(await rawRow(db.url)).toEqual(before);
      },
      180_000
    );

    it("a database stamped production, started as staging or under another Vercel project, is held, the stamp unchanged", async () => {
      const db = await newSite("rst_copied");
      const live = { VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_live" };
      expect(await start("next start", live)).toMatchObject({
        role: "production",
        held: false,
      });
      const before = await rawRow(db.url);

      expect(
        await start("next start", {
          NEXTLY_SITE_ROLE: "staging",
          VERCEL_PROJECT_ID: "prj_staging",
        })
      ).toMatchObject({
        role: "staging",
        held: true,
        heldReason: { kind: "differs-from-stamp", stamped: "production" },
      });
      expect(
        await start("next start", { ...live, VERCEL_PROJECT_ID: "prj_copy" })
      ).toMatchObject({
        role: "production",
        held: true,
        heldReason: {
          kind: "another-host-project",
          stamped: { id: "prj_live" },
          current: { id: "prj_copy" },
        },
      });
      expect(await rawRow(db.url)).toEqual(before);
      // The control: the project that stamped it is not held.
      expect((await start("next start", live)).held).toBe(false);
    }, 240_000);

    it("NEXTLY_SITE_ROLE=prod starts held, names the value and the four roles, and stamps nothing", async () => {
      const db = await newSite("rst_typo");
      const warn = vi.spyOn(consoleLogger, "warn");
      const state = await start("next start", { NEXTLY_SITE_ROLE: "prod" });
      expect(state).toMatchObject({
        held: true,
        heldReason: { kind: "unknown-role-value", value: "prod" },
        stamp: null,
      });
      expect(warn.mock.calls.map(call => String(call[0]))).toContain(
        'NEXTLY_SITE_ROLE is "prod", which isn\'t a role. The roles are local, preview, staging, production. The site started held.'
      );
      expect(await stored(db.url)).toEqual({ kind: "absent" });
    }, 180_000);

    it("a staging site in production mode keeps the Schema Builder off, as production mode does for every role", async () => {
      await newSite("rst_mode");
      for (const role of ["staging", "local"] as const) {
        vi.stubEnv("NODE_ENV", "production");
        vi.stubEnv("NEXTLY_SITE_ROLE", role);
        _resetEnvCache();
        try {
          await getNextly({ config: sanitizeConfig(CONFIG()) as never });
          await startSettled();
          expect((await currentSiteRole()).role).toBe(role);
          expect(builderRefusal("create-collection")?.code).toBe(
            "BUILDER_DISABLED"
          );
          expect(() =>
            refuseSchemaChangeInProduction("fieldGroups.create")
          ).toThrow(/off in production/);
        } finally {
          await shutdownNextly();
          await shutdownServices();
          resetDispatcherForTests();
        }
      }
    }, 180_000);

    describe("nextly migrate", () => {
      function command(): { context: CommandContext; said: string[] } {
        const said: string[] = [];
        const base = createLogger({ quiet: true });
        const capture = (message: string) => {
          said.push(message);
        };
        return {
          context: {
            logger: {
              ...base,
              info: capture,
              warn: capture,
              success: capture,
              error: capture,
            },
            options: {},
            cwd: state.dir,
          } as CommandContext,
          said,
        };
      }

      async function exiting(
        fn: () => Promise<void>
      ): Promise<number | undefined> {
        const exit = vi.spyOn(process, "exit").mockImplementation(code => {
          throw new Error(`exit ${String(code)}`);
        });
        try {
          await fn();
          return undefined;
        } catch (error) {
          const match = /^exit (\d+)$/.exec((error as Error).message);
          if (match) return Number(match[1]);
          throw error;
        } finally {
          exit.mockRestore();
        }
      }

      /** `nextly migrate:create` then `nextly migrate` on a new database, with `env` set. */
      async function deployMigrate(env: RoleEnv): Promise<OwnDatabase> {
        state.dir = mkdtempSync(join(tmpdir(), "nextly-role-migrate-"));
        mkdirSync(join(state.dir, "migrations"));
        state.config = CONFIG();
        const db = await database("rst_migrate");
        vi.stubEnv("NODE_ENV", "test");
        for (const name of ROLE_VARIABLES) vi.stubEnv(name, env[name]);
        _resetEnvCache();
        const created = command();
        setNonInteractive(true);
        const createCode = await exiting(() =>
          runMigrateCreate("init", { cwd: state.dir }, created.context)
        ).finally(() => setNonInteractive(false));
        expect(createCode, created.said.join("\n")).toBeUndefined();
        const ran = command();
        const code = await exiting(() =>
          runMigrate({ cwd: state.dir }, ran.context)
        );
        expect(code, ran.said.join("\n")).toBeUndefined();
        return db;
      }

      it("a deploy's first migrate stamps the database, and the start after it reads that one stamp", async () => {
        const env = { NEXTLY_SITE_ROLE: "staging" };
        const db = await deployMigrate(env);
        const stamp = await stampIn(db.url);
        expect(stamp).toMatchObject({
          role: "staging",
          roleSource: "config",
          stampedBy: "migrate",
        });
        expect(stamp.siteId).toMatch(HEX_128);

        const started = await start("next start", env);
        expect(started).toMatchObject({
          role: "staging",
          held: false,
          stampedNow: false,
          stamp,
        });
        expect(await stampIn(db.url)).toEqual(stamp);
      }, 240_000);

      it("a migrate the deploy names no role for stamps nothing; the first start stamps", async () => {
        const db = await deployMigrate({});
        expect(await stored(db.url)).toEqual({ kind: "absent" });
        await start("next start");
        expect(await stampIn(db.url)).toMatchObject({
          role: "production",
          stampedBy: "start",
        });
      }, 240_000);
    });

    it("two first starts together leave one stamp, the first one's, which both read", async () => {
      const db = await newSite("rst_race");
      const [a, b] = [await adapterFor(db.url), await adapterFor(db.url)];
      try {
        const decide = (
          adapter: DrizzleAdapter,
          role: "staging" | "preview",
          meta: MetaService = new MetaService(adapter, consoleLogger)
        ) => {
          return decideSiteRole({
            meta,
            env: { NEXTLY_SITE_ROLE: role },
            database: { url: db.url, dialect },
            productionStart: true,
            mayStamp: () => true,
            stampedBy: "start",
            siteId: () => ensureSiteId(meta),
            storageLocation: () => null,
            now: () => new Date(),
          });
        };
        const cleaner = new MetaService(a, consoleLogger);
        for (let round = 0; round < 10; round++) {
          await cleaner.delete(KEY);
          const [fromA, fromB] = await Promise.all([
            decide(a, "staging"),
            decide(b, "preview"),
          ]);
          // One stamp, read by both; exactly one of them wrote it.
          expect(fromA.stamp).toEqual(fromB.stamp);
          expect(await stampIn(db.url)).toEqual(fromA.stamp);
          expect([fromA.stampedNow, fromB.stampedNow].sort()).toEqual([
            false,
            true,
          ]);
          // The one that lost is held: its role is not the stamp's.
          const loser = fromA.stampedNow ? fromB : fromA;
          expect(loser).toMatchObject({
            held: true,
            heldReason: { kind: "differs-from-stamp" },
          });
        }

        // The interleaving the rounds above leave to timing, made certain: a
        // second start that read no stamp, until it wrote, just before the
        // first start's stamp landed. Its write leaves the first one's.
        await cleaner.delete(KEY);
        const first = await decide(a, "staging");
        const late = new MetaService(b, consoleLogger);
        let stale = true;
        const read = late.getEntry.bind(late);
        late.getEntry = async (key, executor, options) =>
          key === KEY && stale
            ? { present: false }
            : read(key, executor, options);
        for (const write of [
          "insertIfAbsent",
          "compareAndSet",
          "upsert",
          "set",
        ] as const) {
          const original = late[write].bind(late) as (
            ...args: unknown[]
          ) => Promise<unknown>;
          Object.assign(late, {
            [write]: async (...args: unknown[]) => {
              const done = await original(...args);
              stale = false;
              return done;
            },
          });
        }
        const second = await decide(b, "preview", late);
        expect(first.stampedNow).toBe(true);
        expect(second).toMatchObject({ stampedNow: false, held: true });
        expect(await stampIn(db.url)).toEqual(first.stamp);
      } finally {
        await a.disconnect().catch(() => undefined);
        await b.disconnect().catch(() => undefined);
      }
    }, 180_000);

    it.each(["staging", "production"] as const)(
      "the development mark is refused on a %s stamp, the row as it was",
      async role => {
        const db = await newSite("rst_mark");
        await start("next start", { NEXTLY_SITE_ROLE: role });
        const before = await rawRow(db.url);
        const writer = await adapterFor(db.url);
        try {
          const result = await setDevelopmentMark(
            new MetaService(writer, consoleLogger),
            { by: "sara@example.com", at: new Date().toISOString() }
          );
          expect(result).toMatchObject({ kind: "refused", stamp: { role } });
        } finally {
          await writer.disconnect().catch(() => undefined);
        }
        expect(await rawRow(db.url)).toEqual(before);
      },
      180_000
    );

    it("a development mark on an unstamped database is kept by its first start's stamp", async () => {
      const db = await newSite("rst_marked");
      const mark = { by: "sara@example.com", at: "2026-12-09T10:00:00.000Z" };
      const writer = await adapterFor(db.url);
      try {
        expect(
          await setDevelopmentMark(new MetaService(writer, consoleLogger), mark)
        ).toEqual({ kind: "set" });
      } finally {
        await writer.disconnect().catch(() => undefined);
      }
      // The stamp lands beside the mark, by a conditional move of the row the
      // mark made: the comparison each dialect's JSON column has to make.
      const state = await start("next dev");
      expect(state).toMatchObject({ role: "local", stampedNow: true });
      expect(await stored(db.url)).toMatchObject({
        kind: "present",
        record: { stamp: { role: "local" }, developmentMark: mark },
      });
    }, 180_000);

    it("the previous release's database is stamped by its first decision on this release, and not held", async () => {
      const db = await database("rst_upgrade");
      await restoreBaseline(dialect, db.url);
      expect(await stored(db.url)).toEqual({ kind: "absent" });
      const adapter = await adapterFor(db.url);
      try {
        const meta = new MetaService(adapter, consoleLogger);
        // The control: the database is the baseline's, written by that
        // release, not an empty one.
        const { release } = JSON.parse(
          readFileSync(join(BASELINE, "meta.json"), "utf8")
        ) as { release: string };
        expect(await meta.get("preset_grants_release")).toEqual({ release });
        const state = await decideSiteRole({
          meta,
          env: {},
          database: { url: db.url, dialect },
          // A single server's `next start`, as the release's own start makes it.
          productionStart: true,
          mayStamp: () => true,
          stampedBy: "start",
          siteId: () => ensureSiteId(meta),
          storageLocation: () => null,
          now: () => new Date(),
        });
        expect(state).toMatchObject({
          role: "production",
          held: false,
          heldReason: null,
          stampedNow: true,
        });
      } finally {
        await adapter.disconnect().catch(() => undefined);
      }
      expect((await stampIn(db.url)).role).toBe("production");
    }, 180_000);
  }
);

/** The upgrade gate's baseline: the previous release's playground database, per dialect. */
const BASELINE = join(
  fileURLToPath(import.meta.url),
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "apps",
  "playground",
  "upgrade-gate",
  "baseline"
);

/** Replay the baseline's dump into the empty database at `url`. */
async function restoreBaseline(
  dialect: TestDialect,
  url: string
): Promise<void> {
  const sql = readFileSync(join(BASELINE, dialect, "database.sql"), "utf8");
  if (dialect === "sqlite") {
    const { default: Sqlite } = await import("better-sqlite3");
    const db = new Sqlite(url.replace(/^file:/, ""));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    return;
  }
  if (dialect === "mysql") {
    const { createConnection } = await import("mysql2/promise");
    const conn = await createConnection({ uri: url, multipleStatements: true });
    try {
      await conn.query(sql);
    } finally {
      await conn.end();
    }
    return;
  }
  const { Client } = await import("pg");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
