/**
 * The cache on a started site, on each dialect, counting the model's calls:
 * a repeat of a cacheable task answered from the cache at no cost, a run
 * that asks for a new result, the clean-up of answers unused for 90 days,
 * clearing one task or the whole site by those who manage the AI settings
 * only, two plugins' tasks of one name kept apart, an answer kept for its
 * person only and never past what they may read or what the site never
 * sends, and what is never kept.
 */
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Condition } from "../ledger/totals";
import { cache } from "../schema/tables";

import {
  HUGE,
  OWNER,
  RUN_COST,
  startCacheSite,
  type CacheTestSite,
} from "./__tests__/site";
import { cleanupPass } from "./cleanup";
import {
  clearTask,
  findKept,
  forgetIfUnchanged,
  keepAnswer,
  removeUnused,
} from "./store";

const SLOW = 180_000;
const DAY_MS = 24 * 60 * 60 * 1000;

describe.each(getConfiguredTestDialects())(
  "the AI cache on %s",
  (dialect: TestDialect) => {
    let t: CacheTestSite;

    beforeAll(async () => {
      t = await startCacheSite(dialect);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    beforeEach(async () => {
      await t.clear();
    });

    /** The `alt` a run answered. */
    const altOf = (output: unknown) => (output as { alt?: unknown }).alt;

    it("answers a repeat from the cache, calling the model once, and records it as cached at no cost", async () => {
      const calls = t.models.calls();
      const first = await t.run("describe");
      expect(first.code).toBeNull();
      const second = await t.run("describe");
      expect(second.code).toBeNull();
      expect(t.models.calls()).toBe(calls + 1);
      expect(altOf(second.output)).toBe(altOf(first.output));

      const rows = await t.ledgerRows();
      expect(rows.map(row => row.result).sort()).toEqual(["cached", "kept"]);
      const cached = rows.find(row => row.result === "cached");
      expect(cached).toMatchObject({
        taskOwner: OWNER,
        taskName: "describe",
        provider: "stub",
        model: "small",
      });
      expect(Number(cached?.costMicroUsd)).toBe(0);
      expect(Number(cached?.tokensIn)).toBe(0);
      expect(Number(cached?.tokensOut)).toBe(0);
      // The budget is charged for the one call only.
      expect(await t.siteSpend()).toBe(RUN_COST);
    });

    it("answers a repeat though the budget is used up, and calls no model for anything else", async () => {
      const budget = async (site: number | null) => {
        const saved = await t.route("PUT", "budgets", t.ownerKey, {
          site,
          perPerson: null,
          tasks: [],
        });
        expect(saved.status).toBe(200);
      };
      const first = await t.run("describe");
      const calls = t.models.calls();
      await budget(0);
      try {
        const repeat = await t.run("describe");
        expect(repeat.code).toBeNull();
        expect(altOf(repeat.output)).toBe(altOf(first.output));
        for (const refused of [
          await t.run("describe", { fresh: true }),
          await t.run("describe", { hint: "another" }),
          await t.run("uncached"),
        ]) {
          expect(refused.code).toBe("AI_BUDGET_USED_UP");
        }
        expect(t.models.calls()).toBe(calls);
        expect(await t.siteSpend()).toBe(RUN_COST);
      } finally {
        await budget(null);
      }
    });

    it("answers a probe from what is kept: no model called, no ledger row, nothing spent, and the entry's last use left as it was", async () => {
      const calls = t.models.calls();
      expect(await t.run("describe", { probe: true })).toEqual({
        output: { cached: false },
        code: null,
      });
      await t.run("describe");
      const [kept] = await t.entries();
      const rows = (await t.ledgerRows()).length;
      const spent = await t.siteSpend();
      // Time moves on, so a probe that counted as a use would move it.
      await new Promise(resolve => setTimeout(resolve, 20));

      expect(await t.run("describe", { probe: true })).toEqual({
        output: { cached: true },
        code: null,
      });
      expect(t.models.calls()).toBe(calls + 1);
      expect((await t.ledgerRows()).length).toBe(rows);
      expect(await t.siteSpend()).toBe(spent);
      const [after] = await t.entries();
      expect(after?.lastUsedAt).toEqual(kept?.lastUsedAt);

      // A task that may not be cached has nothing kept, and asks no model.
      expect(await t.run("uncached", { probe: true })).toEqual({
        output: { cached: false },
        code: null,
      });
      expect(t.models.calls()).toBe(calls + 1);
    });

    it("calls the model every time for a task that may not be cached", async () => {
      const calls = t.models.calls();
      expect((await t.run("uncached")).code).toBeNull();
      expect((await t.run("uncached")).code).toBeNull();
      expect(t.models.calls()).toBe(calls + 2);
      expect(await t.entries()).toEqual([]);
    });

    it("calls the model again for another input", async () => {
      const calls = t.models.calls();
      await t.run("describe", { hint: "for the gallery" });
      await t.run("describe", { hint: "for the archive" });
      expect(t.models.calls()).toBe(calls + 2);
    });

    it("asks the model again for a run that asks for a new result, and keeps the new answer", async () => {
      const calls = t.models.calls();
      const first = await t.run("describe");
      const fresh = await t.run("describe", { fresh: true });
      expect(fresh.code).toBeNull();
      expect(t.models.calls()).toBe(calls + 2);
      expect(altOf(fresh.output)).not.toBe(altOf(first.output));
      // The next run finds the new answer, not the first.
      const after = await t.run("describe");
      expect(t.models.calls()).toBe(calls + 2);
      expect(altOf(after.output)).toBe(altOf(fresh.output));
      expect(await t.entries()).toHaveLength(1);
    });

    it("removes answers unused for 90 days, and a run that uses one keeps it", async () => {
      await t.run("describe");
      await t.run("alt-text", { owner: "@test/media" });
      const db = t.cacheSite().db;
      const columns = db.table(cache);
      const kept = await t.entries();
      const old = kept.find(entry => entry.taskName === "describe");
      const recent = kept.find(entry => entry.taskName === "alt-text");
      if (old === undefined || recent === undefined) {
        throw new Error("two answers were not kept");
      }
      const now = new Date();
      await db
        .update(cache, { lastUsedAt: new Date(now.getTime() - 91 * DAY_MS) })
        .where(eq(columns.id, old.id));
      await db
        .update(cache, { lastUsedAt: new Date(now.getTime() - 89 * DAY_MS) })
        .where(eq(columns.id, recent.id));
      expect(await cleanupPass(db, now, new Date(now.getTime() + 60_000))).toBe(
        "done"
      );
      expect((await t.entries()).map(entry => entry.id)).toEqual([recent.id]);

      // A run that finds the answer marks it used now, so it stays another
      // 90 days.
      const calls = t.models.calls();
      expect(
        (await t.run("alt-text", { owner: "@test/media" })).code
      ).toBeNull();
      expect(t.models.calls()).toBe(calls);
      const touched = (await t.entries())[0];
      expect(new Date(touched?.lastUsedAt ?? 0).getTime()).toBeGreaterThan(
        now.getTime() - 60_000
      );
    });

    it("clears one task's answers and then the site's, for those who manage the AI settings only", async () => {
      await t.run("alt-text", { owner: "@test/media" });
      await t.run("alt-text", { owner: "@test/seo" });
      await t.run("describe");
      expect(await t.entries()).toHaveLength(3);

      // Refused to a key that may use AI but not manage its settings.
      for (const body of [
        { task: { owner: "@test/media", name: "alt-text" } },
        {},
      ]) {
        const refused = await t.route("POST", "cache/clear", t.userKey, body);
        expect(refused.status).toBe(403);
      }
      expect(await t.entries()).toHaveLength(3);

      const one = await t.route("POST", "cache/clear", t.ownerKey, {
        task: { owner: "@test/media", name: "alt-text" },
      });
      expect(one.status).toBe(200);
      expect(await one.json()).toMatchObject({ item: { entries: 1 } });
      expect(
        (await t.entries())
          .map(entry => `${entry.taskOwner}/${entry.taskName}`)
          .sort()
      ).toEqual([`${OWNER}/describe`, "@test/seo/alt-text"]);

      const all = await t.route("POST", "cache/clear", t.ownerKey, {});
      expect(all.status).toBe(200);
      expect(await all.json()).toMatchObject({ item: { entries: 2 } });
      expect(await t.entries()).toEqual([]);
    });

    it("keeps two plugins' tasks of one name apart: one call each, each its own answer, and clearing one leaves the other", async () => {
      const calls = t.models.calls();
      const media = await t.run("alt-text", { owner: "@test/media" });
      const seo = await t.run("alt-text", { owner: "@test/seo" });
      expect(t.models.calls()).toBe(calls + 2);
      expect(altOf(media.output)).not.toBe(altOf(seo.output));
      // Each repeat finds its own task's answer.
      expect(
        altOf((await t.run("alt-text", { owner: "@test/media" })).output)
      ).toBe(altOf(media.output));
      expect(
        altOf((await t.run("alt-text", { owner: "@test/seo" })).output)
      ).toBe(altOf(seo.output));
      expect(t.models.calls()).toBe(calls + 2);

      const cleared = await t.route("POST", "cache/clear", t.ownerKey, {
        task: { owner: "@test/media", name: "alt-text" },
      });
      expect(cleared.status).toBe(200);
      expect(
        altOf((await t.run("alt-text", { owner: "@test/seo" })).output)
      ).toBe(altOf(seo.output));
      expect(t.models.calls()).toBe(calls + 2);
      await t.run("alt-text", { owner: "@test/media" });
      expect(t.models.calls()).toBe(calls + 3);
    });

    it("keeps an answer for its own person: another, who may read the same, asks the model", async () => {
      const calls = t.models.calls();
      await t.run("describe");
      await t.run("describe", { as: t.readerId });
      expect(t.models.calls()).toBe(calls + 2);
      await t.run("describe", { as: t.readerId });
      expect(t.models.calls()).toBe(calls + 2);
    });

    it("never answers from the cache once the person's read no longer finds the entry", async () => {
      const made = await t.site.nextly.create({
        collection: "posts",
        data: { title: "A heron that flew away" },
        overrideAccess: true,
      });
      const post = String((made.item as { id: string | number }).id);
      expect((await t.run("describe", { post })).code).toBeNull();
      expect(await t.entries()).toHaveLength(1);
      await t.site.nextly.delete({
        collection: "posts",
        id: post,
        overrideAccess: true,
      });
      const calls = t.models.calls();
      const refused = await t.run("describe", { post });
      expect(refused.code).not.toBeNull();
      expect(refused.output).toBeNull();
      expect(t.models.calls()).toBe(calls);
      // Nor does a probe learn of the kept answer: refused as the run is.
      const probed = await t.run("describe", { post, probe: true });
      expect(probed).toEqual({ output: null, code: refused.code });
    });

    it("leaves a field the site starts never sending out of the request, and asks the model again", async () => {
      const calls = t.models.calls();
      await t.run("describe");
      expect(t.models.sent.at(-1)).toContain("A heron at dusk");
      const saved = await t.route("PUT", "never-send", t.ownerKey, {
        fields: [{ collection: "posts", field: "title" }],
      });
      expect(saved.status).toBe(200);
      await t.run("describe");
      expect(t.models.calls()).toBe(calls + 2);
      expect(t.models.sent.at(-1)).not.toContain("A heron at dusk");
    });

    it("asks the model again once the entry changes", async () => {
      const calls = t.models.calls();
      await t.run("describe");
      await t.site.nextly.update({
        collection: "posts",
        id: t.postId,
        data: { title: "A heron at dawn", _overwrite: true },
        overrideAccess: true,
      });
      try {
        await t.run("describe");
        expect(t.models.calls()).toBe(calls + 2);
      } finally {
        await t.site.nextly.update({
          collection: "posts",
          id: t.postId,
          data: { title: "A heron at dusk", _overwrite: true },
          overrideAccess: true,
        });
      }
    });

    it("never keeps an answer the role's fallback gave", async () => {
      const calls = t.backup.calls();
      expect((await t.run("fallback")).code).toBeNull();
      expect((await t.run("fallback")).code).toBeNull();
      expect(t.backup.calls()).toBe(calls + 2);
      expect(await t.entries()).toEqual([]);
    });

    it("keeps no answer larger than the cache takes, and the run still has it", async () => {
      const calls = t.models.calls();
      const first = await t.run("describe", { hint: HUGE });
      expect(first.code).toBeNull();
      expect(String(altOf(first.output))).toHaveLength(80 * 1024);
      await t.run("describe", { hint: HUGE });
      expect(t.models.calls()).toBe(calls + 2);
      expect(await t.entries()).toEqual([]);
    });

    it("drops a kept answer core's check refuses, so the next run asks the model", async () => {
      await t.run("describe");
      const db = t.cacheSite().db;
      await db
        .update(cache, { output: { answer: { caption: "not this shape" } } })
        .where(eq(db.table(cache).taskName, "describe"));
      const calls = t.models.calls();
      const refused = await t.run("describe");
      // Core fails the run, as for a new answer that doesn't fit.
      expect(refused.code).not.toBeNull();
      expect(refused.output).toBeNull();
      expect(t.models.calls()).toBe(calls);
      expect(await t.entries()).toEqual([]);
      expect((await t.run("describe")).code).toBeNull();
      expect(t.models.calls()).toBe(calls + 1);
    });

    /** A kept answer for the task `describe`, under `key`, last used `daysAgo` days ago. */
    async function keptAt(key: string, answer: unknown, daysAgo = 0) {
      const at = new Date(Date.now() - daysAgo * DAY_MS);
      await keepAnswer(
        t.cacheSite().db,
        { key, owner: OWNER, name: "describe", answer },
        at
      );
    }

    it("keeps an answer the clean-up selected if a run uses it before the clean-up drops it", async () => {
      const db = t.cacheSite().db;
      const used = "a".repeat(64);
      const unused = "b".repeat(64);
      await keptAt(used, { alt: "used meanwhile" }, 91);
      await keptAt(unused, { alt: "still unused" }, 91);
      const now = new Date();
      // The database as the clean-up sees it, where a run finds the first
      // answer, marking it used now, after the clean-up selected both and
      // before it drops them.
      const racing = new Proxy(db, {
        get: (target, name, receiver) => {
          if (name !== "delete") {
            const value: unknown = Reflect.get(target, name, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (table: typeof cache) => ({
            where: async (condition: Condition) => {
              expect(await findKept(target, used, now)).toBeDefined();
              return target.delete(table).where(condition);
            },
          });
        },
      });
      const removed = await removeUnused(
        racing,
        new Date(now.getTime() - 90 * DAY_MS),
        500
      );
      expect(removed).toBe(1);
      expect((await t.entries()).map(entry => entry.cacheKey)).toEqual([used]);
    });

    it("drops a refused answer only while its entry still holds it: one kept under the key since stays", async () => {
      const db = t.cacheSite().db;
      const key = "c".repeat(64);
      await keptAt(key, { caption: "the refused one" });
      const found = await findKept(db, key, new Date());
      if (found === undefined) throw new Error("the answer was not kept");
      // A fresh run keeps a new answer under the key meanwhile.
      await keptAt(key, { alt: "the fresh one" });
      await forgetIfUnchanged(db, key, found.stored);
      const [entry] = await t.entries();
      expect(entry?.output).toEqual({ answer: { alt: "the fresh one" } });

      // Unchanged since it was read, it is dropped.
      const again = await findKept(db, key, new Date());
      if (again === undefined) throw new Error("the fresh answer was not kept");
      await forgetIfUnchanged(db, key, again.stored);
      expect(await t.entries()).toEqual([]);
    });

    it("clears exactly the task named, keeping tasks whose names differ only in case or accents", async () => {
      const db = t.cacheSite().db;
      // Four distinct tasks of one owner, two pairs a case- and
      // accent-insensitive comparison (MySQL's default) would take as one.
      const names = ["Summarize", "summarize", "décrire", "decrire"];
      for (const [index, name] of names.entries()) {
        await keepAnswer(
          db,
          {
            key: String(index).repeat(64),
            owner: OWNER,
            name,
            answer: { name },
          },
          new Date()
        );
      }
      expect(await clearTask(db, OWNER, "Summarize")).toBe(1);
      expect(await clearTask(db, OWNER, "décrire")).toBe(1);
      expect((await t.entries()).map(entry => entry.taskName).sort()).toEqual([
        "decrire",
        "summarize",
      ]);
    });
  }
);
