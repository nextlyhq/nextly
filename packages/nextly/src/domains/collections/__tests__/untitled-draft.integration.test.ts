/**
 * A draft saved with no title keeps its title empty, and only its address
 * (slug) gets the generated fallback it needs to be unique. Publishing such an
 * entry is refused, naming the title.
 *
 * The title is the one `defineCollection` adds (required, NOT NULL), not a
 * field the collection declares, so the test reads the stored row as well as
 * the API's answer: an empty string is what reaches the NOT NULL column.
 *
 * Against a real database on every configured dialect.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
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
    it("stores the title empty, generates only the address, and its publish is refused naming the title", async () => {
      const t = await boot(dialect);

      // Omitted, as a REST or Direct API create may, and sent empty, as the
      // admin's form does.
      for (const data of [{ body: "Notes" }, { title: "", body: "Notes" }]) {
        const draft = (
          await t.nextly.create({
            collection: "articles",
            data,
            overrideAccess: true,
          })
        ).item as { id: string; title?: unknown; slug?: unknown };
        expect(draft.title ?? "").toBe("");
        expect(draft.slug).toMatch(GENERATED_SLUG);

        const read = (await t.nextly.findByID({
          collection: "articles",
          id: draft.id,
          overrideAccess: true,
        })) as Record<string, unknown>;
        expect(read.status).toBe("draft");
        expect(read.title ?? "").toBe("");
        expect(read.slug).toBe(draft.slug);

        const row = await storedRow(t, "dc_articles", draft.id);
        expect(row.title ?? "").toBe("");
        expect(row.slug).toBe(draft.slug);

        // Publishing it is refused, naming the title.
        expect(
          await refused(() =>
            t.nextly.update({
              collection: "articles",
              id: draft.id,
              data: { status: "published", _overwrite: true },
              overrideAccess: true,
            })
          )
        ).toEqual([{ path: "title", code: "REQUIRED" }]);
        const stillDraft = (await t.nextly.findByID({
          collection: "articles",
          id: draft.id,
          overrideAccess: true,
        })) as Record<string, unknown>;
        expect(stillDraft.status).toBe("draft");
        expect(stillDraft.title ?? "").toBe("");

        // Titled, it publishes, and keeps the address it was given.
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
          slug: draft.slug,
        });
      }
    });

    it("refuses a create that publishes with an empty title, naming the title", async () => {
      const t = await boot(dialect);
      expect(
        await refused(() =>
          t.nextly.create({
            collection: "articles",
            data: { title: "", status: "published" },
            overrideAccess: true,
          })
        )
      ).toEqual([{ path: "title", code: "REQUIRED" }]);
      const { items } = (await t.nextly.find({
        collection: "articles",
        overrideAccess: true,
      })) as { items: unknown[] };
      expect(items).toHaveLength(0);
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
