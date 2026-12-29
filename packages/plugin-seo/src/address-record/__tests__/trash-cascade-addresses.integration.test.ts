/**
 * The SEO plugin's address record across the trash: an entry a delete takes
 * with the deleted one, through a relation the database deletes it by, leaves
 * the record, and a restore claims its address again or is refused, rolled
 * back, where another page took it meanwhile, a restore racing that page's
 * save included.
 *
 * What would separate a sound record from a broken one: a cascaded entry's
 * row kept, so the next page at its address is refused; a restore bringing an
 * entry back live at an address another page holds, so two pages serve it;
 * and a restore and a save racing for one address that both commit, or that
 * deadlock.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keptSeoContext } from "../../not-found/report";
import { seoPlugin } from "../../plugin";
import { heldRows } from "../store";

// Builder types made here, by slugs no other file of the suite uses.
const AUTHORS = "seotrash_authors";
const LINKS = "seotrash_links";
const SHORTS = "seotrash_shorts";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/**
 * A plugin standing in for the site's settings: the address of each type made
 * in the Schema Builder here, links and shorts sharing one space. It hands
 * its context over, to let go of a claim directly.
 */
function addressSource() {
  const seen: { ctx?: PluginContext } = {};
  const plugin = definePlugin({
    name: "@test/trash-address-source",
    version: "1.0.0",
    nextly: ">=0.0.0",
    init(ctx) {
      seen.ctx = ctx;
      ctx.filters.add(
        "publicAddress.template",
        (value: string | undefined, context: { slug: string }) =>
          context.slug === LINKS || context.slug === SHORTS
            ? "/go/{handle}"
            : value
      );
    },
  });
  return { plugin, seen };
}

/** Authors; links at /go/{handle}, deleted with their author; shorts at /go/{handle}. */
async function boot(dialect: TestDialect) {
  // In development a Builder type's table, and its foreign keys, apply at once.
  vi.stubEnv("NODE_ENV", "development");
  const { plugin, seen } = addressSource();
  current = await createTestNextly({
    dialect,
    plugins: [seoPlugin({ collections: ["pages"] }), plugin],
    collections: [
      defineCollection({
        slug: "pages",
        status: true,
        fields: [text({ name: "title" }), text({ name: "slug" })],
        publicAddress: "/{slug}",
      }),
    ],
  });
  const handler = current.getService("collectionsHandler") as unknown as {
    createCollection(
      data: Record<string, unknown>
    ): Promise<{ success: boolean }>;
  };
  const make = async (name: string, fields: Record<string, unknown>[]) => {
    const created = await handler.createCollection({
      name,
      label: name,
      fields,
    });
    expect(created.success, JSON.stringify(created)).toBe(true);
  };
  await make(AUTHORS, [{ name: "name", type: "text" }]);
  await make(LINKS, [
    { name: "title", type: "text" },
    { name: "handle", type: "text" },
    {
      name: "author",
      type: "relationship",
      options: {
        target: AUTHORS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    },
  ]);
  await make(SHORTS, [
    { name: "title", type: "text" },
    { name: "handle", type: "text" },
  ]);
  const ctx = seen.ctx;
  if (!ctx) throw new Error("the helper plugin never started");
  return { t: current, ctx };
}

async function create(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  return String((await t.nextly.create({ collection, data })).item.id);
}

/** The record's address rows, as `locale|path` → `collection:id`. */
/**
 * Whether a transaction in this test's database is waiting for a lock another
 * one holds, asked on a connection of its own: the sign that a write has
 * reached a row an open transaction holds and waits behind it.
 */
async function aTransactionWaits(
  t: TestNextly,
  dialect: TestDialect
): Promise<boolean> {
  const sql =
    dialect === "mysql"
      ? "SELECT COUNT(*) AS waiting FROM information_schema.innodb_trx trx JOIN information_schema.processlist p ON p.id = trx.trx_mysql_thread_id WHERE trx.trx_state = 'LOCK WAIT' AND p.db = DATABASE()"
      : "SELECT COUNT(*) AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()";
  const [row] = await t.adapter.executeQuery<{ waiting: number | string }>(sql);
  return Number(row?.waiting ?? 0) > 0;
}

/** {@link aTransactionWaits}, asked until it is so or `ms` have passed. */
async function untilATransactionWaits(
  t: TestNextly,
  dialect: TestDialect,
  ms = 15_000
): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await aTransactionWaits(t, dialect)) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return false;
}

