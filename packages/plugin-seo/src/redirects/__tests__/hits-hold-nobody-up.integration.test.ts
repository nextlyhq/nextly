/**
 * Counting a redirect's hits never holds anybody up. A serverless host may
 * suspend a server the moment its answer is sent, also in the middle of the
 * count, and the row the count has locked then stays locked.
 *
 * - A server that stops inside its count holds the redirect for the count's
 *   own idle bound at most: the database ends it, and another server's count
 *   goes through, with every hit that server noted meanwhile.
 * - A visitor's redirect is answered while its row is locked, by a server
 *   whose pool has one connection as well.
 * - Hits that found every connection of the pool in use are kept, and written
 *   with the next one.
 * - Two servers counting one redirect at once lose no hit, and the later time
 *   stands, whichever wrote last.
 *
 * "Stops" is a statement that never leaves the process, its transaction open.
 * A second counter stands for a second server: each keeps its own notes.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createNextlyProxy } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  holdNextStatement,
  postgresSession,
} from "../../__tests__/count-statements";
import { keptSeoContext } from "../../not-found/report";
import { seoPlugin } from "../../plugin";
import { REDIRECTS_SLUG } from "../collection";
import { redirectHits } from "../hits";
import { putRedirect } from "../store";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/** A site with one redirect stored, from `/old` to `/new`. */
async function siteWithARedirect(dialect: TestDialect) {
  current = await createTestNextly({ dialect, plugins: [seoPlugin()] });
  const seo = keptSeoContext();
  if (!seo) throw new Error("the SEO plugin never started");
  const put = await seo.services.collections.withTransaction(tx =>
    putRedirect(seo, tx, {
      locale: "en",
      origin: "person",
      source: "/old",
      target: "/new",
    })
  );
  if (!("saved" in put)) throw new Error("the redirect was not saved");
  return { t: current, seo, id: put.saved.id };
}

/** The redirect's count and last hit, as stored. */
async function stored(t: TestNextly) {
  const { items } = await t.nextly.find({
    collection: REDIRECTS_SLUG,
    limit: 1,
  });
  const [row] = items as Record<string, unknown>[];
  const last = row?.lastHit;
  return {
    hits: Number(row?.hits ?? 0),
    last: last instanceof Date ? last.toISOString() : last,
  };
}

/** Lets the counter note one hit and finish what it can write now. */
async function hitBy(
  counter: ReturnType<typeof redirectHits>,
  seo: PluginContext,
  id: string
) {
  counter.note(seo, id);
  await counter.written();
}

const dialects = getConfiguredTestDialects();

describe.runIf(dialects.includes("postgresql"))(
  "a count on postgresql whose server stops in the middle",
  () => {
    it("holds the redirect no longer than its own bound, and another server's hits all count", async () => {
      const { t, seo, id } = await siteWithARedirect("postgresql");
      const stopped = redirectHits();
      const held = holdNextStatement(
        "postgresql",
        /^\s*update\s+"dc_nx_seo_redirects"/i
      );
      stopped.note(seo, id);
      await held.reached;

      const other = redirectHits();
      const began = Date.now();
      let noted = 0;
      while ((await stored(t)).hits === 0 && Date.now() - began < 15_000) {
        await hitBy(other, seo, id);
        noted += 1;
      }

      expect(await stored(t)).toMatchObject({ hits: noted });
      // Ended by the count's 5 seconds, not by the 30 a request has.
      expect(Date.now() - began).toBeLessThan(10_000);
      // The control: the row was held at first, so more than one hit waited.
      expect(noted).toBeGreaterThan(1);

      held.release();
      await stopped.written();
      // Its own hit went with its server, and it adds none twice.
      expect(await stored(t)).toMatchObject({ hits: noted });
    }, 60_000);

    it("answers a visitor while the row is held, on a pool of one connection", async () => {
      vi.stubEnv("DB_POOL_MAX", "1");
      const { t } = await siteWithARedirect("postgresql");
      const proxy = createNextlyProxy(
        {} as Parameters<typeof createNextlyProxy>[0],
        { start: async () => undefined, next: () => () => new Response(null) }
      );
      const ask = async () => {
        const began = Date.now();
        const answer = await proxy(new Request("https://example.com/old"));
        return { status: answer?.status, ms: Date.now() - began };
      };
      // Another server holds the row, longer than any visitor would wait.
      const other = await postgresSession();
      try {
        await other.query("BEGIN");
        await other.query("SELECT id FROM dc_nx_seo_redirects FOR UPDATE");

        const answers = [];
        for (let i = 0; i < 4; i += 1) answers.push(await ask());

        expect(answers.map(answer => answer.status)).toEqual([
          301, 301, 301, 301,
        ]);
        expect(Math.max(...answers.map(answer => answer.ms))).toBeLessThan(
          2_000
        );
      } finally {
        await other.query("ROLLBACK");
        await other.end();
      }
      // Kept while the row was held, all four are written with the next hit.
      expect((await ask()).status).toBe(301);
      await vi.waitFor(
        async () => expect(await stored(t)).toMatchObject({ hits: 5 }),
        { timeout: 10_000 }
      );
    }, 60_000);

    it("keeps the hits that found every connection in use", async () => {
      vi.stubEnv("DB_POOL_MAX", "1");
      vi.stubEnv("DB_POOL_CONNECTION_TIMEOUT", "1000");
      const { t, seo, id } = await siteWithARedirect("postgresql");
      const counter = redirectHits();
      let letGo: () => void = () => undefined;
      const inUse = new Promise<void>(resolve => (letGo = resolve));
      const holder = t.adapter.transaction(async () => inUse);
      try {
        await hitBy(counter, seo, id);
      } finally {
        letGo();
        await holder;
      }
      // The control: nothing was written while the connection was in use.
      expect(await stored(t)).toMatchObject({ hits: 0 });

      await hitBy(counter, seo, id);
      expect(await stored(t)).toMatchObject({ hits: 2 });
    }, 60_000);
  }
);

describe.each(dialects)("two servers counting one redirect (%s)", dialect => {
  it("lose no hit, and the later time stands", async () => {
    const { t, seo, id } = await siteWithARedirect(dialect);
    const [one, two] = [redirectHits(), redirectHits()];
    const late = new Date("2026-11-12T12:00:00.000Z");
    const early = new Date("2026-11-12T11:00:00.000Z");
    for (let i = 0; i < 5; i += 1) {
      one.note(seo, id, late);
      two.note(seo, id, early);
      await Promise.all([one.written(), two.written()]);
    }
    // A hit that waited too long is written with a later one.
    one.note(seo, id, early);
    await one.written();
    two.note(seo, id, early);
    await two.written();

    expect(await stored(t)).toEqual({ hits: 12, last: late.toISOString() });
  }, 60_000);
});
