/**
 * A development start brings Nextly's own tables up to date, in a project with no migrations
 * folder, which is how a new project works.
 *
 * The database is one an earlier release made (`core-tables-behind`): without the columns and
 * tables later releases added, and holding rows written then. Without the job columns every
 * background job fails, so the repair is shown by a job queued and run as well as by the columns.
 *
 * What separates a repair from the plausible broken ones: nothing the database held is lost (row
 * values, a plugin's column and index on a core table, a column this version does not know); a
 * start that cannot repair says so once and serves; a start with nothing to do writes nothing; two
 * starts at once both come up; and a start outside development changes nothing.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALL_LATER_ONES,
  ROWS_OF_BEFORE,
  afterTheAccountLeft,
  asEarlierDeclared,
  coreChangesRecorded,
  earlierKey,
  earlierRows,
  expectColumnsOfOthersKept,
  laterOnesMissing,
  quoted,
  limitedAccess,
  rowsOfBefore,
  setBack,
  stampAs,
  withEarlierDeleteRules,
  withoutUserKeysOnMedia,
  whoseAccountLeaves,
  withoutVersionsIndex,
  writeAnUnboundLink,
  writeColumnsOfOthers,
  writeEarlierRows,
  writeRowsOfBefore,
} from "../../__tests__/helpers/core-tables-behind";
import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { defineCollection, text } from "../../config";
import {
  clearServices,
  registerServices,
  shutdownServices,
} from "../../di/register";
import { bindIssuedTokens } from "../../domains/auth/services/token-account-binding";
import type { SiteEnvironment } from "../../domains/environments/environments";
import { resolveRegistryNameFromCatalog } from "../../domains/field-groups/storage/resolve-storage-names";
import { defineJob, JobRegistry } from "../../domains/jobs/job-registry";
import { JobsRepository } from "../../domains/jobs/jobs-repository";
import { runJobs } from "../../domains/jobs/run-jobs";
import { SchemaEventsRepository } from "../../domains/schema/events/schema-events-repository";
import { col } from "../../domains/schema/extension/dsl";
import {
  boundedReconcileCore,
  coreLeftAlone,
  readMissingCore,
  startBusyTableBounds,
} from "../../domains/schema/migrate/core-in-development";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import { getHookRegistry } from "../../hooks/hook-registry";
import {
  definePlugin,
  type PluginDefinition,
} from "../../plugins/plugin-context";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { _resetEnvCache } from "../../shared/lib/env";
import { DEFAULT_MIGRATIONS_DIR } from "../../shared/types/migrations-dir-default";
import { getImageProcessor } from "../../storage/image-processor";
import { runBootTimeApplyIfDev } from "../boot-apply";
import {
  ensureFirstRunSetup,
  firstStartSchemaLock,
  type EnsureFirstRunSetupArgs,
} from "../first-run";

// Per-language storage, the layout every installation has.
perLanguageStorageSuite();

// The project's configuration, as the start's own schema apply reads it.
vi.mock("../../cli/utils/config-loader", async () => {
  const { defineCollection, defineConfig, text } = await import("../../config");
  return {
    loadConfig: async () => ({
      config: defineConfig({
        collections: [
          defineCollection({
            slug: "posts",
            fields: [text({ name: "title" })],
          }),
        ],
      }),
      deferredExtends: [],
    }),
    clearConfigCache: () => {},
  };
});

// The harness registers as a command does; every registration here is a start, as `getNextly` and
// the request path make one.
vi.mock("../../di/register", async importOriginal => {
  const actual = await importOriginal<typeof import("../../di/register")>();
  return {
    ...actual,
    registerServices: (
      ...[config, options]: Parameters<typeof actual.registerServices>
    ) => actual.registerServices(config, { start: true, ...options }),
  };
});

const JOB = "dev-start.probe";
const ran: string[] = [];
const job = defineJob({
  slug: JOB,
  handler: async (_input, context) => {
    ran.push(context.jobId);
  },
});

/** A plugin with a background job, and on request a column of its own on the jobs table. */
function plugin(contributesColumn = false): PluginDefinition {
  return definePlugin({
    name: "@test/dev-start",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      jobs: [job],
      ...(contributesColumn
        ? {
            schema: {
              extend: [
                ({ schema }) => {
                  schema.extendTable("nextly_jobs", {
                    columns: { probeNote: col.shortText({ nullable: true }) },
                    indexes: [
                      { columns: ["probeNote"], name: "idx_probe_note" },
                    ],
                  });
                },
              ],
            },
          }
        : {}),
    },
  });
}

