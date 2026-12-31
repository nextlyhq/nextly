/**
 * The admin's listings and schema reads mark a collection and a Single removed
 * from code, with where each one's retirement stands, read from the real
 * database, the app's migrations folder and the migration ledger.
 *
 * Each case boots the app with the two declared, then boots again on the same
 * database with them removed from the configuration, as a deploy of the edited
 * configuration does, and stages one state:
 *
 * - their tables kept and no migration dropping them;
 * - a written migration dropping each, not applied;
 * - an applied migration that dropped each main table, the registry rows still
 *   there, with no snapshot recording the drop (half-retired) and with the
 *   snapshots that record it (its retirement unfinished);
 * - an attempt to apply the drop that stopped part way, after each of its
 *   drops, held to the refusal the migrate commands make;
 * - each main table dropped by hand, with no migration dropping it and with
 *   one not applied.
 *
 * A collection and a Single the configuration still declares are read beside
 * them, unmarked.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  createDatabaseStatement,
  dropDatabaseStatement,
} from "../../../database/test-database-ddl";
import { clearServices } from "../../../di/register";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { setHandlerConfig } from "../../../route-handler/auth-handler";
import { ServiceContainer } from "../../../services/index";
import { _resetEnvCache } from "../../../shared/lib/env";
import { ensureSchemaEventsTable } from "../../schema/events/schema-events-ddl";
import { SchemaEventsRepository } from "../../schema/events/schema-events-repository";
import { checksumOf } from "../../schema/migrate/applied-checksums";
import { parseSqlSections } from "../../schema/migrate/sql-sections";
import {
  marksNoTransaction,
  NO_TRANSACTION_MARKER,
} from "../../schema/migrate/split-sql";
import { refuseUnresolvedAttempts } from "../../schema/migrate/unresolved-attempt";

const REMOVED = { collection: "rs_pages", single: "rs_banner" } as const;
const DECLARED = { collection: "rs_posts", single: "rs_settings" } as const;

const page = (slug: string) =>
  defineCollection({ slug, fields: [text({ name: "title" })] });
const banner = (slug: string) =>
  defineSingle({ slug, fields: [text({ name: "headline" })] });

const WITH_REMOVED = {
  collections: [page(REMOVED.collection), page(DECLARED.collection)],
  singles: [banner(REMOVED.single), banner(DECLARED.single)],
};
const AFTER_REMOVAL = {
  collections: [page(DECLARED.collection)],
  singles: [banner(DECLARED.single)],
};

const SERVER_URL_ENV = {
  postgresql: "TEST_POSTGRES_URL",
  mysql: "TEST_MYSQL_URL",
} as const;

interface CaseDatabase {
  adapter: DrizzleAdapter;
  close(): Promise<void>;
}

/**
 * A database both boots of a case connect to: a throwaway one on PostgreSQL
 * and MySQL, and one in-memory SQLite connection.
 */
