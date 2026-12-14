/**
 * A draft of a collection with Draft/Published is saved with its required
 * fields still empty, and only publishing refuses it, naming each field.
 *
 * Against a real database on every configured dialect, because the draft has
 * to reach the table: a required field's column is NOT NULL in a collection
 * without drafts, and a validator that let the draft through would only move
 * the refusal to the database. So the table the start creates is read too:
 * the required columns of the collection with drafts accept NULL, and those
 * of the collection without drafts do not.
 *
 * Every other rule still judges what a draft holds: its type, its pattern and
 * its uniqueness. A collection without drafts refuses an empty required field
 * on every save, as before.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  date,
  defineCollection,
  group,
  number,
  relationship,
  select,
  text,
} from "../../../config";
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

/** The required fields of both collections below, each a different kind. */
const requiredFields = () => [
  text({ name: "title" }),
  text({ name: "summary", required: true }),
  number({ name: "rating", required: true }),
  select({
    name: "tier",
    required: true,
    options: [
      { label: "Free", value: "free" },
      { label: "Pro", value: "pro" },
    ],
  }),
  date({ name: "launch", required: true }),
  relationship({ name: "author", relationTo: "people", required: true }),
  group({
    name: "seo",
    fields: [text({ name: "metaTitle", required: true })],
  }),
  text({
    name: "code",
    unique: true,
    validation: { pattern: "^[A-Z]+$" },
  }),
];

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "people",
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: "guides",
        status: true,
        fields: requiredFields(),
      }),
      // A hook that publishes every create: the draft the gate judged goes
      // live in the same write.
      defineCollection({
        slug: "notices",
        status: true,
        hooks: {
          beforeChange: [
            ({ data }: { data?: Record<string, unknown> }) =>
              data && { ...data, status: "published" },
          ],
        },
        fields: [
          text({ name: "title" }),
          text({ name: "summary", required: true }),
        ],
      }),
      defineCollection({
        slug: "handbooks",
        fields: requiredFields(),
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
    const data = error.publicData as {
      errors?: { path: string; code: string }[];
    };
    return (data.errors ?? []).map(({ path, code }) => ({ path, code }));
  }
}

const byPath = (issues: Array<{ path: string }>) =>
  issues.map(issue => issue.path).sort();

/** Values that fill every required field. */
async function complete(t: TestNextly): Promise<Record<string, unknown>> {
  const person = (
    await t.nextly.create({
      collection: "people",
      data: { title: "Ada" },
      overrideAccess: true,
    })
  ).item as { id: string };
  return {
    summary: "What it is",
    rating: 4,
    tier: "pro",
    launch: "2026-12-01",
    author: person.id,
    seo: { metaTitle: "Guide" },
  };
}

/** Whether `column` of `table` accepts NULL, as the database reports it. */
async function acceptsNull(
  t: TestNextly,
  dialect: TestDialect,
  table: string,
  column: string
): Promise<boolean> {
  if (dialect === "sqlite") {
    const rows = (await t.adapter.executeQuery(
      `PRAGMA table_info("${table}")`
    )) as Array<{ name: string; notnull: number }>;
    return rows.find(row => row.name === column)?.notnull === 0;
  }
  const rows = (await t.adapter.executeQuery(
    dialect === "mysql"
      ? `SELECT IS_NULLABLE AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = '${table}' AND column_name = '${column}'`
      : `SELECT is_nullable AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}' AND column_name = '${column}'`
  )) as Array<{ n: string }>;
  expect(rows).toHaveLength(1);
  return rows[0].n === "YES";
}

const REQUIRED = [
  "author",
  "launch",
  "rating",
  "seo.metaTitle",
  "summary",
  "tier",
];

/** A group sent with its required field empty. */
const EMPTY_GROUP = { seo: { metaTitle: "" } };

