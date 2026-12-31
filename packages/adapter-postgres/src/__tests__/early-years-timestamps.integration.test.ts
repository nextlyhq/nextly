// A `timestamp` and a `timestamptz` value in the years 1–99 read back through this adapter as
// written, on a plain select and on a relational read, whose rows come back as JSON.
//
// Both column kinds were stored correctly and read back about 2000 years later: 0001-01-01 as
// 2001-01-01. The year 100 and later read right, and are kept here to show they still do.
//
// Over tables of this file's own (`eyt_`). Self-skips when TEST_POSTGRES_URL is unset.

import { defineRelations } from "drizzle-orm";
import { integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPostgresAdapter, type PostgresAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_POSTGRES_URL;

const parents = pgTable("eyt_parents", {
  id: integer("id").primaryKey(),
});
const moments = pgTable("eyt_moments", {
  id: integer("id").primaryKey(),
  parentId: integer("parent_id").notNull(),
  plain: timestamp("plain", { withTimezone: false, mode: "date" }).notNull(),
  zoned: timestamp("zoned", { withTimezone: true, mode: "date" }).notNull(),
});
const relations = defineRelations({ parents, moments }, r => ({
  parents: {
    moments: r.many.moments({ from: r.parents.id, to: r.moments.parentId }),
  },
}));

const WRITTEN = [
  "0001-01-01T00:00:00.000Z",
  "0099-06-01T12:34:56.000Z",
  "0100-01-01T00:00:00.000Z",
];

describe.skipIf(!TEST_DB_URL)(
  "early-year timestamps read through the adapter",
  () => {
    let adapter: PostgresAdapter;

    beforeAll(async () => {
      adapter = createPostgresAdapter({ url: TEST_DB_URL!, pool: { max: 2 } });
      await adapter.connect();
      await adapter.executeQuery(`DROP TABLE IF EXISTS "eyt_moments"`);
      await adapter.executeQuery(`DROP TABLE IF EXISTS "eyt_parents"`);
      await adapter.executeQuery(
        `CREATE TABLE "eyt_parents" ("id" integer PRIMARY KEY)`
      );
      await adapter.executeQuery(
        `CREATE TABLE "eyt_moments" ("id" integer PRIMARY KEY, "parent_id" integer NOT NULL, "plain" timestamp NOT NULL, "zoned" timestamptz NOT NULL)`
      );
      const db = adapter.getDrizzle();
      await db.insert(parents).values({ id: 1 });
      await db.insert(moments).values(
        WRITTEN.map((iso, index) => ({
          id: index + 1,
          parentId: 1,
          plain: new Date(iso),
          zoned: new Date(iso),
        }))
      );
    });

    afterAll(async () => {
      if (!adapter) return;
      await adapter.executeQuery(`DROP TABLE IF EXISTS "eyt_moments"`);
      await adapter.executeQuery(`DROP TABLE IF EXISTS "eyt_parents"`);
      await adapter.disconnect();
    });

    it("stores each value as written", async () => {
      const rows = await adapter.executeQuery<{ plain: string; zoned: string }>(
        `SELECT "plain"::text AS plain, ("zoned" AT TIME ZONE 'UTC')::text AS zoned FROM "eyt_moments" ORDER BY "id"`
      );
      expect(rows.map(row => row.plain)).toEqual([
        "0001-01-01 00:00:00",
        "0099-06-01 12:34:56",
        "0100-01-01 00:00:00",
      ]);
      expect(rows.map(row => row.zoned)).toEqual(rows.map(row => row.plain));
    });

    it("reads each back as written on a plain select", async () => {
      const rows = await adapter
        .getDrizzle()
        .select()
        .from(moments)
        .orderBy(moments.id);

      // Soft, so a run reports both column kinds.
      expect
        .soft(
          rows.map(row => row.plain.toISOString()),
          "timestamp"
        )
        .toEqual(WRITTEN);
      // Soft, so a run reports both column kinds.
      expect
        .soft(
          rows.map(row => row.zoned.toISOString()),
          "timestamptz"
        )
        .toEqual(WRITTEN);
    });

    it("reads each back as written on a relational read", async () => {
      const parent = await adapter
        .getDrizzle(relations)
        .query.parents.findFirst({
          with: { moments: { orderBy: { id: "asc" } } },
        });

      const read = parent?.moments ?? [];
      // Soft, so a run reports both column kinds.
      expect
        .soft(
          read.map(row => row.plain.toISOString()),
          "timestamp"
        )
        .toEqual(WRITTEN);
      // Soft, so a run reports both column kinds.
      expect
        .soft(
          read.map(row => row.zoned.toISOString()),
          "timestamptz"
        )
        .toEqual(WRITTEN);
    });
  }
);
