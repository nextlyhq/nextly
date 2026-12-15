/**
 * A draft saved with no title keeps its title empty, and has no address
 * (slug) until a title gives it one. Publishing such an entry is refused,
 * naming the title. Where the title is unique, or the collection has no
 * drafts, an untitled entry still gets a generated address.
 *
 * The title is the one `defineCollection` adds (required, NOT NULL), not a
 * field the collection declares, so the test reads the stored row as well as
 * the API's answer: an empty string is what reaches the NOT NULL column.
 *
 * Against a real database on every configured dialect.
 */
import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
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
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      // Draft/Published, with the system title and slug, and a name an
      // entry may carry beside its title.
      defineCollection({
        slug: "articles",
        status: true,
        fields: [text({ name: "body" }), text({ name: "name" })],
      }),
      // Drafts, with a title the collection declares unique: every untitled
      // draft would hold the same empty title.
      defineCollection({
        slug: "codes",
        status: true,
        fields: [text({ name: "title", unique: true })],
      }),
      // Drafts, with the system title in a unique index the collection
      // declares beside its fields.
      defineCollection({
        slug: "editions",
        status: true,
        fields: [text({ name: "category" })],
        indexes: [{ fields: ["category", "title"], unique: true }],
      }),
      // No drafts: every save is held to `required`, as before.
      defineCollection({
        slug: "notes",
        fields: [text({ name: "body" })],
      }),
    ],
  });
  return current;
}

/** What a refused write names, path and code; none when it was accepted. */
async function refused(
  write: () => Promise<unknown>
): Promise<Array<{ path: string; code: string }>> {
  try {
    await write();
    return [];
  } catch (error) {
    if (!(error instanceof NextlyError)) throw error;
    const data = error.publicData as
      | { errors?: { path: string; code: string }[] }
      | undefined;
    // A refusal for another reason (a conflict, a missing version) is not
    // the answer asked about: it surfaces rather than reading as "none".
    if (data?.errors === undefined) throw error;
    return data.errors.map(({ path, code }) => ({ path, code }));
  }
}

/** The generated address of an entry whose title said nothing. */
const GENERATED_SLUG = /^entry-\d+-[a-z0-9]+$/;

/**
 * What a publish of an untitled entry with drafts is refused for: its title
 * alone. Its address waits for the title, so it is not named as well.
 */
const UNTITLED_REFUSAL = [{ path: "title", code: "REQUIRED" }];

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

describe.each(getConfiguredTestDialects())(
  "a draft saved with an empty title (%s)",
  dialect => {
    it("stores the title empty with no address, and its publish is refused naming the title", async () => {
      const t = await boot(dialect);

      // Omitted, as a REST or Direct API create may, and sent empty, as the
      // admin's form does.
      const sends = [{ body: "Notes" }, { title: "", body: "Notes" }];
      for (const [index, data] of sends.entries()) {
        const draft = (
          await t.nextly.create({
            collection: "articles",
            data,
            overrideAccess: true,
          })
        ).item as { id: string; title?: unknown; slug?: unknown };
        expect(draft.title).toBe("");
        expect(draft.slug ?? null).toBeNull();

        const read = (await t.nextly.findByID({
          collection: "articles",
          id: draft.id,
          overrideAccess: true,
        })) as Record<string, unknown>;
        expect(read.status).toBe("draft");
        expect(read.title).toBe("");
        expect(read.slug ?? null).toBeNull();

        const row = await storedRow(t, "dc_articles", draft.id);
        expect(row.title).toBe("");
        expect(row.slug).toBeNull();

        // Publishing it is refused, naming only the title: the address is
        // made from it.
        expect(
          await refused(() =>
            t.nextly.update({
              collection: "articles",
              id: draft.id,
              data: { status: "published", _overwrite: true },
              overrideAccess: true,
            })
          )
        ).toEqual(UNTITLED_REFUSAL);
        const stillDraft = (await t.nextly.findByID({
          collection: "articles",
          id: draft.id,
          overrideAccess: true,
        })) as Record<string, unknown>;
        expect(stillDraft.status).toBe("draft");
        expect(stillDraft.title).toBe("");

        // Titled, it publishes, at an address made from that title (the
        // second numbered, as the first holds it).
        await t.nextly.update({
          collection: "articles",
          id: draft.id,
          data: { title: "Now named", status: "published", _overwrite: true },
          overrideAccess: true,
        });
        const live = (await t.nextly.findByID({
          collection: "articles",
          id: draft.id,
          overrideAccess: true,
        })) as Record<string, unknown>;
        expect(live).toMatchObject({
          title: "Now named",
          status: "published",
          slug: index === 0 ? "now-named" : "now-named-2",
        });
      }
    });

    it("refuses a create that publishes with an empty title, naming only the title", async () => {
      const t = await boot(dialect);
      expect(
        await refused(() =>
          t.nextly.create({
            collection: "articles",
            data: { title: "", status: "published" },
            overrideAccess: true,
          })
        )
      ).toEqual(UNTITLED_REFUSAL);
      const { items } = (await t.nextly.find({
        collection: "articles",
        overrideAccess: true,
      })) as { items: unknown[] };
      expect(items).toHaveLength(0);
    });

    it("stores the title empty on a create in a caller's transaction too", async () => {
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
        failed: 0,
      });
      const row = await storedRow(t, "dc_articles", created.ids[0]);
      expect(row.title).toBe("");
      expect(row.slug).toBeNull();
    });

    it("titles untitled drafts by their addresses where the title is unique, so two can be saved", async () => {
      const t = await boot(dialect);
      for (let made = 0; made < 2; made += 1) {
        const draft = (
          await t.nextly.create({
            collection: "codes",
            data: { title: "" },
            overrideAccess: true,
          })
        ).item as { title?: unknown; slug?: unknown };
        expect(draft.slug).toMatch(GENERATED_SLUG);
        expect(draft.title).toBe(draft.slug);
      }
    });

    it("titles untitled drafts by their addresses where a declared unique index holds the title", async () => {
      const t = await boot(dialect);
      for (let made = 0; made < 2; made += 1) {
        const draft = (
          await t.nextly.create({
            collection: "editions",
            data: { title: "", category: "news" },
            overrideAccess: true,
          })
        ).item as { title?: unknown; slug?: unknown };
        expect(draft.slug).toMatch(GENERATED_SLUG);
        expect(draft.title).toBe(draft.slug);
      }
    });

    it("titles an entry of a collection without drafts by its address, as before", async () => {
      const t = await boot(dialect);
      const note = (
        await t.nextly.create({
          collection: "notes",
          data: { body: "Notes" },
          overrideAccess: true,
        })
      ).item as { title?: unknown; slug?: unknown };
      expect(note.slug).toMatch(GENERATED_SLUG);
      expect(note.title).toBe(note.slug);
    });

    it("derives the address from the entry's name when its title is empty", async () => {
      const t = await boot(dialect);
      const draft = (
        await t.nextly.create({
          collection: "articles",
          data: { title: "", name: "Spring launch" },
          overrideAccess: true,
        })
      ).item as { slug?: unknown; title?: unknown };
      expect(draft.slug).toBe("spring-launch");
      // The name is a real name, so it still titles the entry.
      expect(draft.title).toBe("Spring launch");
    });
  }
);