async function openDatabase(dialect: TestDialect): Promise<CaseDatabase> {
  if (dialect === "sqlite") {
    vi.stubEnv("DB_DIALECT", "sqlite");
    _resetEnvCache();
    const adapter = (await createAdapter({
      type: "sqlite",
      memory: true,
    } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
    return { adapter, close: () => adapter.disconnect() };
  }
  const serverUrl = process.env[SERVER_URL_ENV[dialect]];
  if (!serverUrl) throw new Error(`${SERVER_URL_ENV[dialect]} is not set`);
  const name = `nextly_rs_${randomBytes(8).toString("hex")}`;
  vi.stubEnv("DATABASE_URL", serverUrl);
  vi.stubEnv("DB_DIALECT", dialect);
  _resetEnvCache();
  const server = await createAdapter({ type: dialect, url: serverUrl });
  await server.executeQuery(createDatabaseStatement(dialect, name));
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  vi.stubEnv("DATABASE_URL", url.toString());
  _resetEnvCache();
  const adapter = (await createAdapter({
    type: dialect,
    url: url.toString(),
  })) as unknown as DrizzleAdapter;
  return {
    adapter,
    async close() {
      await adapter.disconnect().catch(() => {});
      await server.executeQuery(dropDatabaseStatement(dialect, name));
      await server.disconnect();
    },
  };
}

let current: TestNextly | undefined;

async function boot(
  database: CaseDatabase,
  declared: typeof WITH_REMOVED
): Promise<void> {
  clearServices();
  current = await createTestNextly({
    adapter: database.adapter as never,
    collections: declared.collections,
    singles: declared.singles,
  });
}

type Body = Record<string, unknown>;

async function bodyOf(result: unknown): Promise<Body> {
  return (await (result as Response).json()) as Body;
}

/** What the four reads the admin makes say of one slug of each kind. */
async function marksOf(slugs: { collection: string; single: string }) {
  const adapter = current!.adapter;
  const collections = (
    await bodyOf(
      await dispatchCollections(
        new ServiceContainer(adapter),
        "listCollections",
        { limit: "100" } as never,
        undefined
      )
    )
  ).items as Body[];
  const singles = (
    await bodyOf(await dispatchSingles("listSingles", {} as never, undefined))
  ).items as Body[];
  const collectionSchema = await bodyOf(
    await dispatchCollections(
      new ServiceContainer(adapter),
      "getCollection",
      { collectionName: slugs.collection } as never,
      undefined
    )
  );
  const singleSchema = await bodyOf(
    await dispatchSingles(
      "getSingleSchema",
      { slug: slugs.single } as never,
      undefined
    )
  );
  const pick = (row: Body | undefined) => ({
    removedFromCode: row?.removedFromCode,
    removedFromCodeState: row?.removedFromCodeState,
  });
  return {
    collectionListed: pick(collections.find(c => c.slug === slugs.collection)),
    collectionSchema: pick(collectionSchema),
    singleListed: pick(singles.find(s => s.slug === slugs.single)),
    singleSchema: pick(singleSchema),
    tables: {
      collection: collectionSchema.tableName as string,
      single: singleSchema.tableName as string,
    },
  };
}

/** A table name quoted as the dialect quotes one. */
function quoted(dialect: TestDialect, table: string): string {
  return dialect === "mysql" ? `\`${table}\`` : `"${table}"`;
}

describe.each(getConfiguredTestDialects())(
  "the admin's mark on a collection and a Single removed from code (%s)",
  dialect => {
    let database: CaseDatabase | undefined;
    let migrationsDir = "";
    let tables = { collection: "", single: "" };

    /** An app migration's text whose UP drops both removed entities' main tables. */
    function dropText(options: { transaction?: boolean } = {}): string {
      return [
        ...(options.transaction === false ? [NO_TRANSACTION_MARKER] : []),
        "-- UP",
        `DROP TABLE ${quoted(dialect, tables.collection)};`,
        `DROP TABLE ${quoted(dialect, tables.single)};`,
        "",
        "-- DOWN",
        "SELECT 1;",
        "",
      ].join("\n");
    }

    /** Write that migration, and answer its text. */
    async function writeDrop(
      file: string,
      options: { transaction?: boolean } = {}
    ): Promise<string> {
      const content = dropText(options);
      await writeFile(join(migrationsDir, file), content);
      return content;
    }

    async function dropTables(...names: string[]): Promise<void> {
      for (const name of names) {
        await database!.adapter.executeQuery(
          `DROP TABLE ${quoted(dialect, name)}`
        );
      }
    }

    /** Record an attempt to apply `file` in the ledger, as `nextly migrate` does. */
    async function recordAttempt(
      file: string,
      outcome: "applied" | "failed" | "none",
      content: string
    ): Promise<void> {
      const adapter = database!.adapter;
      await ensureSchemaEventsTable(adapter);
      const repo = new SchemaEventsRepository(adapter.getDrizzle(), dialect);
      const id = await repo.recordStart({
        eventType: "file_apply",
        source: "cli-migrate",
        filename: file,
        sha256: checksumOf(content),
      });
      if (outcome === "applied") await repo.markApplied(id, {});
      else if (outcome === "failed") {
        await repo.markFailed(id, { errorJson: { message: "stopped" } });
      }
    }

    /**
     * Write the snapshot of migration `base`, recording `collections` and
     * `singles` as declared by the app's code.
     */
    async function writeSnapshot(
      base: string,
      declared: { collections: string[]; singles: string[] }
    ): Promise<void> {
      const recorded = (slugs: string[]) =>
        Object.fromEntries(
          slugs.map(slug => [
            slug,
            { source: "code", settings: { slug, fields: [] } },
          ])
        );
      await mkdir(join(migrationsDir, "meta"), { recursive: true });
      await writeFile(
        join(migrationsDir, "meta", `${base}.snapshot.json`),
        JSON.stringify({
          version: 1,
          migrationHash: "a".repeat(64),
          snapshot: { tables: [] },
          entities: {
            collections: recorded(declared.collections),
            singles: recorded(declared.singles),
            fieldGroups: {},
          },
        })
      );
    }

    /** Each kind's state, the listing and the schema read agreeing on it. */
    async function statesOf(): Promise<{
      collection: unknown;
      single: unknown;
    }> {
      const marks = await marksOf(REMOVED);
      expect(marks.collectionSchema).toEqual(marks.collectionListed);
      expect(marks.singleSchema).toEqual(marks.singleListed);
      expect(marks.collectionListed.removedFromCode).toBe(true);
      expect(marks.singleListed.removedFromCode).toBe(true);
      return {
        collection: marks.collectionListed.removedFromCodeState,
        single: marks.singleListed.removedFromCodeState,
      };
    }

    /** Whether the migrate commands refuse to run beside the ledger as it stands. */
    async function migrateRefuses(
      file: string,
      content: string
    ): Promise<boolean> {
      const { upSql, downSql } = parseSqlSections(content);
      try {
        await refuseUnresolvedAttempts({
          files: [
            {
              filename: file,
              upSql,
              downSql,
              transaction: !marksNoTransaction(content),
              checksum: checksumOf(content),
            },
          ],
          rows: await new SchemaEventsRepository(
            database!.adapter.getDrizzle(),
            dialect
          ).listFileApplies(),
          dialect,
          readLive: () => Promise.reject(new Error("not read here")),
          command: "nextly migrate",
        });
        return false;
      } catch (error) {
        expect(error).toMatchObject({
          code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
        });
        return true;
      }
    }

    beforeEach(async () => {
      database = await openDatabase(dialect);
      migrationsDir = await mkdtemp(join(tmpdir(), "removed-state-int-"));
      await boot(database, WITH_REMOVED);
      await boot(database, AFTER_REMOVAL);
      setHandlerConfig({ db: { migrationsDir } } as never);
      tables = (await marksOf(REMOVED)).tables;
    }, 120_000);

    afterEach(async () => {
      clearServices();
      current = undefined;
      await database?.close();
      database = undefined;
      await rm(migrationsDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
      _resetEnvCache();
    });

    it("names migrate:create while their tables exist and no migration drops them", async () => {
      const marks = await marksOf(REMOVED);
      const expected = {
        removedFromCode: true,
        removedFromCodeState: { state: "not-dropped" },
      };
      expect(marks.collectionListed).toEqual(expected);
      expect(marks.collectionSchema).toEqual(expected);
      expect(marks.singleListed).toEqual(expected);
      expect(marks.singleSchema).toEqual(expected);

      // A declared collection and Single are read as before, unmarked.
      const kept = await marksOf(DECLARED);
      for (const read of [
        kept.collectionListed,
        kept.collectionSchema,
        kept.singleListed,
        kept.singleSchema,
      ]) {
        expect(read).toEqual({
          removedFromCode: undefined,
          removedFromCodeState: undefined,
        });
      }
    }, 120_000);

    it("names the written drop while it is unapplied and their main tables exist", async () => {
      const file = "20261027_120000_drop_removed.sql";
      await writeDrop(file);

      const marks = await marksOf(REMOVED);
      const expected = {
        removedFromCode: true,
        removedFromCodeState: { state: "drop-pending", migration: file },
      };
      expect(marks.collectionListed).toEqual(expected);
      expect(marks.collectionSchema).toEqual(expected);
      expect(marks.singleListed).toEqual(expected);
      expect(marks.singleSchema).toEqual(expected);
    }, 120_000);

    it("is half-retired once an applied migration dropped their main tables", async () => {
      const file = "20261027_120000_drop_removed.sql";
      const content = await writeDrop(file);
      await dropTables(tables.collection, tables.single);
      await recordAttempt(file, "applied", content);

      const marks = await marksOf(REMOVED);
      const expected = {
        removedFromCode: true,
        removedFromCodeState: { state: "half-retired" },
      };
      expect(marks.collectionListed).toEqual(expected);
      expect(marks.collectionSchema).toEqual(expected);
      expect(marks.singleListed).toEqual(expected);
      expect(marks.singleSchema).toEqual(expected);
    }, 120_000);

    // A migration's state is its latest outcome, as every reader of the ledger
    // takes it: an attempt that fails after the drop was applied leaves it
    // applied, so the entity is still half-retired, not stopped.
    it("stays half-retired when an attempt fails after the drop was applied", async () => {
      const file = "20261027_120000_drop_removed.sql";
      const content = await writeDrop(file);
      await dropTables(tables.collection, tables.single);
      await recordAttempt(file, "applied", content);
      // Newer than the outcome, so a reader of the newest row would see it.
      await new Promise(resolve => setTimeout(resolve, 20));
      await recordAttempt(file, "failed", content);

      const marks = await marksOf(REMOVED);
      const expected = {
        removedFromCode: true,
        removedFromCodeState: { state: "half-retired" },
      };
      expect(marks.collectionListed).toEqual(expected);
      expect(marks.singleSchema).toEqual(expected);
    }, 120_000);

    it("names nextly migrate once the applied snapshots record the drop its registry rows still stand after", async () => {
      const made = "20261026_120000_make_removed";
      const dropped = "20261027_120000_drop_removed";
      const content = await writeDrop(`${dropped}.sql`);
      await writeSnapshot(made, {
        collections: [REMOVED.collection, DECLARED.collection],
        singles: [REMOVED.single, DECLARED.single],
      });
      await writeSnapshot(dropped, {
        collections: [DECLARED.collection],
        singles: [DECLARED.single],
      });
      await recordAttempt(`${made}.sql`, "applied", "");

      // The control: its snapshot is there, but the drop is not applied yet.
      const pending = { state: "drop-pending", migration: `${dropped}.sql` };
      expect(await statesOf()).toEqual({
        collection: pending,
        single: pending,
      });

      await dropTables(tables.collection, tables.single);
      await recordAttempt(`${dropped}.sql`, "applied", content);
      const unfinished = {
        state: "retirement-unfinished",
        migration: `${dropped}.sql`,
      };
      expect(await statesOf()).toEqual({
        collection: unfinished,
        single: unfinished,
      });

      // A newest snapshot that cannot be read: what migrate would do is unknown.
      await writeFile(
        join(migrationsDir, "meta", `${dropped}.snapshot.json`),
        "{"
      );
      expect(await statesOf()).toEqual({
        collection: { state: "other" },
        single: { state: "other" },
      });
    }, 120_000);

    it("says a main table dropped by hand is lost, with no drop written and with one not applied", async () => {
      await dropTables(tables.collection, tables.single);
      const lost = {
        collection: { state: "table-lost" },
        single: { state: "table-lost" },
      };
      expect(await statesOf()).toEqual(lost);

      await writeDrop("20261027_120000_drop_removed.sql");
      expect(await statesOf()).toEqual(lost);
    }, 120_000);

    it("names migrate:resolve after an attempt stopped between its drops, saying which main tables are left", async () => {
      // Outside a transaction, so each drop stays wherever the attempt stops,
      // on every dialect; on MySQL it does inside one too.
      const file = "20261027_120000_drop_removed.sql";
      const content = await writeDrop(file, {
        transaction: dialect === "mysql",
      });
      const stopped = (mainTablePresent: boolean) => ({
        state: "attempt-stopped",
        migration: file,
        mainTablePresent,
      });
      await recordAttempt(file, "none", content);
      expect(await statesOf()).toEqual({
        collection: stopped(true),
        single: stopped(true),
      });
      await dropTables(tables.collection);
      expect(await statesOf()).toEqual({
        collection: stopped(false),
        single: stopped(true),
      });
      await dropTables(tables.single);
      expect(await statesOf()).toEqual({
        collection: stopped(false),
        single: stopped(false),
      });
    }, 120_000);

    it.each([
      { transaction: true, sameText: true },
      { transaction: true, sameText: false },
      { transaction: false, sameText: true },
      { transaction: false, sameText: false },
    ])(
      "names migrate:resolve exactly where the migrate commands refuse (transaction $transaction, same text $sameText)",
      async ({ transaction, sameText }) => {
        const file = "20261027_120000_drop_removed.sql";
        const content = await writeDrop(file, { transaction });
        await recordAttempt(
          file,
          "failed",
          sameText ? content : `${content}-- since edited\n`
        );
        const refuses = await migrateRefuses(file, content);
        // Only an attempt in a transaction the database undid whole is run again.
        expect(refuses).toBe(!(transaction && sameText && dialect !== "mysql"));
        const expected = refuses
          ? {
              state: "attempt-stopped",
              migration: file,
              mainTablePresent: true,
            }
          : { state: "drop-pending", migration: file };
        expect(await statesOf()).toEqual({
          collection: expected,
          single: expected,
        });
      },
      120_000
    );
  }
);
