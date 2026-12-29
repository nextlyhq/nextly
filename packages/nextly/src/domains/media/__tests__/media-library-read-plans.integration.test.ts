/**
 * The media library's reads find what they leave out by index lookups, on
 * every dialect, measured from the plans the database chooses for the SQL the
 * reads actually send:
 *
 * - "waiting to be deleted": each item's `media.deleting:<id>` mark is looked
 *   up by `nextly_meta`'s primary key, never by scanning the marks, in the
 *   list and the counts;
 * - "kept as someone's avatar" (the Unused view and its count): each item's
 *   address is looked up in `users_image_idx`, never by scanning the users.
 *
 * With 2,000 marks (most for items long gone), 300 items and 2,000 users, the
 * plans are read after the statistics are current; the counts are checked to
 * hide exactly the marked items and to keep exactly the avatars.
 *
 * One plan PostgreSQL chooses differently, by design: for the counts, which
 * read every item at once, it may hash the marks in one pass (a hash anti
 * join) rather than look each item's mark up, which is cheaper for an
 * aggregate. That is still one pass and never a scan per item; the list, which
 * reads a page, looks each mark up by the primary key.
 *
 * And the `users_image_idx` index reaches an existing SQLite database:
 * dropped, as a database made before it has none, it comes back through the
 * core tables' start DDL replayed over it. PostgreSQL and MySQL databases get
 * it through `reconcileCore` (`nextly migrate`), shown in
 * `schema/migrate/__tests__/core-index-reconcile.integration.test.ts`.
 *
 * The SQL is captured from the reads, not written here, so a plan is always of
 * a statement the product sends.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import type { SqlParam } from "@nextlyhq/adapter-drizzle/types";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { createMediaHandlers } from "../../../api/media-handlers";
import { sqliteCoreStatementsFor } from "../../../database/sqlite-core-tables";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { pdfDocument } from "../../../services/upload-validation/__tests__/format-fixtures";
import { PendingMediaDeletes, pendingDeleteKey } from "../pending-delete";

// Written for per-language storage, as every installation now runs it.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;

const ITEMS = 300;
const MARKS = 2_000;
const USERS = 2_000;
/** Items marked for deletion, and items kept as an avatar. */
const MARKED = 30;
const AVATARS = 20;
const IMAGE_INDEX = "users_image_idx";

/** One read of the admin's media routes. */
async function read(path: string[], query = ""): Promise<Doc> {
  const handlers = createMediaHandlers({ requireAuth: false });
  const res = await handlers.GET(
    new Request(`http://localhost/admin/api/media/${path.join("/")}${query}`),
    { params: Promise.resolve({ path }) }
  );
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Doc;
}

/** Records the SQL and parameters of every select the adapter's Drizzle runs. */
function captureSelects(
  adapter: unknown,
  sink: { sql: string; params: SqlParam[] }[]
): () => void {
  const host = adapter as { getDrizzle: (...args: unknown[]) => unknown };
  const original = host.getDrizzle;
  const bound = original.bind(host);
  const wrapBuilder = (builder: object): object =>
    new Proxy(builder, {
      get(target, prop, receiver) {
        if (prop === "then") {
          const toSql = (
            target as { toSQL?: () => { sql: string; params: SqlParam[] } }
          ).toSQL;
          if (typeof toSql === "function") sink.push(toSql.call(target));
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (typeof value !== "function") return value;
        return (...callArgs: unknown[]) => {
          const out = (value as (...a: unknown[]) => unknown).apply(
            target,
            callArgs
          );
          return out && typeof out === "object" && "toSQL" in out
            ? wrapBuilder(out as object)
            : out;
        };
      },
    });
  host.getDrizzle = (...args: unknown[]) => {
    const db = bound(...args) as object;
    return new Proxy(db, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (typeof value !== "function") return value;
        const fn = (value as (...a: unknown[]) => unknown).bind(target);
        if (prop !== "select") return fn;
        return (...callArgs: unknown[]) =>
          wrapBuilder(fn(...callArgs) as object);
      },
    });
  };
  return () => {
    host.getDrizzle = original;
  };
}

/** `value` as an SQL literal, for a statement SQLite explains as written. */
function literal(value: SqlParam): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = value instanceof Date ? String(value.getTime()) : value;
  return `'${text.replace(/'/g, "''")}'`;
}

