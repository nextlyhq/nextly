/**
 * An index added to a core table reaches an EXISTING database.
 *
 * 🔴 It did not. `getCoreSchema()` built each core table through
 * `drizzleTableToTableSpec()`, which omitted indexes, and `diffIndexes` skips
 * any table whose `indexes` is `undefined` — so an index-only release produced
 * no operations, `reconcileCore` returned `changed: false` before reaching the
 * push, and only databases created AFTER the release ever got the index. Every
 * upgraded installation kept the behaviour the index existed to remove, and
 * nothing anywhere reported a difference: the declaration was present, the
 * schema test passed, and `nextly migrate` said the core schema was up to date.
 *
 * The drop-and-reconcile shape is the point. Asserting that a fresh database
 * has the index proves nothing about this, because a fresh database is created
 * by the push and always had it — the failing case is a database that exists,
 * is otherwise current, and is missing exactly one index.
 *
 * Each dialect gets its own database for the reason the idempotency suite
 * beside this one gives: the property is about a database nothing else has
 * touched.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { createPool } from "mysql2";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { getSchemaEventsDdl } from "../events/schema-events-ddl";

import { reconcileCore } from "./core-reconcile";

const DB_NAME = "nextly_core_index";
/**
 * The indexes checked, each on its own core table: the pending-edits index,
 * and the users' avatar index the media library's Unused view reads.
 */
const INDEXES = [
  { index: "nextly_versions_pending_edits_idx", table: "nextly_versions" },
  { index: "users_image_idx", table: "users" },
] as const;

/** The indexes the live database reports on `nextly_versions`. */
async function liveIndexes(
  adapter: { executeQuery: (sql: string) => Promise<unknown> },
  dialect: "postgresql" | "mysql",
  table: string
): Promise<string[]> {
  const sql =
    dialect === "postgresql"
      ? `SELECT indexname AS name FROM pg_indexes WHERE tablename = '${table}'`
      : `SELECT DISTINCT index_name AS name FROM information_schema.statistics
         WHERE table_schema = DATABASE() AND table_name = '${table}'`;
  const rows = (await adapter.executeQuery(sql)) as unknown;
  const list = Array.isArray(rows)
    ? rows
    : ((rows as { rows?: unknown[] }).rows ?? []);
  return (Array.isArray(list[0]) ? (list[0] as unknown[]) : list).map(row =>
    String((row as { name?: string; NAME?: string }).name ?? "")
  );
}

/**
 * Reconcile, remove the index behind the differ's back, reconcile again.
 *
 * Returns what the second reconcile reported and whether the index came back,
 * because both matter and only together: an index restored by a run that
 * reported `changed: false` would mean something else put it there.
 */
async function dropThenReconcile(
  url: string,
  dialect: "postgresql" | "mysql",
  { index, table }: (typeof INDEXES)[number]
): Promise<{ before: boolean; reported: boolean; after: boolean }> {
  const prevUrl = process.env.DATABASE_URL;
  const prevDialect = process.env.DB_DIALECT;
  const restoreEnv = (): void => {
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
    if (prevDialect === undefined) delete process.env.DB_DIALECT;
    else process.env.DB_DIALECT = prevDialect;
  };

  let adapter: Awaited<ReturnType<typeof createAdapter>> | undefined;
  try {
    process.env.DATABASE_URL = url;
    process.env.DB_DIALECT = dialect;
    const connected = await createAdapter({
      type: dialect,
      url,
    } as Parameters<typeof createAdapter>[0]);
    adapter = connected;

    const ensureLedger = async (): Promise<void> => {
      if (await connected.tableExists("nextly_schema_events")) return;
      for (const stmt of getSchemaEventsDdl(dialect)) {
        await connected.executeQuery(stmt);
      }
    };
    const run = (): Promise<{ changed: boolean }> =>
      reconcileCore({
        db: connected.getDrizzle(),
        dialect,
        logger: { info: () => {}, warn: () => {} },
        ensureLedger,
      });

    await run();
    // The control: the database this test then breaks must have had the index,
    // or "it came back" would be a claim about an index that was never there.
    const before = (await liveIndexes(connected, dialect, table)).includes(
      index
    );

    await connected.executeQuery(
      dialect === "postgresql"
        ? `DROP INDEX "${index}"`
        : `DROP INDEX ${index} ON ${table}`
    );

    const reported = (await run()).changed;
    const after = (await liveIndexes(connected, dialect, table)).includes(
      index
    );
    return { before, reported, after };
  } finally {
    await adapter?.disconnect?.();
    restoreEnv();
  }
}

describe.skipIf(!process.env.TEST_POSTGRES_URL)(
  "core index reconciliation (postgresql)",
  () => {
    it.each(INDEXES)(
      "restores $index missing from an existing database",
      async target => {
        const admin = new Pool({
          connectionString: process.env.TEST_POSTGRES_URL,
        });
        try {
          await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
          await admin.query(`CREATE DATABASE ${DB_NAME}`);
          const url = new URL(process.env.TEST_POSTGRES_URL as string);
          url.pathname = `/${DB_NAME}`;
          const outcome = await dropThenReconcile(
            url.toString(),
            "postgresql",
            target
          );
          expect(outcome).toEqual({
            before: true,
            reported: true,
            after: true,
          });
        } finally {
          await admin
            .query(`DROP DATABASE IF EXISTS ${DB_NAME}`)
            .catch(() => {});
          await admin.end();
        }
      },
      60_000
    );
  }
);

