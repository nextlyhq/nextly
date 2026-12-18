// "Load more" on Schema changes pages the journal a few rows at a time. A
// `db:sync` writes several events at once, so rows share a time to the
// millisecond, and on PostgreSQL rows within one millisecond differ only in
// microseconds the page's cursor cannot carry. Paged by the row's time and its
// id together, every row appears exactly once, newest first, on each dialect.
//
// Each dialect builds the events table from the production DDL. The run covers
// the dialects it has a test database for, as every per-dialect suite picks
// them (`getConfiguredTestDialects`): SQLite always, in memory, and PostgreSQL
// and MySQL where their URL is set.

import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { createPool } from "mysql2";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { makeTestContext } from "../../../../database/__tests__/integration/helpers/test-db";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import { nextlySchemaEventsMysql } from "../../../../schemas/schema-events/mysql";
import { nextlySchemaEventsPg } from "../../../../schemas/schema-events/postgres";
import { nextlySchemaEventsSqlite } from "../../../../schemas/schema-events/sqlite";
import { getSchemaEventsDdl } from "../../events/schema-events-ddl";
import { readJournal, type Dialect, type JournalRowApi } from "../read-journal";

/** One seeded event: its id and when it started, in microseconds past `BASE`. */
interface Seed {
  id: string;
  micros: number;
}

/** A dialect's events table, ready to seed and read. */
interface Harness {
  db: unknown;
  /** Writes each seed at its millisecond: what every dialect stores. */
  insert: (seeds: Seed[], base: Date) => Promise<void>;
  /**
   * Moves a seed to its exact microsecond, on the one dialect that keeps
   * them; elsewhere the millisecond `insert` wrote is the whole time.
   */
  toMicros?: (seed: Seed, base: Date) => Promise<void>;
  truncate: () => Promise<void>;
  close: () => Promise<void>;
}

const BASE = new Date("2026-04-29T18:00:00.000Z");

// Ids of one length with their dashes in the same places, so every collation
// orders them as their characters do.
const idOf = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

// A page edge falls inside the millisecond four rows share. On PostgreSQL two
// of those also share a microsecond, so only the id tells them apart there.
const SEEDS: Seed[] = [
  { id: idOf(1), micros: 3000 },
  { id: idOf(2), micros: 2900 },
  { id: idOf(7), micros: 2500 },
  { id: idOf(3), micros: 2500 },
  { id: idOf(9), micros: 2100 },
  { id: idOf(4), micros: 1000 },
  { id: idOf(5), micros: 0 },
];

function row(seed: Seed, base: Date) {
  return {
    id: seed.id,
    eventType: "ui_save" as const,
    status: "applied" as const,
    source: "admin-ui" as const,
    startedAt: new Date(base.getTime() + Math.floor(seed.micros / 1000)),
  };
}

/**
 * The order the journal promises: time, then id, both newest first, at the
 * precision the dialect keeps.
 */
function expectedOrder(seeds: Seed[], keepsMicros: boolean): string[] {
  const time = (s: Seed) =>
    keepsMicros ? s.micros : Math.floor(s.micros / 1000) * 1000;
  return [...seeds]
    .sort((a, b) => time(b) - time(a) || (a.id < b.id ? 1 : -1))
    .map(s => s.id);
}

/** Every page "Load more" fetches, each from the last row the one before showed. */
async function everyPage(db: unknown, dialect: Dialect, limit: number) {
  const pages: JournalRowApi[][] = [];
  let cursor: { before: string; beforeId: string } | undefined;
  for (;;) {
    const page = await readJournal({ db, dialect, limit, ...cursor });
    pages.push(page.rows);
    const last = page.rows[page.rows.length - 1];
    if (!page.hasMore || last === undefined) return pages;
    cursor = { before: last.startedAt, beforeId: last.id };
    // A page that answered more rows than exist has looped.
    if (pages.length > SEEDS.length) return pages;
  }
}

