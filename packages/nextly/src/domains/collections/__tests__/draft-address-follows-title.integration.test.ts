/**
 * A draft saved with no title (and no name, and no address of its own) has no
 * address yet, and takes one made from its first title on the save that gives
 * it one, by the usual rule. An address a person typed, or one an entry has
 * had while live, never follows the title.
 *
 * "No address yet" is the stored NULL, which only a collection with
 * Draft/Published can hold: its required columns are nullable, and its slug's
 * unique index holds any number of NULLs on every dialect. So the test reads
 * the stored row as well as the API's answer.
 *
 * Against a real database on every configured dialect.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { checkbox, defineCollection, text } from "../../../config";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import type { CollectionsHandler } from "../../../services/collections-handler";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      // Draft/Published, with the system title and slug.
      defineCollection({
        slug: "articles",
        status: true,
        fields: [text({ name: "body" })],
      }),
      // Draft/Published, with an address field the collection declares, as
      // the page builder's pages do.
      defineCollection({
        slug: "guides",
        status: true,
        fields: [
          text({ name: "slug", required: true, unique: true }),
          text({ name: "body" }),
        ],
      }),
      // Drafts, with a title the collection declares unique: an untitled
      // draft is titled by its generated address, so it keeps one.
      defineCollection({
        slug: "codes",
        status: true,
        fields: [text({ name: "title", unique: true })],
      }),
      // Drafts, with a hook that titles an untitled entry as it goes live.
      defineCollection({
        slug: "bulletins",
        status: true,
        fields: [text({ name: "body" })],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.status === "published" && !data.title
                ? { ...data, title: "Named on publish" }
                : data,
          ],
        },
      }),
      // Drafts, with a hook that stands in for another save: as this save
      // runs, it gives the entry an address of its own.
      defineCollection({
        slug: "races",
        status: true,
        fields: [text({ name: "body" })],
        hooks: {
          beforeChange: [
            async ({ data }: { data?: Record<string, unknown> }) => {
              if (data?.body === "meanwhile" && current !== undefined) {
                await current.adapter.executeQuery(
                  `UPDATE dc_races SET slug = 'typed-meanwhile' WHERE slug IS NULL`
                );
              }
              return data;
            },
          ],
        },
      }),
      // Drafts, with a hook that titles an untitled entry on a draft save.
      defineCollection({
        slug: "memos",
        status: true,
        fields: [text({ name: "body" })],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.body === "name me" && !data.title
                ? { ...data, title: "Named by hook" }
                : data,
          ],
        },
      }),
      // Drafts, with an address no one may change by a save.
      defineCollection({
        slug: "guarded",
        status: true,
        fields: [
          text({
            name: "slug",
            required: true,
            unique: true,
            access: { update: () => false },
          }),
          text({ name: "body" }),
        ],
      }),
      // Drafts, with an address field that holds addresses to a pattern, and
      // a hook that titles an untitled entry.
      defineCollection({
        slug: "patterned",
        status: true,
        fields: [
          text({
            name: "slug",
            required: true,
            unique: true,
            validation: { pattern: "^post-" },
          }),
          text({ name: "body" }),
        ],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.body === "name me" && !data.title
                ? { ...data, title: "Spring launch" }
                : data,
          ],
        },
      }),
      // Drafts, with an address field whose own rule reads the title beside
      // it, and a hook that titles an untitled entry.
      defineCollection({
        slug: "checked",
        status: true,
        fields: [
          text({
            name: "slug",
            required: true,
            unique: true,
            validate: (value, { data }) =>
              value === null ||
              value === undefined ||
              (typeof data.title === "string" && data.title !== "")
                ? true
                : "An address needs a title beside it.",
          }),
          text({ name: "body" }),
        ],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.body === "name me" && !data.title
                ? { ...data, title: "Spring launch" }
                : data,
          ],
        },
      }),
      // Drafts, with an address field whose rule reads a sibling, and a hook
      // that titles an untitled entry.
      defineCollection({
        slug: "lockable",
        status: true,
        fields: [
          text({
            name: "slug",
            required: true,
            unique: true,
            access: {
              update: ({ data }) => data?.lockAddress !== true,
            },
          }),
          checkbox({ name: "lockAddress" }),
          text({ name: "body" }),
        ],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.body === "name me" && !data.title
                ? { ...data, title: "Spring launch" }
                : data,
          ],
        },
      }),
      // Drafts, storing addresses as paths, with a hook that titles an
      // untitled entry "Admin", an address reserved for the site.
      defineCollection({
        slug: "nested",
        status: true,
        db: { slugPaths: true },
        fields: [text({ name: "body" })],
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data?.body === "name me" && !data.title
                ? { ...data, title: "Admin" }
                : data,
          ],
        },
      }),
      // Drafts, with an address field whose rule admits every writer.
      defineCollection({
        slug: "admitted",
        status: true,
        fields: [
          text({
            name: "slug",
            required: true,
            unique: true,
            access: { update: () => true },
          }),
          text({ name: "body" }),
        ],
      }),
      // Drafts, with a title the collection makes optional.
      defineCollection({
        slug: "optionals",
        status: true,
        fields: [text({ name: "title", required: false })],
      }),
      // No drafts: every entry is live, so every entry has an address.
      defineCollection({
        slug: "notes",
        fields: [text({ name: "body" })],
      }),
    ],
  });
  return current;
}

/** The generated address of an entry whose title said nothing. */
const GENERATED_SLUG = /^entry-\d+-[a-z0-9]+$/;

