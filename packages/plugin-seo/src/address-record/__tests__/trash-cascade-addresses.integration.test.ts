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
      "lets exactly one of a restore and a save racing for one address commit",
      async () => {
        const { t, ctx } = await boot(dialect);
        const { author, link } = await deletedAuthorWithLink(t);
        await forget(ctx, link);

        const [restore, save] = await Promise.allSettled([
          t.nextly.trash.restore({ id: author }),
          create(t, SHORTS, { title: "Racer", handle: "x" }),
        ]);

        const settled = [restore, save].map(each => each.status);
        expect(settled.sort()).toEqual(["fulfilled", "rejected"]);
        const lost = restore.status === "rejected" ? restore : save;
        expect(lost.status === "rejected" && lost.reason).toMatchObject({
          code: "DUPLICATE",
        });
        expect(await recorded()).toEqual({
          "en|/go/x":
            save.status === "fulfilled"
              ? `${SHORTS}:${save.value}`
              : `${LINKS}:${link}`,
        });
      }
    );
  }
);