const HARNESSES: Array<{
  dialect: Dialect;
  open: () => Promise<Harness>;
}> = [
  {
    dialect: "sqlite",
    open: async () => {
      const sqlite = new Database(":memory:");
      for (const stmt of getSchemaEventsDdl("sqlite")) sqlite.exec(stmt);
      const db = drizzleSqlite({ client: sqlite });
      return {
        db,
        insert: async (seeds, base) => {
          await db
            .insert(nextlySchemaEventsSqlite)
            .values(seeds.map(seed => row(seed, base)));
        },
        truncate: async () => {
          sqlite.exec("DELETE FROM nextly_schema_events");
        },
        close: async () => {
          sqlite.close();
        },
      };
    },
  },
  {
    dialect: "postgresql",
    open: async () => {
      const pool = new Pool({
        connectionString: makeTestContext("postgresql").url ?? undefined,
      });
      // A setup that fails returns no harness for afterAll to close, so the
      // pool is closed here before the failure is passed on.
      try {
        await pool.query("DROP TABLE IF EXISTS nextly_schema_events");
        for (const stmt of getSchemaEventsDdl("postgresql"))
          await pool.query(stmt);
      } catch (cause) {
        await pool.end();
        throw cause;
      }
      const db = drizzlePg({ client: pool });
      return {
        db,
        insert: async (seeds, base) => {
          await db
            .insert(nextlySchemaEventsPg)
            .values(seeds.map(seed => row(seed, base)));
        },
        // A JavaScript Date stops at the millisecond, so the exact instant is
        // written as text PostgreSQL parses itself.
        toMicros: async (seed, base) => {
          const instant = new Date(
            base.getTime() + Math.floor(seed.micros / 1000)
          );
          const fraction = String(seed.micros % 1000).padStart(3, "0");
          const text = instant.toISOString().replace("Z", `${fraction}Z`);
          await pool.query(
            "UPDATE nextly_schema_events SET started_at = $1::timestamptz WHERE id = $2",
            [text, seed.id]
          );
        },
        truncate: async () => {
          await pool.query("TRUNCATE TABLE nextly_schema_events");
        },
        close: async () => {
          try {
            await pool.query("DROP TABLE IF EXISTS nextly_schema_events");
          } finally {
            await pool.end();
          }
        },
      };
    },
  },
  {
    dialect: "mysql",
    open: async () => {
      const pool = createPool({ uri: makeTestContext("mysql").url ?? "" });
      const raw = pool.promise();
      // As for PostgreSQL: a failed setup closes its own pool.
      try {
        await raw.query("DROP TABLE IF EXISTS nextly_schema_events");
        for (const stmt of getSchemaEventsDdl("mysql")) await raw.query(stmt);
      } catch (cause) {
        await raw.end();
        throw cause;
      }
      const db = drizzleMysql({ client: pool });
      return {
        db,
        insert: async (seeds, base) => {
          await db
            .insert(nextlySchemaEventsMysql)
            .values(seeds.map(seed => row(seed, base)));
        },
        truncate: async () => {
          await raw.query("DELETE FROM nextly_schema_events");
        },
        close: async () => {
          try {
            await raw.query("DROP TABLE IF EXISTS nextly_schema_events");
          } finally {
            await raw.end();
          }
        },
      };
    },
  },
];

const CONFIGURED = new Set<Dialect>(getConfiguredTestDialects());

for (const { dialect, open } of HARNESSES.filter(h =>
  CONFIGURED.has(h.dialect)
)) {
  describe(`Load more on the schema journal (${dialect})`, () => {
    let harness: Harness;

    beforeAll(async () => {
      harness = await open();
    });

    afterAll(async () => {
      await harness?.close();
    });

    beforeEach(async () => {
      await harness.truncate();
      await harness.insert(SEEDS, BASE);
      for (const seed of SEEDS) await harness.toMicros?.(seed, BASE);
    });

    it("shows every row once, newest first, across a page edge inside one millisecond", async () => {
      const pages = await everyPage(harness.db, dialect, 2);
      const shown = pages.flat().map(r => r.id);
      expect(shown).toEqual(
        expectedOrder(SEEDS, harness.toMicros !== undefined)
      );
    });

    it("orders the first page by time, then id, as the pages after it are", async () => {
      const page = await readJournal({ db: harness.db, dialect, limit: 3 });
      expect(page.rows.map(r => r.id)).toEqual(
        expectedOrder(SEEDS, harness.toMicros !== undefined).slice(0, 3)
      );
      expect(page.hasMore).toBe(true);
    });

    it("answers a time-only cursor as before: the rows started before it", async () => {
      const page = await readJournal({
        db: harness.db,
        dialect,
        limit: 20,
        before: new Date(BASE.getTime() + 2).toISOString(),
      });
      expect(page.rows.map(r => r.id)).toEqual([idOf(4), idOf(5)]);
      expect(page.hasMore).toBe(false);
    });

    it("pages by time alone when the cursor's row is no longer there", async () => {
      const page = await readJournal({
        db: harness.db,
        dialect,
        limit: 20,
        before: new Date(BASE.getTime() + 2).toISOString(),
        beforeId: idOf(99),
      });
      expect(page.rows.map(r => r.id)).toEqual([idOf(4), idOf(5)]);
    });
  });
}
