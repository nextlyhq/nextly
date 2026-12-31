/**
 * `nextly db:sync` brings Nextly's own tables up to date, run as a shell runs it.
 *
 * The database is one an earlier release made (`core-tables-behind`): without the columns and
 * tables later releases added, and holding rows written then. A sync used to say "completed" and
 * exit 0 while the columns were still missing, and every background job then failed, so the exit
 * code and the closing line are asserted against what the database holds:
 *
 * - it adds them, keeps every row's values, a plugin's column and index on a core table and a
 *   column this version does not know, and says what it added;
 * - a second sync finds nothing to do and changes no core table;
 * - `--no-auto-sync` changes none;
 * - where it cannot add them it names what is missing, exits 1 and never says "completed".
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALL_LATER_ONES,
  ROWS_OF_BEFORE,
  asEarlierDeclared,
  coreChangesRecorded,
  earlierKey,
  earlierRows,
  expectColumnsOfOthersKept,
  laterOnesMissing,
  limitedAccess,
  quoted,
  rowsOfBefore,
  setBack,
  stampAs,
  withEarlierDeleteRules,
  writeColumnsOfOthers,
  writeEarlierRows,
  writeRowsOfBefore,
} from "../../../__tests__/helpers/core-tables-behind";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineConfig, text } from "../../../config";
import {
  clearServices,
  registerServices,
  shutdownServices,
} from "../../../di/register";
import { resolveRegistryNameFromCatalog } from "../../../domains/field-groups/storage/resolve-storage-names";
import { clearActiveExtensionSchema } from "../../../domains/schema/extension/active-schema";
import { col } from "../../../domains/schema/extension/dsl";
import {
  LOCK_DIALECTS,
  lockWorld,
  type LockWorld,
} from "../../../domains/schema/pipeline/__tests__/helpers/schema-lock-world";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import { getHookRegistry } from "../../../hooks/hook-registry";
import { getCoreTableNames } from "../../../schemas/core-schema";
import { getImageProcessor } from "../../../storage/image-processor";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";

// Per-language storage, the layout every installation has, in the runs below too.
perLanguageStorageSuite();

const CONFIG = `export default {
  collections: [{ slug: "posts", fields: [{ name: "title", type: "text" }] }],
};
`;

/** The configuration the sync run in this process loads; the runs of their own read the file. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

describe.each(LOCK_DIALECTS)("nextly db:sync on %s", dialect => {
  let world: LockWorld;
  let beside: DrizzleAdapter;
  let project: string;

  /** `nextly db:sync <args>` in the project, against this world's database. */
  const sync = async (args: string[] = [], url?: string) => {
    const run = await runNextly(["db:sync", ...args], project, {
      NODE_ENV: undefined,
      CI: undefined,
      NEXTLY_ACCEPT_DATA_LOSS: undefined,
      DB_DIALECT: dialect,
      DATABASE_URL:
        url ?? (dialect === "sqlite" ? `file:${world.url}` : world.url),
      NEXTLY_SECRET: randomBytes(32).toString("hex"),
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
    return { ...run, all: run.stdout + run.stderr };
  };
  /**
   * The core tables as the catalog has them, and the schema ledger's rows but for the one each
   * sync records of its push of the site's own tables.
   */
  const settledState = async () => ({
    core: await introspectLiveSnapshot(
      beside.getDrizzle(),
      dialect,
      getCoreTableNames({
        fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(beside),
      })
    ),
    recorded: await beside.executeQuery(
      "SELECT id FROM nextly_schema_events WHERE event_type <> 'dev_push' ORDER BY id"
    ),
  });
  const configure = (config: string) =>
    writeFileSync(join(project, "nextly.config.ts"), config);

  beforeEach(async () => {
    world = await lockWorld(dialect, { fresh: true });
    project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-sync-core-")));
    configure(CONFIG);
    const made = await sync();
    expect(made.status, made.all).toBe(0);
    beside = await world.connect();
    expect(await laterOnesMissing(beside)).toEqual([]);
    await setBack(beside);
    await writeEarlierRows(beside);
    expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
  }, 2 * NEXTLY_RUN_TIMEOUT);

  afterEach(async () => {
    await beside?.disconnect();
    rmSync(project, { recursive: true, force: true });
    await world?.dispose();
  }, 60_000);

  it(
    "adds what is missing, keeps every value, and then finds nothing to do",
    async () => {
      const before = await earlierRows(beside);

      const run = await sync();

      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await earlierRows(beside)).toEqual(before);
      expect(run.status, run.all).toBe(0);
      expect(run.stdout).toContain("Dev sync completed");
      for (const name of ["for_agent", "stuck_since", "nextly_recent_items"]) {
        expect(run.stdout).toContain(name);
      }
      expect(run.all).not.toContain("Blocked DROP");

      const recorded = await coreChangesRecorded(beside);
      const again = await sync();
      expect(again.status, again.all).toBe(0);
      expect(await coreChangesRecorded(beside)).toBe(recorded);
      expect(again.all).not.toContain("Nextly's own tables");
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  // In this process, so the configuration may hold a hook: a project folder has no `nextly` to
  // import the column builder from.
  it("keeps the app's column and index on a core table, and a column it does not know", async () => {
    await writeColumnsOfOthers(beside);
    loaded.config = defineConfig({
      collections: [
        defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
      ],
      db: {
        schema: {
          extend: [
            ({ schema }) => {
              schema.extendTable("nextly_jobs", {
                columns: { probeNote: col.shortText({ nullable: true }) },
                indexes: [{ columns: ["probeNote"], name: "idx_probe_note" }],
              });
            },
          ],
        },
      },
    });
    vi.stubEnv("DB_DIALECT", dialect);
    vi.stubEnv(
      "DATABASE_URL",
      dialect === "sqlite" ? `file:${world.url}` : world.url
    );
    _resetEnvCache();
    try {
      await runDbSync({ cwd: project, autoSync: true }, {
        logger: createLogger({ quiet: true }),
        options: {},
        cwd: project,
      } as CommandContext);
    } finally {
      clearActiveExtensionSchema();
      vi.unstubAllEnvs();
      _resetEnvCache();
    }

    expect(await laterOnesMissing(beside)).toEqual([]);
    await expectColumnsOfOthersKept(beside);
  }, 240_000);

  it.each(["nextly db:sync", "a development start"])(
    "finds nothing to do and writes nothing on an up-to-date database made by %s",
    async maker => {
      // A database of its own: the one every test here starts from is behind.
      await beside.disconnect();
      await world.dispose();
      world = await lockWorld(dialect, { fresh: true });
      beside = await world.connect();
      if (maker === "a development start") {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("DB_DIALECT", dialect);
        vi.stubEnv(
          "DATABASE_URL",
          dialect === "sqlite" ? `file:${world.url}` : world.url
        );
        _resetEnvCache();
        clearServices();
        try {
          await registerServices(
            {
              adapter: (await world.connect()) as never,
              basePath: project,
              imageProcessor: getImageProcessor(),
              hookRegistry: getHookRegistry(),
              collections: [
                defineCollection({
                  slug: "posts",
                  fields: [text({ name: "title" })],
                }),
              ],
            },
            { start: true }
          );
        } finally {
          await shutdownServices();
          vi.unstubAllEnvs();
          _resetEnvCache();
        }
      }
      const first = await sync();
      expect(first.status, first.all).toBe(0);
      expect(first.all).not.toContain("Nextly's own tables");
      const before = await settledState();

      const second = await sync();

      expect(second.status, second.all).toBe(0);
      expect(second.all).not.toContain("Nextly's own tables");
      expect(await settledState()).toEqual(before);
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "changes no core table with --no-auto-sync",
    async () => {
      await sync(["--no-auto-sync"]);
      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect(await coreChangesRecorded(beside)).toBe(0);
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a type change and a column that becomes required before making them",
    async () => {
      await sync();
      await asEarlierDeclared(beside, "description");
      await asEarlierDeclared(beside, "key_prefix");
      await beside.executeQuery(`UPDATE api_keys SET key_prefix = 'given'`);

      const run = await sync();

      expect(run.status, run.all).toBe(0);
      expect(run.all).toMatch(
        /Changing Nextly's own tables.*api_keys\.description.*type changes from .+ to .+content tables/
      );
      expect(run.all).toContain("api_keys.key_prefix (becomes required)");
      expect(await earlierKey(beside)).toMatchObject({
        type: expect.stringMatching(/^text$/i),
        row: { description: "kept" },
      });
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a column it cannot make required, with the database's reason, and exits 1",
    async () => {
      await sync();
      await asEarlierDeclared(beside, "key_prefix");

      const run = await sync();

      expect(run.status, run.all).toBe(1);
      expect(run.all).toMatch(
        /Changing Nextly's own tables.*api_keys\.key_prefix.*becomes required/
      );
      expect(run.stderr).toMatch(
        /✗[^]*null[^]*api_keys\.key_prefix[^]*CORE_TABLES_NOT_RECONCILED/i
      );
      expect(run.stdout).not.toContain("completed");
      expect((await earlierKey(beside)).row).toMatchObject({
        key_prefix: null,
      });
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "exits 1 with the reason alone where no table or column is left out",
    async () => {
      await sync();
      // A unique index of the core schema gone, and two rows that share its key.
      const keys = quoted(beside, "api_keys");
      const index = quoted(beside, "api_keys_key_hash_unique");
      await beside.executeQuery(
        dialect === "mysql"
          ? `DROP INDEX ${index} ON ${keys}`
          : `DROP INDEX ${index}`
      );
      const now = dialect === "sqlite" ? "1" : "CURRENT_TIMESTAMP";
      await beside.executeQuery(
        `INSERT INTO ${keys} (id, name, key_hash, key_prefix, token_type, user_id, created_at, updated_at)
         SELECT 'twin', name, key_hash, key_prefix, token_type, user_id, ${now}, ${now} FROM ${keys} WHERE id = 'earlier-key'`
      );

      const run = await sync();

      expect(run.status, run.all).toBe(1);
      expect(run.stderr).toMatch(
        /✗[^]*(unique|duplicate)[^]*CORE_TABLES_NOT_RECONCILED/i
      );
      expect(run.stderr).not.toContain("Not up to date");
      expect(run.stdout).not.toContain("completed");
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  // PostgreSQL shares one set of names between a schema's tables and indexes, and runs the push in
  // one transaction. MySQL names an index per table, so nothing is in the way there; SQLite passes
  // over the index it cannot make.
  it(
    dialect === "postgresql"
      ? "names an index of another table that is in the way, exits 1 and changes nothing"
      : "goes on where another table has an index of a planned name",
    async () => {
      const name = "ncc_connection_id_unique";
      await beside.executeQuery("CREATE TABLE inventory (door VARCHAR(20))");
      await beside.executeQuery(`CREATE INDEX ${name} ON inventory (door)`);
      const before = await settledState();

      const run = await sync();

      if (dialect === "postgresql") {
        expect(run.status, run.all).toBe(1);
        expect(run.stderr).toMatch(
          new RegExp(`✗[^]*Why:[^]*${name}[^]*CORE_TABLES_NOT_RECONCILED`)
        );
        expect(run.stdout).not.toContain("completed");
        expect(await settledState()).toEqual(before);
      } else {
        expect(run.status, run.all).toBe(0);
        expect(await laterOnesMissing(beside)).toEqual([]);
      }
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "puts a missing field-group registry back under its site's name, and settles",
    async () => {
      await beside.executeQuery(
        `DROP TABLE ${quoted(beside, "dynamic_field_groups")}`
      );

      const run = await sync();
      expect(run.status, run.all).toBe(0);
      expect(run.stdout).toContain("dynamic_field_groups");
      expect(await beside.tableExists("dynamic_field_groups")).toBe(true);
      expect(await beside.tableExists("dynamic_components")).toBe(false);

      const recorded = await coreChangesRecorded(beside);
      const again = await sync();
      expect(again.status, again.all).toBe(0);
      expect(await coreChangesRecorded(beside)).toBe(recorded);
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "leaves a database stamped production as it is where a type would change, until told",
    async () => {
      await stampAs(beside, "production");
      await asEarlierDeclared(beside, "description");
      const type = (await earlierKey(beside)).type;

      const refused = await sync();

      expect(refused.status, refused.all).toBe(1);
      expect(refused.stderr).toContain("CORE_TABLES_NOT_RECONCILED");
      expect(refused.stderr).toMatch(
        /stamped production[^]*api_keys\.description \(type changes[^]*nextly_recent_items/
      );
      expect(refused.stderr).toContain("--production-database");
      expect(refused.stdout).not.toContain("completed");
      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect((await earlierKey(beside)).type).toBe(type);

      const told = await sync(["--production-database"]);

      expect(told.status, told.all).toBe(0);
      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await earlierKey(beside)).toMatchObject({
        type: expect.stringMatching(/^text$/i),
        row: { description: "kept" },
      });
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "leaves a database stamped production as it is where a delete rule would change, until told",
    async () => {
      const library = await withEarlierDeleteRules(beside);
      await stampAs(beside, "production");
      const earlier = await library.rules();
      expect(earlier.uploader).toBe("cascade");

      const refused = await sync();

      expect(refused.status, refused.all).toBe(1);
      expect(refused.stderr).toMatch(
        /stamped production[^]*media\.uploaded_by[^]*media_folders\.created_by[^]*nextly_recent_items/
      );
      expect(refused.stderr).toContain("--production-database");
      // Nothing else either, so the tables are never left between two versions.
      expect(await laterOnesMissing(beside)).toEqual(ALL_LATER_ONES);
      expect(await library.rules()).toEqual(earlier);

      const told = await sync(["--production-database"]);

      expect(told.status, told.all).toBe(0);
      expect(await laterOnesMissing(beside)).toEqual([]);
      expect(await library.rules()).toEqual({
        uploader: "set null",
        creator: "set null",
        creatorMayBeEmpty: true,
      });
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "adds what is missing to a database stamped production, and leaves its rows until told",
    async () => {
      await stampAs(beside, "production");
      await writeRowsOfBefore(beside);

      const run = await sync();

      expect(run.status, run.all).toBe(0);
      expect(await laterOnesMissing(beside)).toEqual([]);
      // Each run has a secret of its own, as another machine has.
      expect(await rowsOfBefore(beside)).toEqual(ROWS_OF_BEFORE);
      expect(run.all).toMatch(/1 webhook address not sealed/);
      expect(run.all).not.toContain("earlier-key");

      const told = await sync(["--production-database"]);

      expect(told.status, told.all).toBe(0);
      const rows = await rowsOfBefore(beside);
      expect(rows).toMatchObject({
        prefix: "https://hooks.example.com/services/",
        links: 0,
      });
      expect(rows.url).not.toContain("://");
      expect(told.all).not.toContain("earlier-key");
    },
    3 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "names what is missing and exits 1 where the tables cannot be changed",
    async () => {
      const limited = await limitedAccess(world, beside);
      try {
        const run = await sync([], limited.url);

        expect(run.status, run.all).toBe(1);
        expect(run.stderr).toContain("CORE_TABLES_NOT_RECONCILED");
        // MySQL keeps the tables made before the refusal; the others undo them with the rest.
        expect(run.stderr).toContain(
          dialect === "mysql" ? "api_keys.for_agent" : "nextly_recent_items"
        );
        expect(run.stdout).not.toContain("completed");
        // The sync is on file as failed, as every sync that ends early is.
        const runs = await beside.executeQuery<Record<string, unknown>>(
          "SELECT metadata FROM activity_log WHERE collection = 'system-runs'"
        );
        expect(
          runs.filter(row =>
            JSON.stringify(row).includes("CORE_TABLES_NOT_RECONCILED")
          )
        ).toHaveLength(1);
      } finally {
        await limited.remove();
      }

      // The lock it took is free again: with the cause gone, the next run takes it and finishes.
      if (dialect === "sqlite") {
        await beside.executeQuery(`DROP INDEX "nextly_recent_items"`);
      }
      const next = await sync();
      expect(next.status, next.all).toBe(0);
      expect(await laterOnesMissing(beside)).toEqual([]);
    },
    3 * NEXTLY_RUN_TIMEOUT
  );
});
