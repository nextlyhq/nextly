/**
 * A plugin's own collection that holds the site's content and declares where
 * it is served is one of the site's types: its entries have public
 * addresses, hold them on a save, and are listed for a participant to catch
 * up with. A plugin may choose one of its entries to be served at the site's
 * home root (`ctx.publicAddresses.siteRoot`), which every reader then answers
 * as that entry's address; only the plugin contributing the collection may,
 * and only one collection can be answered for.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection } from "../../../collections/config/define-collection";
import { text } from "../../../collections/fields/helpers";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import type {
  PublicAddressParticipant,
  SiteRootProvider,
} from "../../../plugins/plugin-public-addresses";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { publicAddressOf, publicAddressesOf } from "../public-address";

import { memoryParticipant } from "./memory-participant";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The entry a test chooses for the home root, by language. */
interface RootChoice {
  byLanguage: Map<string, string>;
  /** Each language asked, in order, and whether a transaction was handed. */
  asked: { locale: string; inTransaction: boolean }[];
}

/**
 * A plugin contributing `guides`, which holds the site's content at
 * `/guides/{slug}`, and `notes`, which does not; it keeps an address record
 * in memory and, when `root` is given, chooses the home root's entry. `asks`
 * names the collection it answers the root for.
 */
function guidesPlugin(
  participant: PublicAddressParticipant,
  root?: RootChoice,
  asks = "guides"
) {
  const seen: { ctx?: PluginContext } = {};
  const plugin = definePlugin({
    name: "@test/guides",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      collections: [
        defineCollection({
          slug: "guides",
          status: true,
          siteContent: true,
          access: { read: () => true },
          fields: [text({ name: "title" }), text({ name: "slug" })],
          publicAddress: "/guides/{slug}",
        }),
        defineCollection({
          slug: "notes",
          fields: [text({ name: "title" }), text({ name: "slug" })],
        }),
      ],
    },
    init(ctx) {
      seen.ctx = ctx;
      ctx.publicAddresses.participate(participant);
      if (root !== undefined) {
        const provider: SiteRootProvider = {
          collection: asks,
          holderIn: async (locale, { transaction }) => {
            root.asked.push({
              locale,
              inTransaction: transaction !== undefined,
            });
            return root.byLanguage.get(locale) ?? null;
          },
        };
        ctx.publicAddresses.siteRoot(provider);
      }
    },
  });
  return { plugin, seen };
}

/**
 * A plugin of its own answering the root: for `guides`, which it does not
 * contribute (`foreign`), or for `docs`, which it contributes as the site's
 * content (`second`).
 */
function otherRootPlugin(kind: "foreign" | "second") {
  return definePlugin({
    name: "@test/other-root",
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: {
      collections: [
        defineCollection({
          slug: "docs",
          status: true,
          siteContent: true,
          fields: [text({ name: "title" }), text({ name: "slug" })],
          publicAddress: "/docs/{slug}",
        }),
      ],
    },
    init(ctx) {
      ctx.publicAddresses.siteRoot({
        collection: kind === "foreign" ? "guides" : "docs",
        holderIn: async () => null,
      });
    },
  });
}

/** {@link memoryParticipant} as a plugin hands it over. */
function pluginParticipant(record = memoryParticipant()) {
  const participant: PublicAddressParticipant = {
    holderOf: (address, asker, batch) =>
      record.runner.holderOf(address, asker, batch, undefined as never, {}),
    record: batch => record.runner.record(batch, undefined as never, {}),
  };
  return { record, participant };
}

async function boot(
  dialect: TestDialect,
  options: {
    root?: RootChoice;
    asks?: string;
    other?: "foreign" | "second";
  } = {}
) {
  const { record, participant } = pluginParticipant();
  const { plugin, seen } = guidesPlugin(
    participant,
    options.root,
    options.asks
  );
  current = await createTestNextly({
    dialect,
    plugins: [
      plugin,
      ...(options.other === undefined ? [] : [otherRootPlugin(options.other)]),
    ],
  });
  const ctx = seen.ctx;
  if (!ctx) throw new Error("the plugin never started");
  return { t: current, ctx, record };
}

async function guide(t: TestNextly, slug: string): Promise<string> {
  const created = await t.nextly.create({
    collection: "guides",
    data: { title: slug, slug, status: "published" },
  });
  return String(created.item.id);
}

const guides = { kind: "collection", slug: "guides" } as const;

/**
 * Why a boot was refused, as the developer's log reads it: the refusal's own
 * log message, under the plugin's failed start.
 */
async function refusal(booting: Promise<unknown>): Promise<string> {
  const error: unknown = await booting.then(
    () => null,
    (thrown: unknown) => thrown
  );
  expect(error).not.toBeNull();
  const messages: string[] = [];
  for (
    let at: unknown = error;
    at instanceof Error;
    at = (at as { cause?: unknown }).cause
  ) {
    messages.push(at.message);
    const logged = (at as { logMessage?: unknown }).logMessage;
    if (typeof logged === "string") messages.push(logged);
  }
  return messages.join(" | ");
}

