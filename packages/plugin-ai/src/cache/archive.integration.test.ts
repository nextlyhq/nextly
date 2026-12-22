/**
 * The kept answers in an archive, on each dialect: carried, a page at a
 * time, in this site's own backup and never in an export to another site;
 * restored into a database that holds another entry under one of the keys,
 * which the archived one replaces, twice over to no other effect.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { AI_PLUGIN_NAME } from "../name";
import { cache } from "../schema/tables";

import { startCacheSite, type CacheTestSite } from "./__tests__/site";

const SLOW = 300_000;

/** What the cache holds, in a form two databases can be compared by. */
async function entriesOf(t: CacheTestSite) {
  return (await t.entries())
    .map(entry => ({
      cacheKey: entry.cacheKey,
      task: `${entry.taskOwner}/${entry.taskName}`,
      output: entry.output,
      lastUsedAt: new Date(entry.lastUsedAt).toISOString(),
    }))
    .sort((a, b) => (a.cacheKey < b.cacheKey ? -1 : 1));
}

describe.each(getConfiguredTestDialects())(
  "the AI cache in a backup on %s",
  (dialect: TestDialect) => {
    it(
      "goes into this site's backup and never an export, and a restore brings it back by key",
      async () => {
        const source = await startCacheSite(dialect);
        let carried: unknown;
        let held: Awaited<ReturnType<typeof entriesOf>>;
        try {
          await source.clear();
          await source.run("describe");
          await source.run("alt-text", { owner: "@test/media" });
          await source.run("alt-text", { owner: "@test/seo" });
          held = await entriesOf(source);
          expect(held).toHaveLength(3);

          const kit = archiveTestKit(source.site);
          const exported = await kit.export({
            kind: "export",
            includePersonal: true,
          });
          expect(
            exported.parts
              .filter(
                part => part.plugin === AI_PLUGIN_NAME && part.name === "cache"
              )
              .flatMap(part => part.rows)
          ).toEqual([]);
          const backup = await kit.export({ kind: "backup" }, { limit: 2 });
          const pages = backup.parts.filter(
            part =>
              part.plugin === AI_PLUGIN_NAME &&
              part.kind === "table" &&
              part.name === "cache"
          );
          expect(pages.length).toBeGreaterThan(1);
          expect(pages.flatMap(part => part.rows)).toHaveLength(3);
          carried = JSON.parse(JSON.stringify(pages));
        } finally {
          await source.destroy();
        }

        const target = await startCacheSite(dialect);
        try {
          await target.clear();
          // An entry of its own under one of the archive's keys, under an id
          // of its own: the archive's replaces what it holds.
          const first = held[0];
          if (first === undefined) throw new Error("nothing was kept");
          await target.cacheSite().db.insert(cache, {
            cacheKey: first.cacheKey,
            taskOwner: "@test/cache",
            taskName: "describe",
            output: { answer: { alt: "this site's own" } },
            lastUsedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          const kit = archiveTestKit(target.site);
          const parts = carried as Parameters<typeof kit.importTables>[0];
          await kit.importTables(parts, { sameSite: true });
          // Handed again, as a run that stopped part-way hands it: no more.
          await kit.importTables(parts, { sameSite: true });
          expect(await entriesOf(target)).toEqual(held);
          const db = target.cacheSite().db;
          expect(
            await db
              .select(cache)
              .where(eq(db.table(cache).cacheKey, first.cacheKey))
              .all()
          ).toHaveLength(1);
        } finally {
          await target.destroy();
        }
      },
      SLOW
    );
  }
);
