/**
 * A list that says it doesn't need its total (`?count=none` on REST,
 * `count: "none"` on the Direct API's `find`) runs no count, on every dialect.
 *
 * - **No count:** the only statement sent to the collection's table is the
 *   page's own read. Neither an exact count nor a capped count runs beside it.
 * - **Paging still works:** a page with more after it says so, and the last
 *   page says there's nothing after it, even when it's exactly full. The page
 *   reads one row past its end to find out, rather than assume. An empty page
 *   past the end stays the page asked for, with a page before it.
 * - **`meta` says the total wasn't counted:** `totalSkipped` is set, and
 *   `total` is a lower bound (the rows before the page plus those read), never
 *   0.
 * - **Without the option:** the same list counts, as it always has. This is
 *   also the control that the statements are observed at all.
 *
 * Entries are written straight to the collection's table, copied from one
 * made through the Direct API, as the capped-total suite does.
 */
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import { statementsOf } from "../../../database/__tests__/integration/helpers/count-statements";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

// Integration files share fixed system-table names, so this file keeps its
// own collection slug.
const NOTES = "skipped_total_notes";
const TABLE = `dc_${NOTES}`;
const READER = "skipped-total-reader";
const ORIGIN = "http://localhost";
const LIMIT = 25;
// Two full pages: the second is the last and exactly full, so only a read past
// its end can tell that nothing follows it.
const ENTRIES = 50;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A test instance on `dialect` whose collection holds `count` entries. */
async function bootWith(
  dialect: TestDialect,
  count: number
): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    collections: [
      defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
    ],
  });
  current = t;
  await userWhoMay(t, READER, "read", [NOTES]);
  await t.nextly.create({ collection: NOTES, data: { title: "note 0" } });
  const [template] = await t.adapter.select<Record<string, unknown>>(TABLE);
  const rows = Array.from({ length: count - 1 }, (_, i) => ({
    ...template,
    id: randomUUID(),
    title: `note ${i + 1}`,
    // Each entry's slug is unique, so each copy takes its own.
    slug: `note-${i + 1}`,
  }));
  await t.adapter.insertMany(TABLE, rows);
  return t;
}

interface ListMeta {
  total: number;
  page: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
  totalCapped?: true;
  totalSkipped?: true;
}

interface Listed {
  status: number;
  items: unknown[];
  meta: ListMeta;
}

