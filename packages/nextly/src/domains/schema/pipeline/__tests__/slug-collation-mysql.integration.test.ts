// An existing MySQL slug column made under the server's default collation
// (`utf8mb4_0900_ai_ci`, blind to accents and case) is moved to compare
// exactly (`utf8mb4_0900_bin`, binary and NO PAD) by the schema pipeline's own
// plan, and every address stored in it reads back byte for byte the same.
//
// What separates a correct upgrade from a plausible broken one: the stored
// bytes are compared before and after (not just the text a collation-blind
// comparison would call equal); after the upgrade an accent twin and a case
// twin of a stored address can be stored beside it, which the default
// collation's unique index refused; two addresses the default collation kept
// apart only by a trailing space (`tail`, `tail `) both survive the upgrade,
// which a PAD SPACE collation (`utf8mb4_bin`) would refuse as a duplicate; and
// a second apply plans nothing, so the change converges instead of repeating
// on every start. A column an earlier release already moved to `utf8mb4_bin`
// moves on once. Where a server's only exact collation pads trailing spaces,
// the apply is refused before anything changes, naming the entries.
// Auto-skips without TEST_MYSQL_URL.

import { randomBytes } from "node:crypto";

import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../../init/schema-snapshot-cache";
import { useServerCollation } from "../../../../lib/system-columns";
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
  // Two addresses only a trailing space tells apart, which the default
  // collation (NO PAD) keeps as two.
  "tail",
  "tail ",
];

/** The ids of the rows holding `tail` and `tail `. */
const TAIL = `e${String(STORED.indexOf("tail"))}`;
const TAIL_SPACE = `e${String(STORED.indexOf("tail "))}`;