/** The stored row's title and slug, read from the table itself. */
async function storedRow(
  t: TestNextly,
  table: string,
  id: string
): Promise<{ title: unknown; slug: unknown }> {
  const rows = (await t.adapter.executeQuery(
    `SELECT title, slug FROM ${table} WHERE id = '${id}'`
  )) as Array<{ title: unknown; slug: unknown }>;
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function createdId(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const { item } = await t.nextly.create({
    collection,
    data,
    overrideAccess: true,
  });
  return String((item as { id: unknown }).id);
}

/**
 * An untitled draft given a title where no address was made (as a write a
 * field rule kept from the address leaves it), read back as stored.
 */
async function titledWithoutAddress(
  t: TestNextly,
  collection: string
): Promise<string> {
  const id = await createdId(t, collection, { title: "" });
  await t.adapter.executeQuery(
    `UPDATE dc_${collection} SET title = 'Spring launch' WHERE id = '${id}'`
  );
  expect(await storedRow(t, `dc_${collection}`, id)).toEqual({
    title: "Spring launch",
    slug: null,
  });
  return id;
}

async function save(
  t: TestNextly,
  collection: string,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  await t.nextly.update({
    collection,
    id,
    data: { ...data, _overwrite: true },
    overrideAccess: true,
  });
}

async function read(
  t: TestNextly,
  collection: string,
  id: string
): Promise<Record<string, unknown>> {
  return (await t.nextly.findByID({
    collection,
    id,
    overrideAccess: true,
  })) as Record<string, unknown>;
}

describe.each(getConfiguredTestDialects())(
  "an untitled draft's address (%s)",
  dialect => {
    it("has none until its first title, then takes one made from it", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "articles", { title: "", body: "Notes" });
      expect((await read(t, "articles", id)).slug ?? null).toBeNull();
      expect(await storedRow(t, "dc_articles", id)).toEqual({
        title: "",
        slug: null,
      });

      // A save with no title yet leaves it without one.
      await save(t, "articles", id, { body: "More notes" });
      expect((await storedRow(t, "dc_articles", id)).slug).toBeNull();

      // The first title makes the address.
      await save(t, "articles", id, { title: "Spring launch" });
      expect((await read(t, "articles", id)).slug).toBe("spring-launch");
      expect((await storedRow(t, "dc_articles", id)).slug).toBe(
        "spring-launch"
      );

      // Made once: a later title leaves it where it is.
      await save(t, "articles", id, { title: "Autumn launch" });
      expect((await read(t, "articles", id)).slug).toBe("spring-launch");
    });

    it("makes it unique, and holds any number of untitled drafts", async () => {
      const t = await boot(dialect);
      await createdId(t, "articles", { title: "Spring launch" });
      // Two untitled drafts at once: neither has an address.
      const first = await createdId(t, "articles", { title: "" });
      const second = await createdId(t, "articles", {});
      expect((await storedRow(t, "dc_articles", first)).slug).toBeNull();
      expect((await storedRow(t, "dc_articles", second)).slug).toBeNull();

      // Titled as an existing entry is, it is numbered like any made address.
      // The admin's form sends the empty address back with the title.
      await save(t, "articles", first, { title: "Spring launch", slug: null });
      expect((await read(t, "articles", first)).slug).toBe("spring-launch-2");
      await save(t, "articles", second, { title: "Spring launch", slug: "" });
      expect((await read(t, "articles", second)).slug).toBe("spring-launch-3");
    });

    it("takes one from the title of the save that publishes it", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "articles", { title: "" });
      await save(t, "articles", id, {
        title: "Launch day",
        status: "published",
      });
      expect(await read(t, "articles", id)).toMatchObject({
        status: "published",
        slug: "launch-day",
      });
    });

    it("takes one from a title a hook gives it as it is published", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "bulletins", { title: "" });
      expect((await storedRow(t, "dc_bulletins", id)).slug).toBeNull();
      await save(t, "bulletins", id, { status: "published" });
      expect(await read(t, "bulletins", id)).toMatchObject({
        status: "published",
        title: "Named on publish",
        slug: "named-on-publish",
      });
    });

    it("refuses, rather than moves, an address another save gave the entry meanwhile", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "races", { title: "" });
      await expect(
        save(t, "races", id, { title: "Spring launch", body: "meanwhile" })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect((await storedRow(t, "dc_races", id)).slug).toBe("typed-meanwhile");
    });

    it("takes one from a title a hook gives it on a draft save", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "memos", { title: "", body: "x" });
      expect((await storedRow(t, "dc_memos", id)).slug).toBeNull();
      await save(t, "memos", id, { body: "name me" });
      expect(await read(t, "memos", id)).toMatchObject({
        status: "draft",
        title: "Named by hook",
        slug: "named-by-hook",
      });
    });

    it("gives no address to a writer a field rule denies it, on a save or a publish", async () => {
      const t = await boot(dialect);
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      const editor = {
        id: await superAdminUser(t, "editor"),
        roles: ["super-admin"],
      };
      const id = await createdId(t, "guarded", { title: "" });
      expect((await storedRow(t, "dc_guarded", id)).slug).toBeNull();

      const saved = await handler.updateEntry(
        {
          collectionName: "guarded",
          entryId: id,
          overrideAccess: false,
          user: editor,
        },
        { title: "Spring launch", _overwrite: true }
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      expect((await storedRow(t, "dc_guarded", id)).slug).toBeNull();

      const published = await handler.updateEntry(
        {
          collectionName: "guarded",
          entryId: id,
          overrideAccess: false,
          user: editor,
        },
        { status: "published", _overwrite: true }
      );
      expect(published.success).toBe(false);
      expect(await storedRow(t, "dc_guarded", id)).toEqual({
        title: "Spring launch",
        slug: null,
      });
    });

    it("gives an address at once where the title is optional", async () => {
      const t = await boot(dialect);
      const live = (
        await t.nextly.create({
          collection: "optionals",
          data: { status: "published" },
          overrideAccess: true,
        })
      ).item as { slug?: unknown; status?: unknown };
      expect(live.status).toBe("published");
      expect(live.slug).toMatch(GENERATED_SLUG);

      // Publishing needs no title here, so a draft is not left waiting for
      // one to make its address.
      const id = await createdId(t, "optionals", {});
      expect((await storedRow(t, "dc_optionals", id)).slug).toMatch(
        GENERATED_SLUG
      );
    });

    it("keeps a publish a publish, in a caller's transaction, when it gives the address", async () => {
      // A caller who may publish and not update publishes an entry with a
      // title and no address yet (titled where no address was made): the
      // address the server makes is not an edit.
      const t = await boot(dialect);
      await userWhoMay(t, "publisher", "read", ["articles"]);
      await grantTo(t, "publisher", "publish", ["articles"]);
      const id = await titledWithoutAddress(t, "articles");
      const entries = (
        t.getService("collectionsHandler") as CollectionsHandler
      ).getEntryService() as CollectionEntryService;
      const published = await t.adapter.transaction(tx =>
        entries.updateEntryInTransaction(
          tx,
          {
            collectionName: "articles",
            entryId: id,
            user: { id: "publisher" },
            overrideAccess: false,
          },
          { status: "published", _overwrite: true }
        )
      );
      expect(published.success, JSON.stringify(published)).toBe(true);
      expect((await storedRow(t, "dc_articles", id)).slug).toBe(
        "spring-launch"
      );
    });

    it("gives the address on a status-only publish where a field rule admits the writer", async () => {
      const t = await boot(dialect);
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      const editor = {
        id: await superAdminUser(t, "editor"),
        roles: ["super-admin"],
      };
      const id = await titledWithoutAddress(t, "admitted");
      const published = await handler.updateEntry(
        {
          collectionName: "admitted",
          entryId: id,
          overrideAccess: false,
          user: editor,
        },
        { status: "published", _overwrite: true }
      );
      expect(published.success, JSON.stringify(published)).toBe(true);
      expect((await storedRow(t, "dc_admitted", id)).slug).toBe(
        "spring-launch"
      );
    });

    it("judges an address a create makes from a hook's title by the address field's rules", async () => {
      const t = await boot(dialect);
      await expect(
        t.nextly.create({
          collection: "patterned",
          data: { title: "", body: "name me" },
          overrideAccess: true,
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("judges an address made from a hook's title by the address field's rules", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "patterned", { title: "", body: "x" });
      expect((await storedRow(t, "dc_patterned", id)).slug).toBeNull();
      await expect(
        save(t, "patterned", id, { body: "name me" })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect((await storedRow(t, "dc_patterned", id)).slug).toBeNull();
    });

    it("judges an address made from a hook's title with the rest of the save beside it", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "checked", { title: "", body: "x" });
      await save(t, "checked", id, { body: "name me" });
      expect(await read(t, "checked", id)).toMatchObject({
        title: "Spring launch",
        slug: "spring-launch",
      });
    });

    it("asks a field rule about a made address with the rest of the save beside it", async () => {
      const t = await boot(dialect);
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      const editor = {
        id: await superAdminUser(t, "editor"),
        roles: ["super-admin"],
      };
      const id = await createdId(t, "lockable", { title: "", body: "x" });
      const saved = await handler.updateEntry(
        {
          collectionName: "lockable",
          entryId: id,
          overrideAccess: false,
          user: editor,
        },
        { body: "name me", lockAddress: true, _overwrite: true }
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      expect(await storedRow(t, "dc_lockable", id)).toEqual({
        title: "Spring launch",
        slug: null,
      });
    });

    it("refuses a made address the collection cannot store, in a caller's transaction", async () => {
      const t = await boot(dialect);
      const entries = (
        t.getService("collectionsHandler") as CollectionsHandler
      ).getEntryService() as CollectionEntryService;
      const caller = {
        collectionName: "nested",
        user: { id: await superAdminUser(t, "writer") },
      };
      const id = await createdId(t, "nested", { title: "", body: "x" });
      const updated = await t.adapter.transaction(tx =>
        entries.updateEntryInTransaction(
          tx,
          { ...caller, entryId: id },
          { body: "name me", _overwrite: true }
        )
      );
      expect(updated.success).toBe(false);
      expect((await storedRow(t, "dc_nested", id)).slug).toBeNull();
    });

    it("refuses an address a create makes from a hook's title that the collection cannot store", async () => {
      const t = await boot(dialect);
      await expect(
        t.nextly.create({
          collection: "nested",
          data: { title: "", body: "name me" },
          overrideAccess: true,
        })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("keeps an address a person typed, even one shaped like a generated one", async () => {
      const t = await boot(dialect);
      const typed = "entry-1797311722158-4hehf5";
      const id = await createdId(t, "articles", { title: "", slug: typed });
      expect((await storedRow(t, "dc_articles", id)).slug).toBe(typed);

      await save(t, "articles", id, { title: "Spring launch", slug: typed });
      expect((await read(t, "articles", id)).slug).toBe(typed);
      // Left out of the save, it is kept too.
      await save(t, "articles", id, { title: "Autumn launch" });
      expect((await read(t, "articles", id)).slug).toBe(typed);
    });

    it("keeps the address of an entry that was published, after it is unpublished", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "articles", { title: "" });
      await save(t, "articles", id, {
        title: "First name",
        status: "published",
      });
      expect((await read(t, "articles", id)).slug).toBe("first-name");

      await save(t, "articles", id, { title: "Second name" });
      await save(t, "articles", id, { status: "draft" });
      await save(t, "articles", id, { title: "Third name" });
      expect(await read(t, "articles", id)).toMatchObject({
        status: "draft",
        slug: "first-name",
      });
    });

    it("follows the first title where the collection declares its own address field", async () => {
      const t = await boot(dialect);
      const id = await createdId(t, "guides", { title: "" });
      expect((await storedRow(t, "dc_guides", id)).slug).toBeNull();
      await save(t, "guides", id, { title: "Getting started" });
      expect((await read(t, "guides", id)).slug).toBe("getting-started");
    });

    it("follows the first title on an update in a caller's transaction", async () => {
      const t = await boot(dialect);
      const entries = (
        t.getService("collectionsHandler") as CollectionsHandler
      ).getEntryService() as CollectionEntryService;
      const caller = {
        collectionName: "articles",
        user: { id: await superAdminUser(t, "writer") },
      };
      const created = await t.adapter.transaction(tx =>
        entries.createEntriesInTransaction(tx, caller, [{ body: "Notes" }])
      );
      expect(created, JSON.stringify(created.errors)).toMatchObject({
        successful: 1,
      });
      const id = created.ids[0];
      expect((await storedRow(t, "dc_articles", id)).slug).toBeNull();

      const updated = await t.adapter.transaction(tx =>
        entries.updateEntryInTransaction(
          tx,
          { ...caller, entryId: id },
          { title: "Spring launch", _overwrite: true }
        )
      );
      expect(updated.success, JSON.stringify(updated)).toBe(true);
      expect((await storedRow(t, "dc_articles", id)).slug).toBe(
        "spring-launch"
      );
    });

    it("still gives an address at once in a collection built in the Schema Builder", async () => {
      // Its table has the system address column, NOT NULL with or without
      // drafts, so an untitled draft there keeps a generated address.
      const t = await boot(dialect);
      // The Builder applies what it saves only in development.
      vi.stubEnv("NODE_ENV", "development");
      const handler = t.getService("collectionsHandler") as CollectionsHandler;
      await handler.createCollection({
        name: "built_notes",
        label: "Built notes",
        status: true,
        fields: [{ name: "body", type: "text" }],
      } as never);
      const draft = (
        await t.nextly.create({
          collection: "built_notes",
          data: { title: "" },
          overrideAccess: true,
        })
      ).item as { slug?: unknown; title?: unknown };
      expect(draft.slug).toMatch(GENERATED_SLUG);
    });

    it("still gives an address at once where an untitled entry is titled by it, or has no drafts", async () => {
      const t = await boot(dialect);
      const code = (
        await t.nextly.create({
          collection: "codes",
          data: { title: "" },
          overrideAccess: true,
        })
      ).item as { slug?: unknown; title?: unknown };
      expect(code.slug).toMatch(GENERATED_SLUG);
      expect(code.title).toBe(code.slug);

      const note = (
        await t.nextly.create({
          collection: "notes",
          data: { body: "Notes" },
          overrideAccess: true,
        })
      ).item as { slug?: unknown; title?: unknown };
      expect(note.slug).toMatch(GENERATED_SLUG);
    });
  }
);