/** The definition PostgreSQL prints for an index, or "" when it is missing. */
async function pgIndexDef(
  adapter: { executeQuery: (sql: string) => Promise<unknown> },
  index: string
): Promise<string> {
  const rows = (await adapter.executeQuery(
    `SELECT indexdef AS def FROM pg_indexes WHERE indexname = '${index}'`
  )) as unknown;
  const list = Array.isArray(rows)
    ? rows
    : ((rows as { rows?: unknown[] }).rows ?? []);
  return String((list[0] as { def?: string } | undefined)?.def ?? "");
}

describe.skipIf(!process.env.TEST_POSTGRES_URL)(
  "the avatar index on postgresql",
  () => {
    // `users.image` is unbounded text on PostgreSQL. A B-tree entry must fit
    // about a third of a page (2,704 bytes), so a B-tree here would refuse to
    // store a longer avatar address, and refuse to build over one already
    // stored. Random hex barely compresses, so 20,000 characters stay far
    // past that bound after PostgreSQL's own compression.
    it("is a hash index, fresh and restored, and stores an avatar address of any length", async () => {
      const admin = new Pool({
        connectionString: process.env.TEST_POSTGRES_URL,
      });
      const prevUrl = process.env.DATABASE_URL;
      const prevDialect = process.env.DB_DIALECT;
      let adapter: Awaited<ReturnType<typeof createAdapter>> | undefined;
      let closeDirect: () => Promise<void> = async () => {};
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
        await admin.query(`CREATE DATABASE ${DB_NAME}`);
        const url = new URL(process.env.TEST_POSTGRES_URL as string);
        url.pathname = `/${DB_NAME}`;
        process.env.DATABASE_URL = url.toString();
        process.env.DB_DIALECT = "postgresql";
        const connected = await createAdapter({
          type: "postgresql",
          url: url.toString(),
        } as Parameters<typeof createAdapter>[0]);
        adapter = connected;
        const run = () =>
          reconcileCore({
            db: connected.getDrizzle(),
            dialect: "postgresql",
            logger: { info: () => {}, warn: () => {} },
            ensureLedger: async () => {
              if (await connected.tableExists("nextly_schema_events")) return;
              for (const stmt of getSchemaEventsDdl("postgresql")) {
                await connected.executeQuery(stmt);
              }
            },
          });
        // Written with plain SQL: this bare adapter has no table registry, so
        // its insert helpers refuse every table.
        const direct = new Pool({ connectionString: url.toString() });
        const longAvatar = async (): Promise<void> => {
          const now = new Date();
          await direct.query(
            `INSERT INTO users (id, email, image, is_active, created_at, updated_at)
             VALUES ($1, $2, $3, false, $4, $4)`,
            [
              randomUUID(),
              `${randomUUID()}@example.com`,
              `https://avatars.example.com/${randomBytes(10_000).toString("hex")}.png`,
              now,
            ]
          );
        };
        closeDirect = () => direct.end();

        await run();
        await expect(longAvatar()).resolves.not.toThrow();
        expect(await pgIndexDef(connected, "users_image_idx")).toMatch(
          /USING hash \(image\)/
        );

        // An existing database that lacks it gets it back the same way, over
        // the long address already stored.
        await connected.executeQuery(`DROP INDEX "users_image_idx"`);
        expect((await run()).changed).toBe(true);
        expect(await pgIndexDef(connected, "users_image_idx")).toMatch(
          /USING hash \(image\)/
        );
        await expect(longAvatar()).resolves.not.toThrow();
      } finally {
        await closeDirect();
        await adapter?.disconnect?.();
        if (prevUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = prevUrl;
        if (prevDialect === undefined) delete process.env.DB_DIALECT;
        else process.env.DB_DIALECT = prevDialect;
        await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`).catch(() => {});
        await admin.end();
      }
    }, 60_000);
  }
);

describe.skipIf(!process.env.TEST_MYSQL_URL)(
  "core index reconciliation (mysql)",
  () => {
    it.each(INDEXES)(
      "restores $index missing from an existing database",
      async target => {
        const admin = createPool({
          uri: process.env.TEST_MYSQL_URL as string,
          multipleStatements: false,
        }).promise();
        try {
          await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
          await admin.query(`CREATE DATABASE ${DB_NAME}`);
          const url = new URL(process.env.TEST_MYSQL_URL as string);
          url.pathname = `/${DB_NAME}`;
          const outcome = await dropThenReconcile(
            url.toString(),
            "mysql",
            target
          );
          expect(outcome).toEqual({
            before: true,
            reported: true,
            after: true,
          });
        } finally {
          await admin
            .query(`DROP DATABASE IF EXISTS ${DB_NAME}`)
            .catch(() => {});
          await admin.end();
        }
      },
      60_000
    );
  }
);