describe.each(getConfiguredTestDialects())(
  "a plugin's collection holding the site's content (%s)",
  dialect => {
    it("is one of the site's types, its entries at their declared address", async () => {
      const { t, ctx, record } = await boot(dialect);
      expect(await ctx.publicAddresses.types()).toContainEqual(guides);
      // A plugin's other collection is never a page of the site.
      expect(await ctx.publicAddresses.types()).not.toContainEqual({
        kind: "collection",
        slug: "notes",
      });

      const id = await guide(t, "install");
      expect(await publicAddressOf(guides, { id, slug: "install" })).toEqual({
        status: "resolved",
        path: "/guides/install",
      });
      // A save holds it, as a site's own entry's save does.
      expect(record.held()).toEqual({ "en|/guides/install": `guides:${id}` });
      const listed = await ctx.publicAddresses.held({ type: guides });
      expect(listed.items.map(item => item.holds)).toEqual([
        [{ locale: "en", path: "/guides/install" }],
      ]);
    });

    it("serves the entry the plugin chooses at the home root, read once a batch", async () => {
      const root: RootChoice = { byLanguage: new Map(), asked: [] };
      const { t, ctx, record } = await boot(dialect, { root });
      const first = await guide(t, "welcome");
      const second = await guide(t, "install");
      root.byLanguage.set("en", first);

      root.asked.length = 0;
      const addresses = await publicAddressesOf(guides, [
        { id: first, slug: "welcome" },
        { id: second, slug: "install" },
      ]);
      expect(addresses).toEqual([
        { status: "resolved", path: "/" },
        { status: "resolved", path: "/guides/install" },
      ]);
      // Two entries, one question of the plugin.
      expect(root.asked).toEqual([{ locale: "en", inTransaction: false }]);

      // A save of the chosen entry holds the root, asked on the save's own
      // transaction.
      root.asked.length = 0;
      await t.nextly.update({
        collection: "guides",
        id: first,
        data: { title: "Welcome", _overwrite: true },
      });
      expect(root.asked).toContainEqual({ locale: "en", inTransaction: true });
      expect(record.held()).toMatchObject({ "en|/": `guides:${first}` });
      expect(record.held()["en|/guides/welcome"]).toBeUndefined();

      // A catch-up lists what a save would hold.
      const listed = await ctx.publicAddresses.held({ type: guides });
      expect(
        listed.items.find(item => item.holder.id === first)?.holds
      ).toEqual([{ locale: "en", path: "/" }]);
    });

    it("moves the root to a newly chosen entry when the plugin asks again what each holds", async () => {
      const root: RootChoice = { byLanguage: new Map(), asked: [] };
      const { t, ctx, record } = await boot(dialect, { root });
      const first = await guide(t, "welcome");
      const second = await guide(t, "install");
      expect(record.held()).toEqual({
        "en|/guides/welcome": `guides:${first}`,
        "en|/guides/install": `guides:${second}`,
      });

      // Both entries as stored, read before the change: nothing about them
      // changes but which one the plugin chooses.
      const documents = await Promise.all(
        [first, second].map(async entry => ({
          collection: "guides",
          id: entry,
          document: (await t.nextly.findByID({
            collection: "guides",
            id: entry,
          })) as Record<string, unknown>,
        }))
      );
      /** Choose `id` in the plugin's store, and ask again on one transaction. */
      const choose = (id: string) =>
        ctx.services.collections.withTransaction(async transaction => {
          root.byLanguage.set("en", id);
          return ctx.publicAddresses.recheck(documents, transaction);
        });

      expect((await choose(first)).refused).toEqual([]);
      expect(record.held()).toEqual({
        "en|/": `guides:${first}`,
        "en|/guides/install": `guides:${second}`,
      });

      // Another choice: the first is back at its own address.
      expect((await choose(second)).refused).toEqual([]);
      expect(record.held()).toEqual({
        "en|/guides/welcome": `guides:${first}`,
        "en|/": `guides:${second}`,
      });
    });

    it("refuses a root answered for a collection the plugin does not contribute as the site's", async () => {
      const root: RootChoice = { byLanguage: new Map(), asked: [] };
      expect(await refusal(boot(dialect, { root, asks: "notes" }))).toMatch(
        /Only the plugin that contributes "notes" with siteContent: true/
      );
    });

    it("refuses a plugin answering the root for another plugin's collection", async () => {
      expect(await refusal(boot(dialect, { other: "foreign" }))).toMatch(
        /Only the plugin that contributes "guides" with siteContent: true/
      );
    });

    it("refuses a second collection answering the root", async () => {
      const root: RootChoice = { byLanguage: new Map(), asked: [] };
      expect(await refusal(boot(dialect, { root, other: "second" }))).toMatch(
        /already answered for "guides"/
      );
    });
  }
);
