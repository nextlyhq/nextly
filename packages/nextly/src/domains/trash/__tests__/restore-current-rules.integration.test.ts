/**
 * A restore puts a kept value back as it was, even where the field's rules
 * have changed since so that a write would not take it now, as a select whose
 * option was removed: a schema change does not ask the rows about such a
 * rule, so a live entry can hold the same value. The entry comes back as a
 * draft, and publishing it judges the whole document against the rules as
 * they are now, so the value is named there and never goes live, as it is
 * for a live entry that holds it.
 *
 * @module domains/trash/__tests__/restore-current-rules.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, select, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { TRASH_TABLE, type TrashedEntry } from "../../../schemas/trash";
import { registerFieldFunctions } from "../../../shared/lib/field-level-registry";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its
// own slug.
const POSTS = "trashrules_posts";
/** A value the field's options do not hold, as one removed since would. */
const RETIRED = "retired";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        fields: [
          text({ name: "title" }),
          select({
            name: "tone",
            options: [
              { label: "Calm", value: "calm" },
              { label: "Loud", value: "loud" },
            ],
          }),
        ],
      }),
    ],
  });
  return current;
}

/**
 * The entry's own row as the trash kept it, with `tone` set to `value`;
 * answers the entry's own table, as the trash kept its name.
 */
async function keepToneAs(
  t: TestNextly,
  id: string,
  value: string
): Promise<string> {
  const [row] = await t.adapter.select<{ id: string; stored: unknown }>(
    TRASH_TABLE,
    { where: { and: [{ column: "itemId", op: "=", value: id }] } }
  );
  const stored = (
    typeof row.stored === "string" ? JSON.parse(row.stored) : row.stored
  ) as TrashedEntry;
  const [own, ...rest] = stored.tables;
  const next: TrashedEntry = {
    ...stored,
    tables: [
      // Kept as the trash keeps every value: tagged with how to give it back.
      {
        ...own,
        rows: own.rows.map(kept => ({
          ...kept,
          tone: { t: "value", v: value },
        })),
      },
      ...rest,
    ],
    document: { ...stored.document, tone: value },
  };
  await t.adapter.update(
    TRASH_TABLE,
    { stored: next },
    { and: [{ column: "id", op: "=", value: row.id }] }
  );
  return own.table;
}

/** How a publish of `id` ended: published, or the fields it was refused for. */
async function publishOf(t: TestNextly, id: string): Promise<unknown> {
  // The whole entry, over whatever is stored: the test asks about the rules
  // the document is judged by, not about its version.
  return t.nextly
    .publish({
      collection: POSTS,
      id,
      locales: "all",
      data: { _overwrite: true },
    })
    .then(
      () => "published",
      (error: unknown) =>
        NextlyError.is(error)
          ? {
              status: error.statusCode,
              fields: (
                (
                  error.publicData as
                    | { errors?: { path?: string }[] }
                    | undefined
                )?.errors ?? []
              ).map(issue => issue.path),
            }
          : error
    );
}

