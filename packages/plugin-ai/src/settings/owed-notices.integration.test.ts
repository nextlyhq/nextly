/**
 * What the starts saw of the config's providers, and the notices the owners
 * are owed, on a real settings table, on each dialect: each reads back as it
 * was kept, one try is taken by one start alone however many ask at once, and
 * a change that could not be recorded takes its own notice back and no other.
 *
 * What separates it from a plausible broken one: keys read by a range whose
 * end only some databases sort after them, so nothing is found on the others;
 * a take that reads first and writes after, which two starts at once both
 * pass; a dialect whose update answers no count, so nothing is ever taken;
 * and a match that reaches into another change's notice.
 */
import type { PluginContext, SuperAdminEmailInput } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resolveOptions, type AIProviderOptions } from "../options";
import { aiPlugin } from "../plugin";
import { settings } from "../schema/tables";

import { PROVIDER_CHANGE_AUDIT } from "./audit";
import { noticeKey, type OwedNotice } from "./owed-notices";
import { seenSetOf } from "./provider-changes";
import { owedNoticeStore, seenSetStore } from "./store";

const SLOW = 180_000;

/** The site as a production start reads it. */
const PRODUCTION = {
  read: () => Promise.resolve({ environment: "production", held: false }),
};
const START = Date.parse("2026-12-25T00:00:00Z");

/** Has a start claim `generation`, whose change the owners are owed a notice of. */
async function claimed(db: PluginContext["db"], generation: number) {
  const { change, now, triedAt } = owedFor(generation);
  expect(
    await seenSetStore(db).claim(generation, now, { change, at: triedAt })
  ).toBe(true);
}

const owedFor = (generation: number): OwedNotice => ({
  generation,
  tries: 0,
  triedAt: START,
  change: {
    added: [{ id: "mistral", kind: "mistral" }],
    readdressed: [{ id: "ollama", kind: "openai-compatible" }],
    removed: [],
  },
  now: {
    providers: [{ id: "mistral", kind: "mistral", address: "a".repeat(64) }],
  },
});