async function recorded() {
  const seo = keptSeoContext();
  if (seo === undefined) throw new Error("the SEO plugin never started");
  return Object.fromEntries(
    (await heldRows(seo)).map(row => [
      `${row.address?.locale}|${row.address?.path}`,
      `${row.holder?.collection}:${row.holder?.id}`,
    ])
  );
}

/** An author with a link at /go/x, deleted, so the link is in the trash with it. */
async function deletedAuthorWithLink(t: TestNextly) {
  const author = await create(t, AUTHORS, { name: "Ann" });
  const link = await create(t, LINKS, { title: "First", handle: "x", author });
  expect(await recorded()).toEqual({ "en|/go/x": `${LINKS}:${link}` });
  await t.nextly.delete({ collection: AUTHORS, id: author });
  return { author, link };
}

/**
 * Let go of the link's claim by hand, as a delete now does: a restore test
 * then judges the restore alone, whatever a delete left in the record.
 */
async function forget(ctx: PluginContext, link: string): Promise<void> {
  await ctx.services.collections.withTransaction(tx =>
    ctx.publicAddresses.move(
      [{ holder: { collection: LINKS, id: link }, holds: [] }],
      tx
    )
  );
}

describe.each(getConfiguredTestDialects())(
  "the SEO address record across the trash (%s)",
  dialect => {
    it("drops the row of a link deleted with its author, so its address is free", async () => {
      const { t } = await boot(dialect);

      await deletedAuthorWithLink(t);

      expect(await recorded()).toEqual({});
      const next = await create(t, SHORTS, { title: "Next", handle: "x" });
      expect(await recorded()).toEqual({ "en|/go/x": `${SHORTS}:${next}` });
    });

    it("refuses a restore whose link's address another page took, keeping that page's row", async () => {
      const { t, ctx } = await boot(dialect);
      const { author, link } = await deletedAuthorWithLink(t);
      await forget(ctx, link);
      const other = await create(t, SHORTS, { title: "Second", handle: "x" });

      await expect(
        t.nextly.trash.restore({ id: author })
      ).rejects.toMatchObject({
        code: "DUPLICATE",
        publicMessage: `An entry deleted together with this one ("First" in "${LINKS}") had /go/x (en), which is now the address of "Second" in "${SHORTS}", so this entry cannot be restored. Give that page another address, then restore this entry again.`,
      });
      expect(await recorded()).toEqual({ "en|/go/x": `${SHORTS}:${other}` });
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);
    });

    it.skipIf(dialect === "sqlite")(
      "refuses a restore that reaches an address while a save claiming it is still open",
      async () => {
        const { t, ctx } = await boot(dialect);
        const { author, link } = await deletedAuthorWithLink(t);
        await forget(ctx, link);
        // The save's own handler runs after the address phase (on '*') has
        // written its claim, and holds the save's transaction open on a gate.
        // The save is let go only once the restore is seen waiting behind
        // that claim, so the restore has reached its re-claim while the claim
        // is written but not committed: the overlap is observed, not timed.
        // A restore that judged only committed claims, without waiting for
        // the open one, would never wait, and both would commit.
        let open = () => {};
        const gate = new Promise<void>(resolve => {
          open = resolve;
        });
        let entered = () => {};
        const holding = new Promise<void>(resolve => {
          entered = resolve;
        });
        t.hooks.registerInTransaction(SHORTS, async () => {
          entered();
          await gate;
        });
        const settle = <T>(work: Promise<T>) =>
          work.then(
            value => ({ ok: true as const, value }),
            (reason: unknown) => ({ ok: false as const, reason })
          );

        const save = settle(create(t, SHORTS, { title: "Racer", handle: "x" }));
        await holding;
        const restore = settle(t.nextly.trash.restore({ id: author }));
        const waited = await untilATransactionWaits(t, dialect);
        open();
        const [saved, restored] = await Promise.all([save, restore]);

        expect(waited).toBe(true);
        expect(saved.ok).toBe(true);
        expect(restored.ok ? "restored" : restored.reason).toMatchObject({
          code: "DUPLICATE",
        });
        expect(await recorded()).toEqual({
          "en|/go/x": `${SHORTS}:${saved.ok ? saved.value : ""}`,
        });
        expect(
          (await t.nextly.trash.list({})).items.map(item => item.itemId)
        ).toEqual([author]);
      }
    );
  }
);