/** The plan the database chooses for `statement`, as one line of text. */
async function planOf(
  t: TestNextly,
  dialect: TestDialect,
  statement: { sql: string; params: SqlParam[] }
): Promise<string> {
  if (dialect === "sqlite") {
    // SQLite's `executeQuery` runs a statement that is not a SELECT as a
    // write, so the plan is read as a query, its values written into it.
    let next = 0;
    const bound = statement.sql.replace(/\?/g, () =>
      literal(statement.params[next++])
    );
    const rows = await (
      t.adapter as unknown as {
        queryStatement: (s: unknown) => Promise<{ detail: string }[]>;
      }
    ).queryStatement(rawSql.raw(`EXPLAIN QUERY PLAN ${bound}`));
    return rows.map(row => row.detail).join(" | ");
  }
  // MySQL's classic table lists every subquery, those inside the counts'
  // select list too, which its tree format leaves out: one row per table
  // read, with how (`type`) and by which index (`key`).
  const prefix =
    dialect === "mysql" ? "EXPLAIN FORMAT=TRADITIONAL " : "EXPLAIN ";
  const rows = await t.adapter.executeQuery<Doc>(
    prefix + statement.sql,
    statement.params
  );
  return rows.map(row => Object.values(row).map(String).join(" ")).join(" | ");
}

/** How MySQL reads `table` in `statement`: each read's access type and index. */
async function mysqlReadsOf(
  t: TestNextly,
  statement: { sql: string; params: SqlParam[] },
  table: string
): Promise<{ type: string; key: string | null }[]> {
  const rows = await t.adapter.executeQuery<Record<string, unknown>>(
    `EXPLAIN FORMAT=TRADITIONAL ${statement.sql}`,
    statement.params
  );
  return rows
    .filter(row => row.table === table)
    .map(row => ({
      type: String(row.type),
      key: row.key === null ? null : String(row.key),
    }));
}

/** One node of a PostgreSQL plan, as `EXPLAIN (FORMAT JSON)` gives it. */
interface PgPlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Parent Relationship"?: string;
  "Subplan Name"?: string;
  Plans?: PgPlanNode[];
}

/** PostgreSQL's chosen plan for `statement`, as a tree. */
async function pgPlanOf(
  t: TestNextly,
  statement: { sql: string; params: SqlParam[] }
): Promise<PgPlanNode> {
  const rows = await t.adapter.executeQuery<Record<string, unknown>>(
    // VERBOSE, so the expressions that use a subplan are written out, which
    // is where PostgreSQL says a subplan is hashed.
    `EXPLAIN (FORMAT JSON, VERBOSE) ${statement.sql}`,
    statement.params
  );
  const raw = rows[0]?.["QUERY PLAN"];
  const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    Plan: PgPlanNode;
  }[];
  return parsed[0].Plan;
}

/**
 * Whether `relation` is read in full once per outer row: a sequential scan on
 * the inner side of a nested loop, or inside a subplan that is not hashed. A
 * scan read once (a hash join's side, a hashed subplan, a loop's outer side)
 * is not one.
 */
function pgScansPerRow(node: PgPlanNode, relation: string): boolean {
  // PostgreSQL names a hashed subplan plainly ("SubPlan 4") on its node and
  // says it is hashed where it is used ("hashed SubPlan 4"), so that is read
  // from the whole plan.
  const text = JSON.stringify(node);
  const hashed = (name: string): boolean =>
    name.startsWith("hashed") || text.includes(`hashed ${name})`);
  const perRow = (child: PgPlanNode, parent: PgPlanNode): boolean =>
    (parent["Node Type"] === "Nested Loop" &&
      child["Parent Relationship"] === "Inner") ||
    (child["Parent Relationship"] === "SubPlan" &&
      !hashed(child["Subplan Name"] ?? ""));
  const walk = (current: PgPlanNode, repeated: boolean): boolean => {
    if (
      repeated &&
      current["Node Type"] === "Seq Scan" &&
      current["Relation Name"] === relation
    ) {
      return true;
    }
    return (current.Plans ?? []).some(child =>
      walk(child, repeated || perRow(child, current))
    );
  };
  return walk(node, false);
}

