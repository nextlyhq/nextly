/**
 * New addresses keep the title's own letters, on every database this process
 * can reach, and every saved address stays exactly as it is.
 *
 * What separates the rule from a plausible broken one, per database:
 * - two titles that differ only in accent marks get two addresses and each
 *   opens its own entry (MySQL's default collation held them as one, and its
 *   unique index refused the second);
 * - a title with no Latin letter keeps its own (`ہمارے-بارے-میں`), numbered
 *   when taken, and one of emoji alone gets the collection's fallback word;
 * - an address saved under the earlier rules (with `_`, a `/` path, capitals)
 *   reads back unchanged after a save of something else that sends it back,
 *   and after a rename of its title;
 * - a collection set to Latin-only addresses keeps the earlier rule;
 * - a lookup with capitals or a decomposed accent reaches the address the
 *   rule made, while an address saved with capitals is served as saved.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineCollection } from "../../../collections/config/define-collection";
import { text } from "../../../collections/fields";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { resolveContent } from "../../../runtime/routing/resolve-content";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { TRUSTS_EVERY_COLLECTION } from "../../../services/collections/trust-grant";

const PAGES = defineCollection({
  slug: "addr_pages",
  fields: [text({ name: "title" }), text({ name: "body" })],
  db: { slugPaths: true, slugFallback: "page" },
});

const POSTS = defineCollection({
  slug: "addr_posts",
  fields: [text({ name: "title" }), text({ name: "body" })],
});

const LATIN = defineCollection({
  slug: "addr_latin",
  fields: [text({ name: "title" })],
  db: { slugLetters: "latin" },
});

type Entry = { id: string; slug: string; title: string };

describe.each(getConfiguredTestDialects())(
  "addresses in every script (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        collections: [PAGES, POSTS, LATIN],
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    async function create(
      collection: string,
      data: Record<string, unknown>
    ): Promise<Entry> {
      return (await t.nextly.create({ collection, data })).item as Entry;
    }

    async function read(collection: string, id: string): Promise<Entry> {
      return (await t.nextly.findByID({ collection, id })) as Entry;
    }

    /** The entry `slug` opens, as the content route resolves it. */
    async function opens(
      collection: string,
      slug: string
    ): Promise<string | undefined> {
      // Trusted: the access rules are not what is under test here.
      const found = await resolveContent(collection, slug, {
        nextly: t.nextly,
        status: "all",
        overrideAccess: true,
        trustedCollections: TRUSTS_EVERY_COLLECTION,
      });
      return found === null ? undefined : String(found.id);
    }

    it("gives two titles that differ only in accent marks two addresses, each opening its own entry", async () => {
      const accented = await create("addr_posts", { title: "Café" });
      const plain = await create("addr_posts", { title: "Cafe" });
      expect(accented.slug).toBe("café");
      expect(plain.slug).toBe("cafe");
      expect(await opens("addr_posts", "café")).toBe(accented.id);
      expect(await opens("addr_posts", "cafe")).toBe(plain.id);
      // A request spelled with a decomposed accent reaches the composed one.
      expect(await opens("addr_posts", "Café")).toBe(accented.id);
    });

    it("keeps an Urdu title's own letters, numbered when taken", async () => {
      const first = await create("addr_posts", { title: "ہمارے بارے میں" });
      const second = await create("addr_posts", { title: "ہمارے بارے میں" });
      expect(first.slug).toBe("ہمارے-بارے-میں");
      expect(second.slug).toBe("ہمارے-بارے-میں-2");
      expect(await opens("addr_posts", "ہمارے-بارے-میں")).toBe(first.id);
      expect(await opens("addr_posts", "ہمارے-بارے-میں-2")).toBe(second.id);
    });

    it("gives a title of emoji the collection's fallback word, numbered when taken", async () => {
      const first = await create("addr_pages", { title: "🚀🎉" });
      const second = await create("addr_pages", { title: "🎉" });
      expect(first.slug).toBe("page");
      expect(second.slug).toBe("page-2");
    });

    it("keeps each address unique within the path it is served at", async () => {
      const accented = await create("addr_pages", {
        title: "Docs café",
        slug: "docs/café",
      });
      const plain = await create("addr_pages", {
        title: "Docs cafe",
        slug: "docs/cafe",
      });
      expect(accented.slug).toBe("docs/café");
      expect(plain.slug).toBe("docs/cafe");
      expect(await opens("addr_pages", "docs/café")).toBe(accented.id);
      expect(await opens("addr_pages", "docs/cafe")).toBe(plain.id);
      const taken = await t.nextly
        .create({
          collection: "addr_pages",
          data: { title: "Again", slug: "docs/cafe" },
        })
        .then(
          () => "stored",
          (error: unknown) => (error as { code?: string }).code
        );
      expect(taken).toBe("DUPLICATE");
    });

    it("keeps a saved address when its title is renamed", async () => {
      const entry = await create("addr_posts", { title: "About us" });
      await t.nextly.update({
        collection: "addr_posts",
        id: entry.id,
        data: { title: "ہمارے بارے میں", _overwrite: true },
      });
      expect((await read("addr_posts", entry.id)).slug).toBe("about-us");
    });

    it("keeps every address saved under the earlier rules exactly as stored after a save of something else", async () => {
      const saved = [
        { collection: "addr_posts", stored: "plain-ascii" },
        { collection: "addr_posts", stored: "with_underscore" },
        { collection: "addr_pages", stored: "guides/getting-started" },
        { collection: "addr_posts", stored: "About-Us" },
        { collection: "addr_pages", stored: "Docs/Install_Guide" },
      ];
      const entries: Array<{ collection: string; id: string; stored: string }> =
        [];
      for (const { collection, stored } of saved) {
        const entry = await create(collection, {
          title: `Seed ${stored}`,
          slug: `seed-${entries.length}`,
        });
        // Written straight to the column, as an earlier release or an import
        // left it: capitals included, which today's rule would lowercase.
        await t.adapter.update(
          `dc_${collection}`,
          { slug: stored },
          { and: [{ column: "id", op: "=", value: entry.id }] }
        );
        entries.push({ collection, id: entry.id, stored });
      }

      for (const { collection, id, stored } of entries) {
        const before = await read(collection, id);
        expect(before.slug).toBe(stored);
        // The entry form sends the whole entry back, its address and the
        // version it read included.
        await t.nextly.update({
          collection,
          id,
          data: { ...before, body: "edited" },
        });
        // A save that leaves the address out.
        await t.nextly.update({
          collection,
          id,
          data: { body: "again", _overwrite: true },
        });
        expect((await read(collection, id)).slug).toBe(stored);
        expect(await opens(collection, stored)).toBe(id);
      }
    });

    it("reaches a lowercase address from capitals, and serves one saved with capitals as saved", async () => {
      const lower = await create("addr_posts", { title: "Contact" });
      expect(lower.slug).toBe("contact");
      expect(await opens("addr_posts", "Contact")).toBe(lower.id);
      expect(await opens("addr_posts", "CONTACT")).toBe(lower.id);
    });

    it("still refuses a case twin where a uniqueness hook asks for case-blind comparison", async () => {
      await t.adapter.update(
        "dynamic_collections",
        {
          hooks: [
            {
              hookId: "unique-validation",
              hookType: "beforeChange",
              enabled: true,
              config: {
                field: "slug",
                caseInsensitive: true,
                errorMessage: "That address is taken.",
              },
            },
          ],
        },
        { and: [{ column: "slug", op: "=", value: "addr_latin" }] }
      );
      try {
        const saved = await create("addr_latin", {
          title: "Contact",
          slug: "x-1",
        });
        await t.adapter.update(
          "dc_addr_latin",
          { slug: "Contact-Us" },
          { and: [{ column: "id", op: "=", value: saved.id }] }
        );
        const twin = await t.nextly
          .create({
            collection: "addr_latin",
            data: { title: "Contact", slug: "contact-us" },
          })
          .then(
            () => "stored",
            (error: unknown) => JSON.stringify(error)
          );
        expect(twin).toContain("That address is taken.");
        // Not a wildcard: `_` in the value checked matches only `_`.
        await create("addr_latin", { title: "Contact", slug: "contactxus" });
        expect(
          (await create("addr_latin", { title: "Contact", slug: "contact_us" }))
            .slug
        ).toBe("contact_us");
      } finally {
        await t.adapter.update(
          "dynamic_collections",
          { hooks: [] },
          { and: [{ column: "slug", op: "=", value: "addr_latin" }] }
        );
      }
    });

    it("keeps the earlier rule for a collection set to Latin-only addresses", async () => {
      const accented = await create("addr_latin", { title: "Café & menu" });
      expect(accented.slug).toBe("cafe-menu");
      const urdu = await create("addr_latin", { title: "ہمارے بارے میں" });
      expect(urdu.slug).toMatch(/^entry-\d+-[a-z0-9]+$/);
    });

    it("tells the admin's entry form which letters each collection's addresses keep", async () => {
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      const latin = (
        await handler.getCollection({ collectionName: "addr_latin" })
      ).data as { slugLetters?: unknown } | null;
      const posts = (
        await handler.getCollection({ collectionName: "addr_posts" })
      ).data as { slugLetters?: unknown } | null;
      expect(latin?.slugLetters).toBe("latin");
      expect(posts?.slugLetters).toBe("any");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a translated address saved under the earlier rules (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: "addr_translated",
            localized: true,
            fields: [
              text({ name: "title", localized: true }),
              text({ name: "slug", localized: true }),
              text({ name: "body" }),
            ],
          }),
        ],
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("is kept exactly as stored after a save of something else in its language", async () => {
      const created = await t.nextly.create({
        collection: "addr_translated",
        locale: "en",
        data: { title: "About us", slug: "about" },
      });
      const id = String(created.item.id);
      await t.nextly.update({
        collection: "addr_translated",
        id,
        locale: "de",
        data: { title: "Über uns", slug: "ueber", _overwrite: true },
      });
      // Written straight to the translations table, as an earlier release
      // or an import left it: capitals, which today's rule would lowercase.
      await t.adapter.update(
        "dc_addr_translated_locales",
        { slug: "Ueber-Uns" },
        {
          and: [
            { column: "_parent", op: "=", value: id },
            { column: "_locale", op: "=", value: "de" },
          ],
        }
      );
      const before = (await t.nextly.findByID({
        collection: "addr_translated",
        id,
        locale: "de",
      })) as Record<string, unknown>;
      expect(before.slug).toBe("Ueber-Uns");
      // The entry form sends the whole entry back in its language.
      await t.nextly.update({
        collection: "addr_translated",
        id,
        locale: "de",
        data: { ...before, body: "edited" },
      });
      const after = (await t.nextly.findByID({
        collection: "addr_translated",
        id,
        locale: "de",
      })) as Record<string, unknown>;
      expect(after.slug).toBe("Ueber-Uns");
    });
  }
);
