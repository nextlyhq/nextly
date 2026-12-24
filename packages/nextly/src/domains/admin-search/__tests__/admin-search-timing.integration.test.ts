/**
 * How long the admin's title search takes at the server on a large site: 25
 * collections holding 50,000 entries in all, searched by a super admin, who
 * may read every one of them, so nothing narrows the work.
 *
 * Two kinds of text are timed, the two that visit every collection:
 * - a word few titles contain, so no collection answers early;
 * - text every title contains but none starts with, so the search never has
 *   enough best matches to stop before the last collection.
 *
 * Each is asked once to warm the instance, then three times; the middle of the
 * three is what is held to the bound, and printed, so each dialect's figure is
 * on record.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { sanitizeConfig } from "../../../shared/types/config";

const ORIGIN = "http://localhost";

/** The bound the search is held to, at the server. */
const BOUND_MS = 500;

const COLLECTION_COUNT = 25;
const ENTRIES_PER_COLLECTION = 2_000;

/** One title in this many holds the rare word. */
const RARE_EVERY = 500;
const RARE_WORD = "lighthouse";

const SLUGS = Array.from(
  { length: COLLECTION_COUNT },
  (_, i) => `timed${String(i + 1).padStart(2, "0")}`
);

const COLLECTIONS = SLUGS.map(slug =>
  defineCollection({ slug, fields: [text({ name: "title" })] })
);

/** A title for entry `n`: every one contains "about", and a few the rare word. */
function titleOf(n: number): string {
  const topic = n % RARE_EVERY === 0 ? RARE_WORD : `topic ${n % 97}`;
  return `Entry ${n} about ${topic}`;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let handle: TestNextly | undefined;

  afterEach(async () => {
    await handle?.destroy();
    handle = undefined;
  });

  it(`answers within ${BOUND_MS} ms for 25 collections holding 50,000 entries`, async () => {
    const t = await createTestNextly({ dialect, collections: COLLECTIONS });
    handle = t;
    const nextly = t.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
        // The first user stored is the super admin.
      };
      create: (a: {
        collection: string;
        data: Record<string, unknown>;
        overrideAccess: boolean;
      }) => Promise<unknown>;
    };
    const owner = await nextly.users.create({
      data: {
        email: "owner@example.com",
        password: "Password123!",
        name: "owner",
        isActive: true,
      },
    });

    // Each collection's first entry through the API, then copies of its
    // stored row, so the rows are as the API stores them.
    for (const slug of SLUGS) {
      await nextly.create({
        collection: slug,
        data: { title: titleOf(0) },
        overrideAccess: true,
      });
      const table = `dc_${slug}`;
      const [template] = await t.adapter.select<Record<string, unknown>>(table);
      const rows = Array.from(
        { length: ENTRIES_PER_COLLECTION - 1 },
        (_, i) => ({
          ...template,
          id: randomUUID(),
          title: titleOf(i + 1),
          slug: `${slug}-${i + 1}`,
        })
      );
      // In batches, so no dialect meets its limit on one statement's values.
      for (let start = 0; start < rows.length; start += 200) {
        await t.adapter.insertMany(table, rows.slice(start, start + 200));
      }
    }

    const token = await signAccessToken(
      buildClaims({
        userId: owner.item.id,
        email: "owner@example.com",
        name: "owner",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    const handlers = createDynamicHandlers({
      config: sanitizeConfig({ collections: COLLECTIONS }),
    });

    /** The server's time for one search, and how many rows it answered. */
    async function timed(q: string): Promise<{ ms: number; rows: number }> {
      const started = performance.now();
      const response = await handlers.GET(
        new Request(`${ORIGIN}/api/admin-search?q=${encodeURIComponent(q)}`, {
          headers: { origin: ORIGIN, cookie: `nextly_session=${token}` },
        }),
        { params: Promise.resolve({ params: ["admin-search"] }) }
      );
      const body = (await response.json()) as { items: unknown[] };
      const ms = performance.now() - started;
      expect(response.status).toBe(200);
      return { ms, rows: body.items.length };
    }

    for (const q of [RARE_WORD, "about"]) {
      await timed(q);
      const runs = [await timed(q), await timed(q), await timed(q)];
      const middle = runs.map(run => run.ms).sort((a, b) => a - b)[1]!;
      // The figure on record for this dialect and this text.
      console.info(
        `admin search timing on ${dialect}, q="${q}": ${middle.toFixed(0)} ms (runs ${runs
          .map(run => run.ms.toFixed(0))
          .join(", ")}), ${runs[0]!.rows} rows`
      );
      // The search found what is there, so the time is of a real answer.
      expect(runs[0]!.rows).toBe(8);
      expect(middle).toBeLessThan(BOUND_MS);
    }
  }, 600_000);
});