describe.each(getConfiguredTestDialects())(
  "the providers seen and the owners' owed notices on %s",
  (dialect: TestDialect) => {
    let site: TestNextly | undefined;
    let ctx: PluginContext;

    beforeAll(async () => {
      const plugin = aiPlugin({ providers: [{ kind: "openai" }] });
      site = await createTestNextly({
        dialect,
        plugins: [
          {
            ...plugin,
            init: async (made: PluginContext) => {
              ctx = Object.create(made, {
                site: { value: PRODUCTION },
              }) as PluginContext;
              await plugin.init?.(ctx);
            },
          },
        ],
      });
    }, SLOW);

    afterAll(async () => {
      await site?.destroy();
    });

    it("answers the newest set of providers a start saw, and prunes the older ones alone", async () => {
      const store = seenSetStore(ctx.db);
      const setOf = (id: string) => ({
        providers: [{ id, kind: "mistral" as const, address: "b".repeat(64) }],
      });
      // What the site's own start saw, which the pruning below takes too.
      const own = await vi.waitFor(async () => {
        const seen = await store.latest();
        if (seen === null) throw new Error("the start has kept nothing yet");
        return seen;
      });
      await store.claim(98, setOf("first"));
      await store.claim(100, setOf("last"));
      await store.claim(99, setOf("between"));
      expect(await store.latest()).toEqual({
        generation: 100,
        set: setOf("last"),
      });

      await store.prune(100);
      expect(await store.latest()).toEqual({
        generation: 100,
        set: setOf("last"),
      });
      // Pruned: each can be claimed again, which a kept one refuses.
      expect(await store.claim(99, setOf("again"))).toBe(true);
      expect(await store.claim(100, setOf("again"))).toBe(false);
      for (const generation of [99, 100]) await store.release(generation);
      await store.claim(own.generation, own.set);
    });

    it("reads each notice back as it was kept with its change, oldest first, and settles one once", async () => {
      const store = owedNoticeStore(ctx.db);
      await claimed(ctx.db, 12);
      await claimed(ctx.db, 3);
      expect(await store.all()).toEqual([owedFor(3), owedFor(12)]);

      expect(await store.settle(owedFor(3))).toBe(true);
      expect(await store.settle(owedFor(3))).toBe(false);
      expect(await store.settle(owedFor(12))).toBe(true);
      expect(await store.all()).toEqual([]);
      for (const generation of [3, 12]) {
        await seenSetStore(ctx.db).release(generation);
      }
    });

    it("keeps a claim and its notice together, or neither", async () => {
      const seen = seenSetStore(ctx.db);
      const { change, now } = owedFor(2);
      // A notice is there already, so keeping this claim's own fails: the
      // claim made just before it, in the same transaction, must go too.
      const kept = { key: noticeKey(2, 0), value: {}, updatedBy: null };
      await ctx.db.insert(settings, kept);
      await expect(seen.claim(2, now, { change, at: START })).rejects.toThrow();
      await seen.release(2);
      expect(await seen.claim(2, now, { change, at: START })).toBe(true);
      await seen.release(2);
    });

    it("gives one try to one start alone, however many ask at once", async () => {
      const store = owedNoticeStore(ctx.db);
      await claimed(ctx.db, 2);

      const taken = await Promise.all(
        Array.from({ length: 6 }, () => store.take(owedFor(2), START + 1_000))
      );

      const once = { ...owedFor(2), tries: 1, triedAt: START + 1_000 };
      expect(taken.filter(each => each !== null)).toEqual([once]);
      expect(await store.all()).toEqual([once]);
      await seenSetStore(ctx.db).release(2);
    });

    it("gives a change back with its notice, whatever its tries, and nothing beside it", async () => {
      const store = owedNoticeStore(ctx.db);
      const seen = seenSetStore(ctx.db);
      for (const generation of [4, 5, 6]) await claimed(ctx.db, generation);
      await store.take(owedFor(5), START);

      await seen.release(5);

      expect(
        (await store.all()).map(each => noticeKey(each.generation, each.tries))
      ).toEqual([noticeKey(4, 0), noticeKey(6, 0)]);
      expect(await seen.claim(4, { providers: [] })).toBe(false);
      expect(await seen.claim(5, { providers: [] })).toBe(true);
      for (const generation of [4, 5, 6]) await seen.release(generation);
    });

    /**
     * The package started again on the site's own tables with `providers`, as
     * a deploy that changes the config starts it, `servers` of them at once:
     * what core was asked to email the owners, each answered as queued.
     */
    async function startedWith(
      providers: AIProviderOptions[],
      servers = 1
    ): Promise<SuperAdminEmailInput[]> {
      const asked: SuperAdminEmailInput[] = [];
      const notify = {
        superAdmins: (input: SuperAdminEmailInput) => {
          asked.push(input);
          return Promise.resolve({ status: "queued", recipients: 1 } as const);
        },
      };
      await Promise.all(
        Array.from({ length: servers }, () =>
          aiPlugin({ providers }).init?.(
            Object.create(ctx, {
              notify: { value: notify },
              site: { value: PRODUCTION },
            }) as PluginContext
          )
        )
      );
      // The comparison runs after the start: over once the set is the last
      // seen and no notice of it is owed, and then given time for another.
      const now = seenSetOf(resolveOptions({ providers }));
      await vi.waitFor(
        async () => {
          expect((await seenSetStore(ctx.db).latest())?.set).toEqual(now);
          expect(await owedNoticeStore(ctx.db).all()).toEqual([]);
        },
        { timeout: 20_000 }
      );
      await new Promise(resolve => setTimeout(resolve, 500));
      return asked;
    }

    /** How many changes of the providers the activity log holds. */
    const recorded = async () => {
      const rows = await site!.adapter.executeQuery<{ kind: string }>(
        "SELECT kind FROM audit_log"
      );
      return rows.filter(row => row.kind === PROVIDER_CHANGE_AUDIT.kind).length;
    };

    const OPENAI: AIProviderOptions = { kind: "openai" };
    const MISTRAL: AIProviderOptions = { kind: "mistral" };
    const GOOGLE: AIProviderOptions = { kind: "google" };

    it("sorts the keys as its database does: by their bytes on SQLite alone", async () => {
      // What the cases below are evidence of. PostgreSQL's test database sorts
      // by a language (en_US.utf8) and MySQL's column by one too, and both
      // weigh ":" and ";" apart from their bytes, so no key lies between a
      // prefix ending in each. On a database sorted by bytes ("C") they would
      // pass for a reader of such a range as well.
      const key = dialect === "mysql" ? "`key`" : '"key"';
      const between = await site!.adapter.executeQuery<{ key: string }>(
        `SELECT ${key} FROM ai__settings WHERE ${key} >= 'provider-set:' AND ${key} < 'provider-set;'`
      );
      expect(between).toHaveLength(dialect === "sqlite" ? 1 : 0);
    });

    it("records and emails nothing at a later start with the same providers", async () => {
      const before = await recorded();
      expect(await startedWith([OPENAI])).toEqual([]);
      expect(await recorded()).toBe(before);
    });

    it("tells the owners once of everything that changed since the set last seen, however many servers start at once", async () => {
      const before = await recorded();

      const asked = await startedWith([OPENAI, MISTRAL, GOOGLE], 4);

      expect(asked).toHaveLength(1);
      expect(asked[0]?.body).toContain(
        "Added: google (google), mistral (mistral)"
      );
      expect(await recorded()).toBe(before + 1);
      // And nothing more at the next start.
      expect(await startedWith([OPENAI, MISTRAL, GOOGLE])).toEqual([]);
      expect(await recorded()).toBe(before + 1);
    });
  }
);