describe.each(LOCK_DIALECTS)("a development start on %s", dialect => {
  let world: LockWorld;
  /** Beside the start's own connection, to change and read the database. */
  let beside: DrizzleAdapter;
  let project: string;
  let current: TestNextly | undefined;
  let warnings: string[];
  let infos: string[];

  /** A start as an app makes one: its registration, then its schema apply. */
  async function start(
    options: {
      plugins?: PluginDefinition[];
      /** The database under another account; the world's own where left out. */
      url?: string;
    } = {}
  ): Promise<TestNextly> {
    await stop();
    warnings.length = 0;
    infos.length = 0;
    const adapter = await world.connect({ url: options.url });
    current = await createTestNextly({
      adapter: adapter as never,
      basePath: project,
      collections: [
        defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
      ],
      plugins: options.plugins ?? [plugin()],
    });
    await runBootTimeApplyIfDev({ caller: "test" });
    return current;
  }

  async function stop(): Promise<void> {
    await current?.destroy();
    current = undefined;
  }

  /** The warnings about Nextly's own tables; a start may warn of other things. */
  const coreWarnings = () =>
    warnings.filter(line =>
      /own tables|missing (tables|columns)|core schema/i.test(line)
    );
  const changesNamed = () =>
    warnings.filter(line => line.includes("Changing Nextly's own tables"));
  const updated = () =>
    infos.filter(line => line.includes("Brought Nextly's own tables"));

  /** Only the check and repair of an existing database, on a connection of its own. */
  async function firstRunOn(
    adapter: DrizzleAdapter,
    over: Partial<EnsureFirstRunSetupArgs> = {}
  ): Promise<{ infos: string[]; warnings: string[] }> {
    const said = { infos: [] as string[], warnings: [] as string[] };
    const logger = {
      info: (line: string) => said.infos.push(line),
      warn: (line: string) => said.warnings.push(line),
      error: (line: string) => said.warnings.push(line),
    };
    await ensureFirstRunSetup({
      adapter,
      logger,
      holdSchemaLock: firstStartSchemaLock(adapter, logger),
      updateCoreTables: true,
      ...over,
    });
    return said;
  }

  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", "development");
    world = await lockWorld(dialect, { fresh: true });
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv(
      "DATABASE_URL",
      dialect === "sqlite" ? `file:${world.url}` : world.url
    );
    _resetEnvCache();
    project = mkdtempSync(join(tmpdir(), "nextly-dev-start-core-"));
    ran.length = 0;
    warnings = [];
    infos = [];
    // What the developer sees: the start writes these lines through the console logger, which
    // takes credentials out of each.
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
      warnings.push(String(line));
    });
    vi.spyOn(console, "info").mockImplementation((line: unknown) => {
      infos.push(String(line));
    });

    await start();
    await stop();
    beside = await world.connect();
    expect(await laterOnesMissing(beside)).toEqual([]);
    // A database just made is behind in nothing, a type or a required column included.
    expect(await readMissingCore(beside)).toEqual({
      tables: [],
      columns: [],
      changes: [],
      rules: [],
      keys: [],
    });
    await setBack(beside);
    await writeEarlierRows(beside);
    expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
  }, 240_000);

  afterEach(async () => {
    await stop();
    vi.restoreAllMocks();
    await beside?.disconnect();
    rmSync(project, { recursive: true, force: true });
    await world?.dispose();
    vi.unstubAllEnvs();
    _resetEnvCache();
  }, 120_000);

  it("adds what is missing, says so once, keeps every value, and runs a job", async () => {
    const before = await earlierRows(beside);
    // A table of the app's own that Nextly knows nothing of.
    await beside.executeQuery("CREATE TABLE inventory (id INTEGER)");

    const t = await start();

    expect(await laterOnesMissing(beside)).toEqual([]);
    expect(await earlierRows(beside)).toEqual(before);
    expect(coreWarnings()).toEqual([]);
    // No warning of a drop of the site's own tables, which nothing was going to drop. One of a
    // table Nextly does not know stays, on the database whose push reads every table.
    expect(warnings.filter(line => line.includes("Blocked DROP"))).toEqual(
      dialect === "sqlite" ? [expect.stringContaining('"inventory"')] : []
    );
    expect(await beside.tableExists("inventory")).toBe(true);
    expect(updated()).toHaveLength(1);
    // Every name as it is, the two tables whose names read like a key's included.
    for (const name of [
      "for_agent",
      "connection_id",
      "stuck_since",
      "nextly_recent_items",
    ]) {
      expect(updated()[0]).toContain(name);
    }
    expect(updated()[0]).not.toContain("[redacted]");

    const queued = await (
      t.nextly as unknown as {
        jobs: { queue(input: unknown): Promise<{ id: string }> };
      }
    ).jobs.queue({ task: JOB, input: null });
    const registry = new JobRegistry();
    registry.register(job);
    registry.register(
      defineJob({ slug: "test:earlier", handler: async () => {} })
    );
    await runJobs({
      store: new JobsRepository(t.adapter as never),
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
    expect(ran).toEqual([queued.id]);
  }, 240_000);

  it("finds nothing to do at the next start, and writes nothing", async () => {
    await start();
    const recorded = await coreChangesRecorded(beside);

    await start();

    expect(await coreChangesRecorded(beside)).toBe(recorded);
    expect(updated()).toEqual([]);
    expect(coreWarnings()).toEqual([]);
  }, 240_000);

  it("comes up twice at once, and one of the two makes the change", async () => {
    const adapters = await Promise.all([world.connect(), world.connect()]);
    try {
      const said = await Promise.all(
        adapters.map(adapter => firstRunOn(adapter))
      );
      // The one that waits may say it is waiting for the lock; neither may say it failed.
      expect(
        said
          .flatMap(start => start.warnings)
          .filter(line => !line.includes("is busy"))
      ).toEqual([]);
      expect(
        said
          .flatMap(start => start.infos)
          .filter(line => !line.includes("Waiting up to"))
      ).toEqual([expect.stringContaining("nextly_jobs.stuck_since")]);
      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await coreChangesRecorded(beside)).toBe(1);
    } finally {
      for (const adapter of adapters) await adapter.disconnect();
    }
  }, 240_000);

  it("is not cut off by the time its check of the tables may take", async () => {
    const adapter = await world.connect();
    try {
      const lock = firstStartSchemaLock(adapter, {
        info: () => {},
        warn: () => {},
        error: () => {},
      });
      const said = await firstRunOn(adapter, {
        // Longer than the two seconds the start's check is given.
        holdSchemaLock: work =>
          lock(async () => {
            await new Promise(resolve => setTimeout(resolve, 2_500));
            return work();
          }),
      });
      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(said.warnings).toEqual([]);
    } finally {
      await adapter.disconnect();
    }
  }, 240_000);

  it("keeps a plugin's column and index, a departed plugin's, and a column it does not know", async () => {
    await writeColumnsOfOthers(beside);

    await start({ plugins: [plugin(true)] });

    expect(await laterOnesMissing(beside)).toEqual([]);
    await expectColumnsOfOthersKept(beside);
    expect(updated()).toHaveLength(1);
  }, 240_000);

  it("warns once and serves where the tables cannot be changed", async () => {
    // A server account that may read and write rows and nothing else; on SQLite, which has no
    // accounts, something in the way of one of the tables.
    // Beside a column a newer version made, which is kept without a line of its own here.
    await writeColumnsOfOthers(beside);
    const limited = await limitedAccess(world, beside);
    try {
      const t = await start({ url: limited.url });

      expect(coreWarnings()).toHaveLength(1);
      expect(warnings.join("\n")).not.toContain("Left in place");
      const [warning] = coreWarnings();
      expect(warning).toContain("could not be brought up to date");
      // MySQL keeps the tables made before the refusal; the others undo them with the rest.
      expect(warning).toContain(
        dialect === "mysql" ? "api_keys.for_agent" : "nextly_recent_items"
      );
      expect(warning).toContain("nextly db:sync");
      expect(warning).not.toContain("[redacted]");
      expect(updated()).toEqual([]);
      const posts = (await t.nextly.find({
        collection: "posts" as never,
        overrideAccess: true,
      })) as { items: unknown[] };
      expect(posts.items).toEqual([]);
    } finally {
      await stop();
      await limited.remove();
    }

    // What the warning says to do: with the cause gone, a restart adds them.
    if (dialect === "sqlite") {
      await beside.executeQuery(`DROP INDEX "nextly_recent_items"`);
    }
    await start();
    expect(await laterOnesMissing(beside)).toEqual([]);
    expect(coreWarnings()).toEqual([]);
  }, 240_000);

  it.each([
    ["without", false],
    ["with", true],
  ])(
    "names the table another session holds, serves and repairs later, %s a migrations folder",
    async (_name, folder) => {
      if (folder) {
        mkdirSync(join(project, DEFAULT_MIGRATIONS_DIR), { recursive: true });
      }
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT", "1");
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT_TOTAL", "3");
      let free = () => {};
      let held = () => {};
      const isHeld = new Promise<void>(resolve => (held = resolve));
      const freed = new Promise<void>(resolve => (free = resolve));
      // An open transaction that has read the table, which an ALTER waits for; on SQLite one that
      // has written, which holds the whole database.
      const holding = beside.transaction(async tx => {
        await tx.execute(
          dialect === "sqlite"
            ? `UPDATE nextly_jobs SET slug = slug`
            : `SELECT id FROM nextly_jobs`
        );
        held();
        await freed;
      });
      await isHeld;
      const refused = (lines: string[]) =>
        lines.filter(line => line.includes("could not be brought up to date"));

      try {
        if (dialect === "sqlite") {
          // The whole start waits for the database there, before it reaches the tables.
          const adapter = await world.connect();
          const said = await firstRunOn(adapter);
          await adapter.disconnect();
          expect(refused(said.warnings)).toHaveLength(1);
          expect(refused(said.warnings)[0]).toContain("NEXTLY_TABLE_BUSY");
        } else {
          const t = await start();
          expect(refused(warnings)).toHaveLength(1);
          expect(refused(warnings)[0]).toMatch(
            /NEXTLY_TABLE_BUSY[^]*nextly_jobs/
          );
          const posts = (await t.nextly.find({
            collection: "posts" as never,
            overrideAccess: true,
          })) as { items: unknown[] };
          expect(posts.items).toEqual([]);
          await stop();
        }
      } finally {
        free();
        await holding;
      }
      await start();
      expect(await laterOnesMissing(beside)).toEqual([]);
    },
    240_000
  );

  it("says what it added beside a refusal of the app's migration history", async () => {
    // A migration the database records as applied, and whose file is gone.
    mkdirSync(join(project, DEFAULT_MIGRATIONS_DIR), { recursive: true });
    const events = new SchemaEventsRepository(beside.getDrizzle(), dialect);
    await events.markApplied(
      await events.recordStart({
        eventType: "file_apply",
        source: "cli-migrate",
        filename: "20260101_000000_gone.sql",
      }),
      { statementsExecuted: 1 }
    );

    await start();

    expect(updated()).toHaveLength(1);
    expect(warnings).toContainEqual(
      expect.stringMatching(
        /Migration auto-apply skipped.*20260101_000000_gone/
      )
    );
    expect(await laterOnesMissing(beside)).toEqual([]);
  }, 240_000);

  it("names a type change before it makes it, keeps the value, and says it once", async () => {
    await start();
    await stop();
    await asEarlierDeclared(beside, "description");

    await start();

    expect(changesNamed()).toEqual([
      expect.stringMatching(
        /api_keys\.description.*type changes from .+ to .+content tables/
      ),
    ]);
    expect(await earlierKey(beside)).toMatchObject({
      type: expect.stringMatching(/^text$/i),
      row: { description: "kept" },
    });

    await start();
    expect(changesNamed()).toEqual([]);
  }, 240_000);

  it("names a column that becomes required where every row has a value", async () => {
    await start();
    await stop();
    await asEarlierDeclared(beside, "key_prefix");
    await beside.executeQuery(`UPDATE api_keys SET key_prefix = 'given'`);

    await start();

    expect(changesNamed()).toEqual([
      expect.stringContaining("api_keys.key_prefix (becomes required)"),
    ]);
    expect(await readMissingCore(beside)).toMatchObject({ changes: [] });
  }, 240_000);

  it.each([
    ["without", false],
    ["with", true],
  ])(
    "names once a column it cannot make required, and serves, %s a migrations folder",
    async (_name, folder) => {
      await start();
      await stop();
      if (folder) {
        mkdirSync(join(project, DEFAULT_MIGRATIONS_DIR), { recursive: true });
      }
      await asEarlierDeclared(beside, "key_prefix");

      const t = await start();

      // Said before the change, so also where the database then refuses it.
      expect(changesNamed()).toEqual([
        expect.stringMatching(/api_keys\.key_prefix.*becomes required/),
      ]);
      const refused = coreWarnings().filter(line =>
        line.includes("could not be brought up to date")
      );
      expect(refused).toEqual([expect.stringContaining("api_keys.key_prefix")]);
      expect(refused[0]).toMatch(/null/i);
      expect((await earlierKey(beside)).row).toMatchObject({
        key_prefix: null,
      });
      const posts = (await t.nextly.find({
        collection: "posts" as never,
        overrideAccess: true,
      })) as { items: unknown[] };
      expect(posts.items).toEqual([]);
    },
    240_000
  );

  it("changes the delete rules an earlier release made, with every column there, and says so once", async () => {
    await start();
    await stop();
    const library = await withEarlierDeleteRules(beside);
    expect(await library.rules()).toEqual({
      uploader: "cascade",
      creator: "cascade",
      creatorMayBeEmpty: false,
    });
    const before = await library.rows();

    await start();

    expect(await library.rules()).toEqual({
      uploader: "set null",
      creator: "set null",
      creatorMayBeEmpty: true,
    });
    expect(await library.rows()).toEqual(before);
    expect(changesNamed()).toEqual([
      expect.stringMatching(/media\.uploaded_by.*media_folders\.created_by/),
    ]);
    expect(
      coreWarnings().filter(line => line.includes("could not be"))
    ).toEqual([]);

    // Then nothing is left for a start to see, and a user's own deletion keeps what they made.
    const recorded = await coreChangesRecorded(beside);
    await start();
    expect(changesNamed()).toEqual([]);
    expect(await coreChangesRecorded(beside)).toBe(recorded);
    await stop();
    await beside.executeQuery("DELETE FROM users WHERE id = 'library-owner'");
    expect(await library.rows()).toEqual({
      media: [{ id: "library-file", uploaded_by: null }],
      folders: [{ id: "library-folder", created_by: null }],
    });
  }, 240_000);

  it.skipIf(dialect === "sqlite")(
    "puts back a key to users the media tables lack, with every column there",
    async () => {
      await start();
      await stop();
      const library = await withEarlierDeleteRules(beside);
      await withoutUserKeysOnMedia(beside);
      // With no key, the deletion leaves the user's id behind; the folders still refuse none.
      await beside.executeQuery("DELETE FROM users WHERE id = 'library-owner'");

      await start();

      expect(await library.rules()).toEqual({
        uploader: "set null",
        creator: "set null",
        creatorMayBeEmpty: true,
      });
      expect(await library.rows()).toEqual({
        media: [{ id: "library-file", uploaded_by: null }],
        folders: [{ id: "library-folder", created_by: null }],
      });
      expect(warnings.filter(line => line.includes("emptied"))).toHaveLength(2);

      await start();
      expect(warnings.filter(line => line.includes("foreign key"))).toEqual([]);
    },
    240_000
  );

  // The site a stamp speaks for may run an earlier version on the same database.
  describe.each<[string, SiteEnvironment | "unreadable", string?]>([
    ["stamped production", "production"],
    ["stamped staging", "staging"],
    ["whose stamp cannot be read", "unreadable"],
    ["whose stamp and NEXTLY_ENV don't agree", "local", "staging"],
  ])("on a database %s", (_name, stamp, env) => {
    beforeEach(async () => {
      await stampAs(beside, stamp);
      if (env !== undefined) vi.stubEnv("NEXTLY_ENV", env);
    });

    it("adds what is missing where nothing else is needed", async () => {
      const said = await firstRunOn(beside);

      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(said.warnings).toEqual([]);
      expect(await coreLeftAlone(beside, "stamped")).toBeUndefined();
    }, 120_000);

    it("leaves the rows an earlier version reads, and says once how many", async () => {
      vi.stubEnv("NEXTLY_SECRET", "another-machine-secret-of-32-characters-x");
      await writeRowsOfBefore(beside);

      const said = await firstRunOn(beside);

      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await rowsOfBefore(beside)).toEqual(ROWS_OF_BEFORE);
      expect(said.warnings).toEqual([
        expect.stringMatching(
          /Left as they are[^]*1 webhook address not sealed[^]*1 password-reset or email-verification link/
        ),
      ]);
      expect(said.warnings.join()).not.toContain("hooks.example.com");
    }, 120_000);

    it("leaves the delete rules alone, which would hold up the site's media, and says what changes them", async () => {
      // Every column is there, so the rules are all there is to change.
      await stampAs(beside, "local");
      vi.stubEnv("NEXTLY_ENV", "");
      await firstRunOn(beside);
      const library = await withEarlierDeleteRules(beside);
      await stampAs(beside, stamp);
      if (env !== undefined) vi.stubEnv("NEXTLY_ENV", env);
      const recorded = await coreChangesRecorded(beside);

      const { warnings: said } = await firstRunOn(beside);

      expect(await library.rules()).toEqual({
        uploader: "cascade",
        creator: "cascade",
        creatorMayBeEmpty: false,
      });
      expect(await coreChangesRecorded(beside)).toBe(recorded);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(
        /left them as they are[^]*media\.uploaded_by[^]*media_folders\.created_by/
      );
      expect(said[0]).toContain("`nextly migrate`");
      expect(said[0]).toContain("nextly db:sync --production-database");
      expect(said[0].match(/media\.uploaded_by/g)).toHaveLength(1);
    }, 120_000);

    it.skipIf(dialect === "sqlite")(
      "adds what is missing beside a key the media tables lack, which it leaves",
      async () => {
        await withoutUserKeysOnMedia(beside);

        const { warnings: said } = await firstRunOn(beside);

        expect(await laterOnesMissing(beside)).toEqual([]);
        expect((await readMissingCore(beside)).keys).toHaveLength(2);
        expect(said.filter(line => line.includes("left so"))).toHaveLength(2);
      },
      120_000
    );

    it("changes nothing where a type would change, and names it all once", async () => {
      await asEarlierDeclared(beside, "description");
      const type = (await earlierKey(beside)).type;

      const { warnings: said } = await firstRunOn(beside);

      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect((await earlierKey(beside)).type).toBe(type);
      expect(await coreChangesRecorded(beside)).toBe(0);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(
        /left them as they are[^]*api_keys\.description \(type changes[^]*nextly_recent_items/
      );
      expect(said[0]).toContain("nextly db:sync --production-database");
    }, 120_000);
  });

  it.each([
    ["stamped local", "local" as const],
    ["with no stamp", undefined],
  ])(
    "changes a type, and brings the rows up to date, on a database %s",
    async (_name, stamp) => {
      vi.stubEnv("NEXTLY_SECRET", "a-secret-of-this-site-of-32-characters-x");
      await stampAs(beside, stamp);
      await asEarlierDeclared(beside, "description");
      await writeRowsOfBefore(beside);

      await firstRunOn(beside);

      const rows = await rowsOfBefore(beside);
      expect(rows).toMatchObject({
        prefix: "https://hooks.example.com/services/",
        links: 0,
      });
      expect(rows.url).not.toContain("://");
      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await readMissingCore(beside)).toMatchObject({ changes: [] });
    },
    120_000
  );

  it.each([
    ["without", false],
    ["with", true],
  ])(
    "serves a site stamped production and leaves its tables alone, %s a migrations folder",
    async (_name, folder) => {
      if (folder) {
        mkdirSync(join(project, DEFAULT_MIGRATIONS_DIR), { recursive: true });
      }
      await stampAs(beside, "production");
      await withoutVersionsIndex(beside, "nextly_versions_working_draft_uidx");
      // Over some rows only on PostgreSQL, so no comparison of the tables carries it there.
      await withoutVersionsIndex(beside, "nextly_versions_seq_uidx");

      const t = await start();

      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect(await coreChangesRecorded(beside)).toBe(0);
      expect(
        coreWarnings().filter(line => line.includes("left them as they are"))
      ).toEqual([
        expect.stringMatching(
          /nextly_versions \([^)]*version_no becomes unique\)[^]*nextly_versions \(draft_key becomes unique\)/
        ),
      ]);
      const posts = (await t.nextly.find({
        collection: "posts" as never,
        overrideAccess: true,
      })) as { items: unknown[] };
      expect(posts.items).toEqual([]);
    },
    240_000
  );

  it.each([
    ["without", false],
    ["with", true],
  ])(
    "leaves a stamped site's readable address as it is at every start, %s a migrations folder",
    async (_name, folder) => {
      if (folder) {
        mkdirSync(join(project, DEFAULT_MIGRATIONS_DIR), { recursive: true });
      }
      vi.stubEnv("NEXTLY_SECRET", "another-machine-secret-of-32-characters-x");
      _resetEnvCache();
      await stampAs(beside, "production");
      await writeRowsOfBefore(beside);

      await start();

      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await rowsOfBefore(beside)).toEqual(ROWS_OF_BEFORE);
      const left = () =>
        warnings.filter(line => line.includes("Left as they are"));
      expect(left()).toHaveLength(1);

      // Its schema up to date, which is where only the start's migrate step comes by.
      await start();
      expect(await rowsOfBefore(beside)).toEqual(ROWS_OF_BEFORE);
      expect(left()).toHaveLength(folder ? 1 : 0);
      expect([...warnings, ...infos].join()).not.toContain("earlier-key");
    },
    240_000
  );

  it("stops waiting for a catalog that does not answer, and serves", async () => {
    vi.stubEnv("NEXTLY_LOCK_TIMEOUT", "1");
    vi.stubEnv("NEXTLY_LOCK_TIMEOUT_TOTAL", "1");
    const silent = await world.connect();
    // Every read of this connection stays unanswered from here on, as behind a held lock.
    const never = () => new Promise<never>(() => undefined);
    vi.spyOn(silent, "transaction").mockImplementation(never);
    vi.spyOn(silent, "getDrizzle").mockReturnValue(
      new Proxy({}, { get: () => never }) as never
    );
    const began = Date.now();

    const said = await firstRunOn(silent);

    // `NEXTLY_LOCK_TIMEOUT_TOTAL` for this step, then the two seconds of the check after it.
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(said.infos).toEqual([]);
    expect(said.warnings).toEqual([
      expect.stringMatching(/could not be brought up to date: .*did not say/),
    ]);
    vi.mocked(silent.transaction).mockRestore();
    vi.mocked(silent.getDrizzle).mockRestore();
    expect(await laterOnesMissing(silent)).toEqual(ALL_LATER_ONES);
    await silent.disconnect();
  }, 60_000);

  it.skipIf(dialect === "sqlite").each([
    ["whose stamp another session holds", "nextly_meta"],
    ["whose column to change another session holds", "api_keys"],
  ])(
    "stops waiting for a database %s, and serves",
    async (_name, table) => {
      const waitsToChange = dialect === "mysql" && table === "api_keys";
      await asEarlierDeclared(beside, "description");
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT", "1");
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT_TOTAL", "2");
      let free = () => {};
      let held = () => {};
      const isHeld = new Promise<void>(resolve => (held = resolve));
      const freed = new Promise<void>(resolve => (free = resolve));
      // As an ALTER of the table not yet committed holds it: nobody reads it, and the catalog
      // still answers.
      const holding = beside.transaction(async tx => {
        await tx.execute(
          dialect === "mysql"
            ? `LOCK TABLES ${table} WRITE`
            : `LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`
        );
        held();
        await freed;
        if (dialect === "mysql") await tx.execute(`UNLOCK TABLES`);
      });
      await isHeld;
      // The one connection of its pool: the read given up must have let it go.
      const adapter = await world.connect({ poolMax: 1 });
      try {
        const began = Date.now();
        const said = await firstRunOn(adapter);
        expect(Date.now() - began).toBeLessThan(15_000);
        expect(said.infos).toEqual([]);
        expect(said.warnings).toEqual(
          // PostgreSQL reads a held table's columns no more than its rows; MySQL reads them, and
          // waits where it needs the table itself.
          dialect === "postgresql"
            ? [
                expect.stringMatching(
                  /could not be brought up to date: .*what its tables hold/
                ),
              ]
            : waitsToChange
              ? [
                  expect.stringContaining("api_keys.description (type changes"),
                  expect.stringMatching(
                    /could not be brought up to date: .*NEXTLY_TABLE_BUSY/
                  ),
                ]
              : [
                  expect.stringMatching(
                    /could not be brought up to date: .*which environment it is stamped with/
                  ),
                ]
        );
        // Asked while the other session still holds the table, of nothing it holds.
        const asked = Date.now();
        await adapter.executeQuery(`SELECT 1 AS one`);
        expect(Date.now() - asked).toBeLessThan(2_000);
      } finally {
        free();
        await holding;
        await adapter.disconnect();
      }
      // MySQL keeps each statement as it runs: the new tables, made before the wait, stay.
      expect(await laterOnesMissing(beside)).toEqual(
        waitsToChange
          ? ALL_LATER_ONES.filter(one => one.includes("."))
          : ALL_LATER_ONES
      );
    },
    60_000
  );

  it("names an index whose name stands on other columns, and leaves it", async () => {
    await stampAs(beside, "production");
    await withoutVersionsIndex(beside, "nextly_versions_seq_uidx");
    const name = quoted(beside, "nextly_versions_seq_uidx");
    await beside.executeQuery(
      `CREATE UNIQUE INDEX ${name} ON nextly_versions (id)`
    );

    const said = await firstRunOn(beside);

    expect(said.warnings).toEqual([
      expect.stringMatching(
        /left them as they are[^]*nextly_versions \([^)]*version_no becomes unique\)/
      ),
    ]);
    expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
  }, 120_000);

  it.runIf(dialect === "postgresql")(
    "leaves an index over some rows alone where its condition differs",
    async () => {
      await stampAs(beside, "production");
      await withoutVersionsIndex(beside, "nextly_versions_seq_uidx");
      await beside.executeQuery(
        `CREATE UNIQUE INDEX nextly_versions_seq_uidx ON nextly_versions (scope_kind, scope_slug, entry_id, version_no) WHERE version_no > 5`
      );
      const definition = async () =>
        beside.executeQuery(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'nextly_versions_seq_uidx'`
        );
      const before = await definition();

      await firstRunOn(beside);

      expect(await definition()).toEqual(before);
    },
    120_000
  );

  // SQLite holds the whole database, which the test above covers.
  it.skipIf(dialect === "sqlite")(
    "adds what is missing and says why where another session holds a row it fills in",
    async () => {
      // One column behind, on a table the held row has no key to: MySQL makes a table that refers
      // to `users` wait for the row's transaction too.
      await firstRunOn(beside);
      await beside.executeQuery(
        `ALTER TABLE nextly_jobs DROP COLUMN alerted_at`
      );
      await beside.executeQuery(
        `UPDATE users SET email_verified = now(), email_verified_via = NULL`
      );
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT", "1");
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT_TOTAL", "3");
      let free = () => {};
      let held = () => {};
      const isHeld = new Promise<void>(resolve => (held = resolve));
      const freed = new Promise<void>(resolve => (free = resolve));
      const holding = beside.transaction(async tx => {
        await tx.execute(`SELECT id FROM users FOR UPDATE`);
        held();
        await freed;
      });
      await isHeld;
      const adapter = await world.connect();
      try {
        const said = await firstRunOn(adapter);
        expect(await laterOnesMissing(adapter)).toEqual([]);
        expect(said.warnings).toEqual([
          expect.stringMatching(/could not be brought up to date: .*lock/i),
        ]);
      } finally {
        free();
        await holding;
        await adapter.disconnect();
      }
    },
    120_000
  );

  // SQLite's writes wait for its one connection's busy timeout, which the test above covers.
  it.skipIf(dialect === "sqlite")(
    "brings them up to date, and says so, where another session keeps the history of changes from being written",
    async () => {
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT", "1");
      vi.stubEnv("NEXTLY_LOCK_TIMEOUT_TOTAL", "3");
      const recorded = await coreChangesRecorded(beside);
      let free = () => {};
      let held = () => {};
      const isHeld = new Promise<void>(resolve => (held = resolve));
      const freed = new Promise<void>(resolve => (free = resolve));
      // Everyone may read the table, and nobody write it.
      const holding = beside.transaction(async tx => {
        await tx.execute(
          dialect === "mysql"
            ? `LOCK TABLES nextly_schema_events READ`
            : `LOCK TABLE nextly_schema_events IN SHARE MODE`
        );
        held();
        await freed;
        if (dialect === "mysql") await tx.execute(`UNLOCK TABLES`);
      });
      await isHeld;
      const adapter = await world.connect({ poolMax: 1 });
      try {
        const began = Date.now();
        const said = await firstRunOn(adapter);
        expect(Date.now() - began).toBeLessThan(20_000);
        expect(await laterOnesMissing(adapter)).toEqual([]);
        // The change stands, so it is not called a failure.
        expect(said.infos).toEqual([
          expect.stringContaining("Brought Nextly's own tables up to date"),
        ]);
        expect(said.warnings).toEqual([
          expect.stringMatching(
            /could not be recorded in nextly_schema_events[^]*Why: .*lock/i
          ),
        ]);
        // The schema lock is let go: another start takes it while the table is still held.
        const asked = Date.now();
        await firstStartSchemaLock(adapter, {
          info() {},
          warn() {},
          error() {},
        })(async () => undefined);
        expect(Date.now() - asked).toBeLessThan(2_000);
      } finally {
        free();
        await holding;
        await adapter.disconnect();
      }
      expect(await coreChangesRecorded(beside)).toBe(recorded);
    },
    120_000
  );

  it("removes the link of an account that goes while links are tied to theirs, and keeps what it filled in before", async () => {
    await firstRunOn(beside);
    await writeAnUnboundLink(beside);
    const adapter = await world.connect();
    try {
      await boundedReconcileCore(adapter, startBusyTableBounds(), () => {})({
        db: adapter.getDrizzle(),
        dialect,
        // As a start names it: a database just made has the registry under its current name.
        fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
        allowDestructive: true,
        bindIssuedTokens: (db, on) =>
          bindIssuedTokens(whoseAccountLeaves(db, beside), on),
      });
    } finally {
      await adapter.disconnect();
    }

    expect(await afterTheAccountLeft(beside)).toEqual({
      links: 0,
      verifiedVia: "legacy",
    });
  }, 120_000);

  it.each([
    ["in production", { NODE_ENV: "production" }],
    ["with schema changes at start off", { NEXTLY_DISABLE_BOOT_APPLY: "1" }],
  ])(
    "changes nothing %s",
    async (_name, env) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      _resetEnvCache();

      // No plugin: a production start refuses one no migrate run installed.
      await start({ plugins: [] });

      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect(await coreChangesRecorded(beside)).toBe(0);
      expect(updated()).toEqual([]);
    },
    240_000
  );

  it("changes nothing in a plan-only start, which only reads", async () => {
    clearServices();
    const adapter = await world.connect();
    try {
      await registerServices(
        {
          adapter: adapter as never,
          basePath: project,
          imageProcessor: getImageProcessor(),
          hookRegistry: getHookRegistry(),
        },
        { mode: "plan-only" }
      );
      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect(await coreChangesRecorded(beside)).toBe(0);
      expect(updated()).toEqual([]);
    } finally {
      await shutdownServices();
    }
  }, 240_000);
});