describe.each(getConfiguredTestDialects())(
  "a draft with an empty required field (%s)",
  dialect => {
    it("is saved and read back, its publish is refused naming each field, and once filled it publishes", async () => {
      const t = await boot(dialect);

      const draft = (
        await t.nextly.create({
          collection: "guides",
          data: { title: "Getting started", ...EMPTY_GROUP },
          overrideAccess: true,
        })
      ).item as { id: string; status?: string };
      expect(draft.status).toBe("draft");
      const read = (await t.nextly.findByID({
        collection: "guides",
        id: draft.id,
        overrideAccess: true,
      })) as Record<string, unknown>;
      expect(read).toMatchObject({ title: "Getting started", status: "draft" });
      expect(read.summary ?? null).toBeNull();
      expect(read.rating ?? null).toBeNull();

      // A save of the draft may empty a required field it held.
      await t.nextly.update({
        collection: "guides",
        id: draft.id,
        data: { summary: "Half written", _overwrite: true },
        overrideAccess: true,
      });
      expect(
        await refused(() =>
          t.nextly.update({
            collection: "guides",
            id: draft.id,
            data: { summary: "", _overwrite: true },
            overrideAccess: true,
          })
        )
      ).toEqual([]);

      // Publishing judges the whole entry: every empty required field named.
      const publishRefused = await refused(() =>
        t.nextly.update({
          collection: "guides",
          id: draft.id,
          data: { status: "published", _overwrite: true },
          overrideAccess: true,
        })
      );
      expect(publishRefused.every(issue => issue.code === "REQUIRED")).toBe(
        true
      );
      expect(byPath(publishRefused)).toEqual(REQUIRED);
      const stillDraft = (await t.nextly.findByID({
        collection: "guides",
        id: draft.id,
        overrideAccess: true,
      })) as { status?: string };
      expect(stillDraft.status).toBe("draft");

      // Filled, it publishes.
      await t.nextly.update({
        collection: "guides",
        id: draft.id,
        data: { ...(await complete(t)), _overwrite: true },
        overrideAccess: true,
      });
      await t.nextly.update({
        collection: "guides",
        id: draft.id,
        data: { status: "published", _overwrite: true },
        overrideAccess: true,
      });
      const live = (await t.nextly.findByID({
        collection: "guides",
        id: draft.id,
        overrideAccess: true,
      })) as { status?: string; summary?: string };
      expect(live).toMatchObject({
        status: "published",
        summary: "What it is",
      });

      // A live entry is held to `required`: its save may not empty one.
      expect(
        await refused(() =>
          t.nextly.update({
            collection: "guides",
            id: draft.id,
            data: { summary: "", _overwrite: true },
            overrideAccess: true,
          })
        )
      ).toEqual([{ path: "summary", code: "REQUIRED" }]);
    });

    it("keeps the required columns of a collection with drafts nullable, and those of one without NOT NULL", async () => {
      const t = await boot(dialect);
      for (const column of ["summary", "rating", "tier", "launch", "author"]) {
        expect(await acceptsNull(t, dialect, "dc_guides", column)).toBe(true);
        expect(await acceptsNull(t, dialect, "dc_handbooks", column)).toBe(
          false
        );
      }
    });

    it("refuses a create that names published, and one a hook publishes, while a required field is empty", async () => {
      const t = await boot(dialect);
      expect(
        byPath(
          await refused(() =>
            t.nextly.create({
              collection: "guides",
              data: {
                title: "Straight live",
                status: "published",
                ...EMPTY_GROUP,
              },
              overrideAccess: true,
            })
          )
        )
      ).toEqual(REQUIRED);
      expect(
        await refused(() =>
          t.nextly.create({
            collection: "notices",
            data: { title: "Published by its hook" },
            overrideAccess: true,
          })
        )
      ).toEqual([{ path: "summary", code: "REQUIRED" }]);
      // Complete, the hook's publish goes through.
      const notice = (
        await t.nextly.create({
          collection: "notices",
          data: { title: "Complete", summary: "Here" },
          overrideAccess: true,
        })
      ).item as { status?: string };
      expect(notice.status).toBe("published");
    });

    it("still refuses a draft's wrong type, failed pattern and duplicate unique value", async () => {
      const t = await boot(dialect);
      expect(
        await refused(() =>
          t.nextly.create({
            collection: "guides",
            data: { title: "Typed", rating: "five", code: "lower" },
            overrideAccess: true,
          })
        )
      ).toEqual(
        expect.arrayContaining([
          { path: "rating", code: "INVALID_TYPE" },
          { path: "code", code: "INVALID_FORMAT" },
        ])
      );

      await t.nextly.create({
        collection: "guides",
        data: { title: "First", code: "ONE" },
        overrideAccess: true,
      });
      await expect(
        t.nextly.create({
          collection: "guides",
          data: { title: "Second", code: "ONE" },
          overrideAccess: true,
        })
      ).rejects.toBeInstanceOf(NextlyError);
    });

    it("refuses an empty required field on every save of a collection without drafts", async () => {
      const t = await boot(dialect);
      expect(
        byPath(
          await refused(() =>
            t.nextly.create({
              collection: "handbooks",
              data: { title: "No drafts here", ...EMPTY_GROUP },
              overrideAccess: true,
            })
          )
        )
      ).toEqual(REQUIRED);

      const handbook = (
        await t.nextly.create({
          collection: "handbooks",
          data: { title: "Complete", ...(await complete(t)) },
          overrideAccess: true,
        })
      ).item as { id: string };
      expect(
        await refused(() =>
          t.nextly.update({
            collection: "handbooks",
            id: handbook.id,
            data: { summary: "", _overwrite: true },
            overrideAccess: true,
          })
        )
      ).toEqual([{ path: "summary", code: "REQUIRED" }]);
    });
  }
);