describe.each(getConfiguredTestDialects())(
  "a kept value the field's rules no longer take, on %s",
  dialect => {
    it("is restored as a draft, and its publish is refused naming the field, as a live entry's is", async () => {
      const t = await boot(dialect);
      const made = await t.nextly.create({
        collection: POSTS,
        data: { title: "Kept", tone: "loud", status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.delete({ collection: POSTS, id });
      const table = await keepToneAs(t, id, RETIRED);

      const restored = (await t.nextly.trash.restore({ id })).item;

      expect(restored).toMatchObject({ restored: true });
      const read = (await t.nextly.findByID({
        collection: POSTS,
        id,
        depth: 0,
        draft: true,
      } as never)) as unknown as Record<string, unknown>;
      expect(read).toMatchObject({ status: "draft", tone: RETIRED });
      expect(await publishOf(t, id)).toEqual({
        status: 400,
        fields: ["tone"],
      });

      // A live entry holding the same value is judged the same way.
      const live = String(
        (
          await t.nextly.create({
            collection: POSTS,
            data: { title: "Live", tone: "calm" },
          })
        ).item.id
      );
      // Written straight to its row, as a removed option leaves a live
      // entry's value: a schema change does not ask the rows.
      await t.adapter.update(
        table,
        { tone: RETIRED },
        { and: [{ column: "id", op: "=", value: live }] }
      );
      expect(await publishOf(t, live)).toEqual({
        status: 400,
        fields: ["tone"],
      });
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a trashed entry's label, under the field rules as they are now, on %s",
  dialect => {
    /** The labels the trash list answers `caller` with, by entry id. */
    async function labelsFor(
      t: TestNextly,
      caller: { user?: { id: string }; overrideAccess?: boolean }
    ): Promise<Record<string, string | null>> {
      const { items } = await t.nextly.trash.list({
        collection: POSTS,
        ...caller,
      });
      return Object.fromEntries(items.map(item => [item.itemId, item.label]));
    }

    async function trashedPost(t: TestNextly): Promise<string> {
      const made = await t.nextly.create({
        collection: POSTS,
        data: { title: "Kept title", tone: "calm" },
      });
      const id = String(made.item.id);
      await t.nextly.delete({ collection: POSTS, id });
      return id;
    }

    it("is left out once its field has a read rule of its own, which no row is there to judge", async () => {
      const t = await boot(dialect);
      const admin = await superAdminUser(t, "trashrules-admin");
      const asAdmin = { user: { id: admin }, overrideAccess: false };
      const id = await trashedPost(t);
      expect(await labelsFor(t, asAdmin)).toEqual({ [id]: "Kept title" });

      // `title` gains a read rule while the entry is in the trash.
      registerFieldFunctions("collection", POSTS, [
        { name: "title", type: "text", access: { read: () => false } },
      ]);
      try {
        expect(await labelsFor(t, asAdmin)).toEqual({ [id]: null });
        // Trusted server code, which no rule limits, still reads it.
        expect(await labelsFor(t, { overrideAccess: true })).toEqual({
          [id]: "Kept title",
        });
      } finally {
        registerFieldFunctions("collection", POSTS, []);
      }
    });

    it("never fails an emptying that removed entries: the labels it cannot judge are left out", async () => {
      const t = await boot(dialect);
      const admin = await superAdminUser(t, "trashrules-admin");
      const id = await trashedPost(t);
      // Judging labels reads the field groups; that read fails once the
      // records are removed.
      const groups = t.getService(
        "fieldGroupRegistryService" as never
      ) as unknown as { getAllComponents(): Promise<unknown[]> };
      const spy = vi
        .spyOn(groups, "getAllComponents")
        .mockRejectedValue(new Error("the registry is unavailable"));
      try {
        const { item } = await t.nextly.trash.empty({
          collection: POSTS,
          user: { id: admin },
          overrideAccess: false,
        });
        // What was removed is answered, with no label it could not judge.
        expect(
          item.removed.map(record => [record.itemId, record.label])
        ).toEqual([[id, null]]);
      } finally {
        spy.mockRestore();
      }
      expect(await labelsFor(t, { overrideAccess: true })).toEqual({});
    });

    it("is left out once its field is hidden", async () => {
      const t = await boot(dialect);
      const admin = await superAdminUser(t, "trashrules-admin");
      const asAdmin = { user: { id: admin }, overrideAccess: false };
      const id = await trashedPost(t);

      // `title` is made hidden while the entry is in the trash: the registry
      // answers with its definition as it is now.
      const registry = t.getService(
        "collectionRegistryService" as never
      ) as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ fields?: unknown[] } | null>;
      };
      const read = registry.getCollectionBySlug.bind(registry);
      const spy = vi
        .spyOn(registry, "getCollectionBySlug")
        .mockImplementation(async slug => {
          const record = await read(slug);
          if (slug !== POSTS || record === null) return record;
          return {
            ...record,
            fields: (record.fields ?? []).map(field =>
              (field as { name?: unknown }).name === "title"
                ? { ...(field as object), hidden: true }
                : field
            ),
          };
        });
      try {
        expect(await labelsFor(t, asAdmin)).toEqual({ [id]: null });
        expect(await labelsFor(t, { overrideAccess: true })).toEqual({
          [id]: "Kept title",
        });
      } finally {
        spy.mockRestore();
      }
    });
  }
);
