// An existing MySQL slug column made under the server's default collation
// (`utf8mb4_0900_ai_ci`, blind to accents and case) is moved to compare
// exactly (`utf8mb4_bin`) by the schema pipeline's own plan, and every
// address stored in it reads back byte for byte the same.
//
// What separates a correct upgrade from a plausible broken one: the stored
// bytes are compared before and after (not just the text a collation-blind
// comparison would call equal); after the upgrade an accent twin and a case
// twin of a stored address can be stored beside it, which the default
// collation's unique index refused; and a second apply plans nothing, so the
// change converges instead of repeating on every start. Auto-skips without
// TEST_MYSQL_URL.

import { randomBytes } from "node:crypto";

import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../../init/schema-snapshot-cache";
import { DrizzleStatementExecutor } from "../../services/drizzle-statement-executor";
import { RealClassifier } from "../classifier/classifier";
import { RealPreCleanupExecutor } from "../pre-cleanup/executor";
import { PushSchemaPipeline } from "../pushschema-pipeline";
import {
  noopMigrationJournal,
  noopNotifier,
  noopPreRenameExecutor,
  noopPromptDispatcher,
} from "../pushschema-pipeline-stubs";
import { RegexRenameDetector } from "../rename-detector";
import type { DesiredSchema } from "../types";

const MYSQL_URL = process.env.TEST_MYSQL_URL;
// A database of the run's own, so the test never touches one it did not make.
const DB_NAME = `nextly_slug_collation_${randomBytes(16).toString("hex")}`;
const TABLE = "dc_addresses_my";

/** Every address an earlier release could have stored. */
const STORED = [
  "plain-ascii",
  "with_underscore",
  "guides/getting-started",
  "About-Us",
  "café",
  "ہمارے-بارے-میں",
];

describe.skipIf(!MYSQL_URL)(
  "MySQL slug columns compare exactly after an upgrade",
  () => {
    let bootstrap: Pool;
    let pool: Pool;
    // Held as the executor's own parameter type: naming drizzle's generic
    // makes two structurally identical instantiations collide under the
    // type check, as the other MySQL pipeline suites note.
    let db: unknown;

    beforeAll(async () => {
      bootstrap = createPool({ uri: MYSQL_URL });
      await bootstrap
        .promise()
        .query(
          `CREATE DATABASE ${DB_NAME} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
        );
      const url = new URL(MYSQL_URL as string);
      url.pathname = `/${DB_NAME}`;
      pool = createPool({ uri: url.toString(), charset: "utf8mb4" });
      db = drizzle({ client: pool });
    });

    afterAll(async () => {
      await new Promise<void>(res => pool.end(() => res()));
      await bootstrap
        .promise()
        .query(`DROP DATABASE IF EXISTS ${DB_NAME}`)
        .catch(() => {});
      await new Promise<void>(res => bootstrap.end(() => res()));
    });

    const pipeline = () =>
      new PushSchemaPipeline({
        executor: new DrizzleStatementExecutor("mysql", db),
        renameDetector: new RegexRenameDetector(),
        classifier: new RealClassifier(),
        promptDispatcher: noopPromptDispatcher,
        preRenameExecutor: noopPreRenameExecutor,
        preCleanupExecutor: new RealPreCleanupExecutor(),
        migrationJournal: noopMigrationJournal,
        notifier: noopNotifier,
        // No adapter: the apply runs on `db` alone, as the other pipeline
        // integration suites do.
        adapter: undefined,
      });

    const desired: DesiredSchema = {
      collections: {
        addresses: {
          slug: "addresses",
          tableName: TABLE,
          fields: [],
        },
      },
      singles: {},
      components: {},
    };

    // Each apply as a fresh start makes it: an upgraded process starts with
    // no record of the schema it last applied.
    const apply = () => {
      clearCachedSnapshot();
      clearLiveSnapshots();
      return pipeline().apply({
        desired,
        db,
        dialect: "mysql",
        source: "code",
        promptChannel: "terminal",
        databaseName: DB_NAME,
      });
    };

    /** Each stored address's bytes, by id. */
    async function storedBytes(): Promise<Record<string, string>> {
      const [rows] = (await pool
        .promise()
        .query(
          `SELECT id, HEX(slug) AS bytes FROM ${TABLE} ORDER BY id`
        )) as unknown as [Array<{ id: string; bytes: string }>];
      return Object.fromEntries(rows.map(row => [row.id, row.bytes]));
    }

    async function slugCollation(): Promise<string> {
      const [rows] = (await pool.promise().query(
        `SELECT COLLATION_NAME AS name FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'slug'`,
        [TABLE]
      )) as unknown as [Array<{ name: string }>];
      return rows[0]?.name ?? "";
    }

    it("moves the column, keeps every stored address, and converges", async () => {
      // The table as an earlier release created it: the slug takes the
      // server's default collation, under a unique index.
      const first = await apply();
      expect(first.success).toBe(true);
      const p = pool.promise();
      await p.query(
        `ALTER TABLE ${TABLE} MODIFY COLUMN slug varchar(255) COLLATE utf8mb4_0900_ai_ci NOT NULL`
      );
      expect(await slugCollation()).toBe("utf8mb4_0900_ai_ci");
      const [indexes] = (await p.query(
        `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'slug' AND NON_UNIQUE = 0`,
        [TABLE]
      )) as unknown as [Array<{ name: string }>];
      expect(indexes.length).toBeGreaterThan(0);
      for (const [index, slug] of STORED.entries()) {
        await p.query(
          `INSERT INTO ${TABLE} (id, title, slug) VALUES (?, ?, ?)`,
          [`e${String(index)}`, `Entry ${String(index)}`, slug]
        );
      }
      // The default collation holds an accent twin as the same address.
      await expect(
        p.query(
          `INSERT INTO ${TABLE} (id, title, slug) VALUES ('twin', 'Cafe', 'cafe')`
        )
      ).rejects.toThrow(/Duplicate/);
      const before = await storedBytes();

      const upgraded = await apply();
      expect(upgraded.success).toBe(true);
      expect(await slugCollation()).toBe("utf8mb4_bin");
      expect(await storedBytes()).toEqual(before);

      // Now an accent twin and a case twin are addresses of their own.
      await p.query(
        `INSERT INTO ${TABLE} (id, title, slug) VALUES ('twin', 'Cafe', 'cafe'), ('case', 'About us', 'about-us')`
      );
      const [found] = (await p.query(
        `SELECT id FROM ${TABLE} WHERE slug = ? ORDER BY id`,
        ["cafe"]
      )) as unknown as [Array<{ id: string }>];
      expect(found.map(row => row.id)).toEqual(["twin"]);

      // A second apply finds nothing left to do.
      const again = await apply();
      expect(again.success).toBe(true);
      expect(again.success && again.statementsExecuted).toBe(0);
      expect(await slugCollation()).toBe("utf8mb4_bin");
    });
  }
);