/** Whether the plan reads `index` anywhere. */
function pgUsesIndex(node: PgPlanNode, index: string): boolean {
  return (
    node["Index Name"] === index ||
    (node.Plans ?? []).some(child => pgUsesIndex(child, index))
  );
}

/** The index names on `table`, from the dialect's catalog. */
async function indexesOn(
  t: TestNextly,
  dialect: TestDialect,
  table: string
): Promise<string[]> {
  const sql =
    dialect === "postgresql"
      ? `SELECT indexname AS name FROM pg_indexes WHERE tablename = '${table}'`
      : dialect === "mysql"
        ? `SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`
        : `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}'`;
  const rows = await t.adapter.executeQuery<{ name: unknown; NAME?: unknown }>(
    sql
  );
  return rows.map(row => String(row.name ?? row.NAME));
}

describe.each(getConfiguredTestDialects())(
  "media library reads by index (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let marked: string[];
    let avatars: string[];
    // Every uploaded item, in upload order.
    let uploaded: string[];

    beforeAll(async () => {
      // The library reads' background sweep, kept from finishing the marks
      // this test writes while it reads them.
      vi.spyOn(PendingMediaDeletes.prototype, "finalizeDue").mockResolvedValue(
        []
      );
      t = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      const items: { id: string; url: string }[] = [];
      for (let i = 0; i < ITEMS; i++) {
        const data = pdfDocument(randomUUID());
        const uploaded = (await t.nextly.media.upload({
          file: {
            data,
            name: `plan-${i}.pdf`,
            mimetype: "application/pdf",
            size: data.length,
          },
        })) as { id: string; url: string };
        items.push({ id: uploaded.id, url: uploaded.url });
      }
      uploaded = items.map(item => item.id);
      marked = items.slice(0, MARKED).map(item => item.id);
      avatars = items.slice(MARKED, MARKED + AVATARS).map(item => item.id);

      // Marks: one for each marked item, and the rest for items long gone,
      // as a busy library leaves them.
      const now = new Date();
      const marks = [
        ...marked.map(id => pendingDeleteKey(id)),
        ...Array.from({ length: MARKS - MARKED }, () =>
          pendingDeleteKey(randomUUID())
        ),
      ].map(key => ({ key, value: "{}", updated_at: now }));
      for (let i = 0; i < marks.length; i += 200) {
        await t.adapter.insertMany("nextly_meta", marks.slice(i, i + 200));
      }

      // Users: a few holding an item as their avatar, the rest none or another.
      const users = Array.from({ length: USERS }, (_, i) => ({
        id: randomUUID(),
        email: `plan-${i}@example.com`,
        image:
          i < AVATARS
            ? items[MARKED + i].url
            : i % 2 === 0
              ? null
              : `https://avatars.example.com/${i}.png`,
        is_active: false,
        created_at: now,
        updated_at: now,
      }));
      for (let i = 0; i < users.length; i += 200) {
        await t.adapter.insertMany("users", users.slice(i, i + 200));
      }

      // Current statistics, so the plans are the ones a live site gets.
      if (dialect === "postgresql") {
        await t.adapter.executeQuery("ANALYZE");
      } else if (dialect === "mysql") {
        await t.adapter.executeQuery("ANALYZE TABLE media, nextly_meta, users");
      } else {
        await t.adapter.executeQuery("ANALYZE");
      }
    }, 600_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      await t?.destroy();
    });

    it("hides exactly the marked items and keeps exactly the avatars", async () => {
      const counts = (await read(["counts"])) as {
        all?: number;
        unused?: number;
      };
      expect(counts.all).toBe(ITEMS - MARKED);
      // Nothing uses these documents but the avatars.
      expect(counts.unused).toBe(ITEMS - MARKED - AVATARS);

      // Every page of the Unused view, so the whole of it is compared.
      const PAGE = 100;
      const listed: string[] = [];
      for (let page = 1; page <= Math.ceil(ITEMS / PAGE) + 1; page++) {
        const unused = await read(
          [],
          `?view=unused&limit=${PAGE}&page=${page}`
        );
        const onPage = (unused.items ?? []) as { id: string }[];
        listed.push(...onPage.map(item => item.id));
        if (onPage.length < PAGE) break;
      }
      const hidden = new Set([...marked, ...avatars]);
      const expected = uploaded.filter(id => !hidden.has(id));
      expect(listed).toHaveLength(expected.length);
      expect(new Set(listed)).toEqual(new Set(expected));
      for (const id of marked) expect(listed).not.toContain(id);
      for (const id of avatars) expect(listed).not.toContain(id);
    });

    it("looks up each item's mark and avatar by index in the list and the counts", async () => {
      const captured: { sql: string; params: SqlParam[] }[] = [];
      const restore = captureSelects(t.adapter, captured);
      try {
        await read([], "?limit=24");
        await read([], "?view=unused&limit=24");
        await read(["counts"]);
      } finally {
        restore();
      }

      const withMarks = captured.filter(s => s.sql.includes("pending_mark"));
      // The statements that ask whether an item is someone's avatar.
      const withAvatars = withMarks.filter(s =>
        /(["`])users\1\.(["`])image\2/.test(s.sql)
      );
      // A page of items, as the list reads it, rather than every item.
      const isPage = (s: { sql: string }) => /\blimit\b/i.test(s.sql);
      // The control: the reads' statements were captured, the counts' and the
      // Unused view's among them.
      expect(withMarks.length).toBeGreaterThanOrEqual(3);
      expect(withAvatars.length).toBeGreaterThanOrEqual(2);

      for (const statement of withMarks) {
        const plan = await planOf(t, dialect, statement);
        if (dialect === "sqlite") {
          expect(plan).toMatch(
            /SEARCH pending_mark USING .*(PRIMARY KEY|INDEX sqlite_autoindex_nextly_meta)/
          );
          expect(plan).not.toMatch(/SCAN pending_mark/);
        } else if (dialect === "postgresql") {
          const tree = await pgPlanOf(t, statement);
          // The whole library may hash the marks in one pass; a page looks
          // each one up. Never a scan of them per item.
          expect(pgScansPerRow(tree, "nextly_meta"), plan).toBe(false);
          if (isPage(statement)) {
            expect(pgUsesIndex(tree, "nextly_meta_pkey"), plan).toBe(true);
          }
        } else {
          // Every read of the marks is by the primary key, never a full
          // scan (`ALL`) or an index walk (`index`).
          const reads = await mysqlReadsOf(t, statement, "pending_mark");
          expect(reads.length, plan).toBeGreaterThan(0);
          for (const read of reads) {
            expect(read.key, plan).toBe("PRIMARY");
            expect(["ALL", "index"], plan).not.toContain(read.type);
          }
        }
      }
      for (const statement of withAvatars) {
        const plan = await planOf(t, dialect, statement);
        if (dialect === "postgresql") {
          // Never a scan of the users per item. The Unused view judges every
          // item before it sorts and takes a page, so PostgreSQL may hash
          // the users in one pass there as for the counts, rather than look
          // each avatar up in the index.
          const tree = await pgPlanOf(t, statement);
          expect(pgScansPerRow(tree, "users"), plan).toBe(false);
          continue;
        }
        if (dialect === "sqlite") {
          expect(plan).toContain(IMAGE_INDEX);
          expect(plan).not.toMatch(/SCAN users/);
        } else {
          const reads = await mysqlReadsOf(t, statement, "users");
          expect(reads.length, plan).toBeGreaterThan(0);
          for (const read of reads) {
            expect(read.key, plan).toBe(IMAGE_INDEX);
            expect(["ALL", "index"], plan).not.toContain(read.type);
          }
        }
      }
    });

    it.skipIf(dialect !== "sqlite")(
      "brings the avatar index to a SQLite database made before it",
      async () => {
        // The control: the database has it now.
        expect(await indexesOn(t, dialect, "users")).toContain(IMAGE_INDEX);
        await t.adapter.executeQuery(`DROP INDEX "${IMAGE_INDEX}"`);
        expect(await indexesOn(t, dialect, "users")).not.toContain(IMAGE_INDEX);

        // The core tables' DDL, replayed over the existing database as a
        // start or `nextly migrate` replays it.
        for (const statement of sqliteCoreStatementsFor({
          registryTable: "dynamic_collections",
          mayCreateRegistryTable: false,
        })) {
          await t.adapter.executeQuery(statement);
        }

        expect(await indexesOn(t, dialect, "users")).toContain(IMAGE_INDEX);
      }
    );
  }
);