/** The reader's REST list of the collection with `query`: items and meta. */
async function list(query: string): Promise<Listed> {
  const token = await signAccessToken(
    buildClaims({
      userId: READER,
      email: `${READER}@example.test`,
      name: READER,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  const segments = ["collections", NOTES, "entries"];
  const res = await createDynamicHandlers().GET(
    new Request(`${ORIGIN}/api/${segments.join("/")}${query}`, {
      headers: { origin: ORIGIN, cookie: `nextly_session=${token}` },
    }),
    { params: Promise.resolve({ params: segments }) }
  );
  const body = (await res.json()) as { items?: unknown[]; meta?: ListMeta };
  return {
    status: res.status,
    items: body.items ?? [],
    meta: body.meta as ListMeta,
  };
}

/** The Direct API's `find` of the collection's page `page`, without counting. */
async function findUncounted(t: TestNextly, page: number): Promise<Listed> {
  const found = await t.nextly.find({
    collection: NOTES,
    limit: LIMIT,
    page,
    count: "none",
    overrideAccess: true,
  });
  return { status: 200, items: found.items, meta: found.meta as ListMeta };
}

/**
 * What `read` sent to the collection's own table, and its answer. A
 * statement naming the table, not a longer name that starts with it.
 */
async function tableReadsOf(
  dialect: TestDialect,
  read: () => Promise<Listed>
): Promise<{ listed: Listed; reads: string[] }> {
  let listed: Listed | undefined;
  const sent = await statementsOf(dialect, async () => {
    listed = await read();
  });
  const names = new RegExp(`\\b${TABLE}\\b(?!_)`);
  return {
    listed: listed as Listed,
    reads: sent.filter(statement => names.test(statement)),
  };
}

/**
 * Whether `statement` counts rows: an aggregate, or the capped count's scan of
 * ids alone, quoted however the dialect quotes and qualified or not.
 */
function isCount(statement: string): boolean {
  return (
    /\bcount\s*\(/i.test(statement) ||
    /^select\s+(?:[`"]?\w+[`"]?\.)?[`"]?id[`"]?\s+from\b/i.test(statement)
  );
}

describe.each(getConfiguredTestDialects())(
  "a list that skips its total (%s)",
  dialect => {
    it("lists a page with more after it, through REST, without counting", async () => {
      await bootWith(dialect, ENTRIES);

      const { listed, reads } = await tableReadsOf(dialect, () =>
        list(`?count=none&limit=${LIMIT}&page=1`)
      );

      expect(listed.status).toBe(200);
      expect(listed.items).toHaveLength(LIMIT);
      expect(listed.meta).toMatchObject({
        page: 1,
        hasNext: true,
        hasPrev: false,
        totalSkipped: true,
        // A lower bound: the page's rows and the one read past its end.
        total: LIMIT + 1,
        totalPages: 2,
      });
      expect(listed.meta.totalCapped).toBeUndefined();
      expect(reads.filter(isCount)).toEqual([]);
      expect(reads).toHaveLength(1);
    }, 120_000);

    it("lists the last page, exactly full, through REST, without counting", async () => {
      await bootWith(dialect, ENTRIES);

      const { listed, reads } = await tableReadsOf(dialect, () =>
        list(`?count=none&limit=${LIMIT}&page=2`)
      );

      expect(listed.status).toBe(200);
      expect(listed.items).toHaveLength(LIMIT);
      expect(listed.meta).toMatchObject({
        page: 2,
        hasNext: false,
        hasPrev: true,
        totalSkipped: true,
        total: ENTRIES,
        totalPages: 2,
      });
      expect(reads.filter(isCount)).toEqual([]);
      expect(reads).toHaveLength(1);
    }, 120_000);

    it("lists an empty page past the end, through REST, with a lower bound of 0", async () => {
      // A page that read no rows proves nothing about the rows before it,
      // so its only true lower bound is 0; the marker says it isn't a count.
      await bootWith(dialect, ENTRIES);

      const { listed, reads } = await tableReadsOf(dialect, () =>
        list(`?count=none&limit=${LIMIT}&page=4`)
      );

      expect(listed.status).toBe(200);
      expect(listed.items).toEqual([]);
      expect(listed.meta).toMatchObject({
        // The page asked for, and the way back from it: nothing read says
        // which page is the last.
        page: 4,
        hasPrev: true,
        hasNext: false,
        totalSkipped: true,
        total: 0,
      });
      expect(reads.filter(isCount)).toEqual([]);
      expect(reads).toHaveLength(1);
    }, 120_000);

    it("finds both pages through the Direct API without counting", async () => {
      const t = await bootWith(dialect, ENTRIES);

      const first = await tableReadsOf(dialect, () => findUncounted(t, 1));
      expect(first.listed.items).toHaveLength(LIMIT);
      expect(first.listed.meta).toMatchObject({
        hasNext: true,
        totalSkipped: true,
        total: LIMIT + 1,
      });
      expect(first.reads.filter(isCount)).toEqual([]);
      expect(first.reads).toHaveLength(1);

      const last = await tableReadsOf(dialect, () => findUncounted(t, 2));
      expect(last.listed.items).toHaveLength(LIMIT);
      expect(last.listed.meta).toMatchObject({
        hasNext: false,
        totalSkipped: true,
        total: ENTRIES,
      });
      expect(last.reads.filter(isCount)).toEqual([]);
      expect(last.reads).toHaveLength(1);

      const past = await findUncounted(t, 3);
      expect(past.items).toEqual([]);
      expect(past.meta).toMatchObject({
        page: 3,
        hasPrev: true,
        hasNext: false,
        totalSkipped: true,
      });
    }, 120_000);

    it.each(["", "&count=exact"])(
      "counts the total when the list doesn't skip it (%s)",
      async query => {
        // The control: the count is observed when it runs, so its absence
        // above comes from the option, not from statements going unseen.
        await bootWith(dialect, ENTRIES);

        const { listed, reads } = await tableReadsOf(dialect, () =>
          list(`?limit=${LIMIT}&page=1${query}`)
        );

        expect(listed.meta).toMatchObject({
          total: ENTRIES,
          hasNext: true,
          totalPages: 2,
        });
        expect(listed.meta.totalSkipped).toBeUndefined();
        expect(reads.filter(isCount)).toHaveLength(1);
      },
      120_000
    );
  }
);
