/**
 * The fields an activity row names as changed are the ones a person changed.
 *
 * Every save stamps `updatedAt`, and a first publish stamps `firstPublishedAt`:
 * the write sets them, never a request, so a row naming them says a person
 * edited something nobody can edit. A plain title save names `title` alone,
 * for an entry and for a Single alike.
 *
 * That a Single's own field sharing a collection-only column's name is still
 * named is held by the unit suite beside this one (`activity-changed-fields`).
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { forgetRecordedSystemWrites } from "../system-run";

let current: TestNextly | undefined;

afterEach(async () => {
  forgetRecordedSystemWrites();
  await current?.destroy();
  current = undefined;
});

/** An `activity_log` row as read back (Drizzle camelCases the columns). */
interface ActivityRow {
  action: string;
  collection: string;
  entryId: string | null;
  subjectKind: string | null;
  metadata: string | null;
}

const ACTOR = {
  id: "changed-fields-actor",
  name: "Ada Lovelace",
  email: "ada@example.test",
};

/** The fields a row names as changed, read from its stored metadata. */
function changedFieldsOf(row: ActivityRow): unknown {
  if (row.metadata === null) return undefined;
  return (JSON.parse(row.metadata) as Record<string, unknown>).changedFields;
}

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const handle = await createTestNextly({
    dialect,
    collections: [
      defineCollection({ slug: "posts", fields: [text({ name: "title" })] }),
      defineCollection({
        slug: "articles",
        status: true,
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "site-settings",
        label: { singular: "Site Settings" },
        fields: [text({ name: "siteName" })],
      }),
      defineSingle({
        slug: "masthead",
        label: { singular: "Masthead" },
        status: true,
        fields: [text({ name: "heading" })],
      }),
    ],
  });
  await handle.adapter.insert("users", {
    id: ACTOR.id,
    name: ACTOR.name,
    email: ACTOR.email,
    is_active: true,
  });
  return handle;
}

const AS_ACTOR = {
  overrideAccess: true as const,
  user: { id: ACTOR.id, email: ACTOR.email },
  actor: { type: "user" as const, id: ACTOR.id },
};

/** The update rows of one entry or Single, in no particular order. */
async function updatesOf(
  handle: TestNextly,
  collection: string
): Promise<ActivityRow[]> {
  return (await handle.adapter.select<ActivityRow>("activity_log")).filter(
    row => row.collection === collection && row.action === "update"
  );
}

describe.each(getConfiguredTestDialects())(
  "the fields an activity row names as changed (integration, %s)",
  dialect => {
    it("names only the title for a plain save of an entry", async () => {
      current = await boot(dialect);
      const handler = current.getService("collectionsHandler");
      const created = await handler.createEntry(
        { ...AS_ACTOR, collectionName: "posts" },
        { title: "first" }
      );
      const id = (created.data as { id: string }).id;

      const saved = await handler.updateEntry(
        { ...AS_ACTOR, collectionName: "posts", entryId: id },
        { title: "second", _overwrite: true }
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);

      const rows = await updatesOf(current, "posts");
      expect(rows).toHaveLength(1);
      expect(changedFieldsOf(rows[0])).toEqual(["title"]);
    }, 120_000);

    it("names the status and the title for a first publish with an edit, not the stamps it sets", async () => {
      current = await boot(dialect);
      const handler = current.getService("collectionsHandler");
      const created = await handler.createEntry(
        { ...AS_ACTOR, collectionName: "articles" },
        { title: "draft", status: "draft" }
      );
      const id = (created.data as { id: string }).id;

      const saved = await handler.updateEntry(
        { ...AS_ACTOR, collectionName: "articles", entryId: id },
        { title: "live", status: "published", _overwrite: true }
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);
      // The publish did set the first-publication stamp: the row leaves it
      // out because the write set it, not because it never moved.
      const published = saved.data as {
        firstPublishedAt?: unknown;
        first_published_at?: unknown;
      };
      expect(
        published.firstPublishedAt ?? published.first_published_at
      ).toBeTruthy();

      const rows = await updatesOf(current, "articles");
      expect(rows).toHaveLength(1);
      expect(changedFieldsOf(rows[0])).toEqual(["status", "title"]);
    }, 120_000);

    it("names only the edited field for a plain save of a Single", async () => {
      current = await boot(dialect);
      const singles = current.getService("singleEntryService");
      // The first save stores the Single's row; the second is the plain edit.
      // SQLite keeps whole seconds, so there two saves in one second carry the
      // same stamp and this case separates only on PostgreSQL and MySQL; the
      // first publish below stamps a new column and separates on all three.
      await singles.update(
        "site-settings",
        { siteName: "Acme", _overwrite: true },
        AS_ACTOR
      );
      const saved = await singles.update(
        "site-settings",
        { siteName: "Acme Ltd", _overwrite: true },
        AS_ACTOR
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);

      const named = (await updatesOf(current, "site-settings")).map(
        changedFieldsOf
      );
      expect(named).toHaveLength(2);
      expect(named).toContainEqual(["siteName"]);
      for (const fields of named) {
        expect(fields).not.toContain("updatedAt");
      }
    }, 120_000);

    it("names the status and the edited field for a Single's first publish, not the stamps it sets", async () => {
      current = await boot(dialect);
      const singles = current.getService("singleEntryService");
      await singles.update(
        "masthead",
        { heading: "Draft", status: "draft", _overwrite: true },
        AS_ACTOR
      );
      const saved = await singles.update(
        "masthead",
        { heading: "Live", status: "published", _overwrite: true },
        AS_ACTOR
      );
      expect(saved.success, JSON.stringify(saved)).toBe(true);

      const named = (await updatesOf(current, "masthead")).map(changedFieldsOf);
      expect(named).toHaveLength(2);
      expect(named).toContainEqual(["heading", "status"]);
      for (const fields of named) {
        expect(fields).not.toContain("firstPublishedAt");
        expect(fields).not.toContain("updatedAt");
      }
    }, 120_000);
  }
);