/** Each server's answer for its exact collation, as its adapter reports it. */
const serverReporting = (
  exactCollation: { name: string; padsTrailingSpaces: boolean } | undefined
) => ({
  getCapabilities: () => ({
    dialect: "mysql",
    ...(exactCollation === undefined ? {} : { exactCollation }),
  }),
});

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
    const apply = (schema: DesiredSchema = desired) => {
      clearCachedSnapshot();
      clearLiveSnapshots();
      return pipeline().apply({
        desired: schema,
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

    /** The ids holding `slug` exactly, as a lookup by address reads them. */
    async function idsAt(slug: string): Promise<string[]> {
      const [rows] = (await pool
        .promise()
        .query(`SELECT id FROM ${TABLE} WHERE slug = ? ORDER BY id`, [
          slug,
        ])) as unknown as [Array<{ id: string }>];
      return rows.map(row => row.id);
    }

    /**
     * What an apply planned, counted by kind. `statementsExecuted` leaves out
     * the statements run before either route (a collation change among
     * them), so convergence is read from the plan.
     */
    const planned = (result: Awaited<ReturnType<typeof apply>>) =>
      result.success ? result.summary : undefined;
    const NOTHING = { added: 0, removed: 0, renamed: 0, changed: 0 };

    /**
     * The table as an earlier release left it: created by the pipeline, its
     * slug then put back to `collation`, under a unique index, holding every
     * address in STORED.
     */
    async function earlierTable(collation: string): Promise<void> {
      const p = pool.promise();
      await p.query(`DROP TABLE IF EXISTS ${TABLE}`);
      const first = await apply();
      expect(first.success).toBe(true);
      await p.query(
        `ALTER TABLE ${TABLE} MODIFY COLUMN slug varchar(255) COLLATE ${collation} NOT NULL`
      );
      expect(await slugCollation()).toBe(collation);
      const [indexes] = (await p.query(
        `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'slug' AND NON_UNIQUE = 0`,
        [TABLE]
      )) as unknown as [Array<{ name: string }>];
      expect(indexes.length).toBeGreaterThan(0);
      for (const [index, slug] of STORED.entries()) {
        // `utf8mb4_bin` holds `tail ` as `tail`, so a column an earlier
        // release moved to it can only have held one of them.
        if (collation === "utf8mb4_bin" && slug === "tail ") continue;
        await p.query(
          `INSERT INTO ${TABLE} (id, title, slug) VALUES (?, ?, ?)`,
          [`e${String(index)}`, `Entry ${String(index)}`, slug]
        );
      }
    }

    afterEach(() => {
      // Back to a server that has said nothing: the default exact collation.
      useServerCollation(serverReporting(undefined));
    });

    it("moves the column, keeps every stored address, and converges", async () => {
      await earlierTable("utf8mb4_0900_ai_ci");
      const p = pool.promise();
      // The default collation holds an accent twin as the same address.
      await expect(
        p.query(
          `INSERT INTO ${TABLE} (id, title, slug) VALUES ('twin', 'Cafe', 'cafe')`
        )
      ).rejects.toThrow(/Duplicate/);
      const before = await storedBytes();

      const upgraded = await apply();
      expect(upgraded.success).toBe(true);
      expect(planned(upgraded)).toEqual({ ...NOTHING, changed: 1 });
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");
      expect(await storedBytes()).toEqual(before);

      // `tail` and `tail ` are still two addresses, each opening its own entry.
      expect(await idsAt("tail")).toEqual([TAIL]);
      expect(await idsAt("tail ")).toEqual([TAIL_SPACE]);

      // Now an accent twin and a case twin are addresses of their own.
      await p.query(
        `INSERT INTO ${TABLE} (id, title, slug) VALUES ('twin', 'Cafe', 'cafe'), ('case', 'About us', 'about-us')`
      );
      expect(await idsAt("cafe")).toEqual(["twin"]);

      // A second apply finds nothing left to do.
      const again = await apply();
      expect(again.success).toBe(true);
      expect(again.success && again.statementsExecuted).toBe(0);
      expect(planned(again)).toEqual(NOTHING);
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");
    });

    it("keeps the slug exact through an apply drizzle-kit makes (a field added with an index)", async () => {
      // An added index is not one the pipeline emits itself, so the apply hands the table to
      // drizzle-kit, which restates every column of it as the Drizzle table declares it.
      const p = pool.promise();
      await p.query(`DROP TABLE IF EXISTS ${TABLE}`);
      const created = await apply();
      expect(created.success).toBe(true);
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");

      const withIndexedField: DesiredSchema = {
        ...desired,
        collections: {
          addresses: {
            ...desired.collections.addresses,
            fields: [{ name: "summary", type: "text", index: true }],
          },
        },
      };
      const added = await apply(withIndexedField);
      expect(added.success).toBe(true);
      const [summary] = (await p.query(
        `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'summary'`,
        [TABLE]
      )) as unknown as [Array<{ n: number }>];
      expect(Number(summary[0].n)).toBeGreaterThan(0);
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");

      // And the next apply finds nothing to do: the Drizzle table and the database agree.
      const again = await apply(withIndexedField);
      expect(again.success && again.statementsExecuted).toBe(0);
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");
    });

    it("moves a column an earlier release made utf8mb4_bin on once, keeping every address", async () => {
      await earlierTable("utf8mb4_bin");
      const before = await storedBytes();

      const upgraded = await apply();
      expect(upgraded.success).toBe(true);
      expect(planned(upgraded)).toEqual({ ...NOTHING, changed: 1 });
      expect(await slugCollation()).toBe("utf8mb4_0900_bin");
      expect(await storedBytes()).toEqual(before);

      // `tail ` is an address of its own now, beside `tail`.
      await pool
        .promise()
        .query(
          `INSERT INTO ${TABLE} (id, title, slug) VALUES ('space', 'Tail', 'tail ')`
        );
      expect(await idsAt("tail")).toEqual([TAIL]);
      expect(await idsAt("tail ")).toEqual(["space"]);

      const again = await apply();
      expect(again.success).toBe(true);
      expect(again.success && again.statementsExecuted).toBe(0);
      expect(planned(again)).toEqual(NOTHING);
    });

    it("refuses, changing nothing, where the server's exact collation pads trailing spaces", async () => {
      await earlierTable("utf8mb4_0900_ai_ci");
      const before = await storedBytes();
      // A server whose only exact collation pads, as MySQL 8.0.0 to 8.0.16.
      useServerCollation(
        serverReporting({ name: "utf8mb4_bin", padsTrailingSpaces: true })
      );

      const refused = await apply();

      expect(refused.success).toBe(false);
      const message = refused.success ? "" : (refused.error?.message ?? "");
      expect(message).toContain(`${TABLE}.slug`);
      expect(message).toContain('"tail" and "tail "');
      expect(message).toContain("Nothing has been changed");
      // Nothing moved, nothing rewritten.
      expect(await slugCollation()).toBe("utf8mb4_0900_ai_ci");
      expect(await storedBytes()).toEqual(before);

      // Once the entry's address is edited, the same server takes the change.
      await pool
        .promise()
        .query(`UPDATE ${TABLE} SET slug = 'tail-2' WHERE id = ?`, [
          TAIL_SPACE,
        ]);
      const applied = await apply();
      expect(applied.success).toBe(true);
      expect(await slugCollation()).toBe("utf8mb4_bin");
    });
  }
);
