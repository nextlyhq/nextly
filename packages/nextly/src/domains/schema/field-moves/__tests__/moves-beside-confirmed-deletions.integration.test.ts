/**
 * A move sent with the counts the Schema Builder's review confirmed deleting. The preview compares
 * the fields on the row, so a field moved into a group is among those it lists as removed, with its
 * count of values, and the collection editor sends every count the preview listed
 * (`confirmedDeletions`), the moved field's among them, though its review shows the person no such
 * removal. The save counts each removed field again and refuses where a count changed.
 *
 * A move deletes nothing, so no count of the moved field's values may refuse it: not one that has
 * grown since the review, and not one the request leaves out because only the other field is
 * deleted. A field the save does delete is still held to its count.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import type { CollectionService } from "../../../collections/services/collection-service";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";

perLanguageStorageSuite();

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const POSTS = "mcd_posts";

type Field = Record<string, unknown>;
type Values = Record<string, unknown>;
interface Deletion {
  field: string;
  count: number;
}

const number = (name: string): Field => ({ name, type: "number" });
const meta = (...inside: Field[]): Field => ({
  name: "meta",
  type: "group",
  fields: [number("rank"), ...inside],
});
const VIEWS = number("views");
const OLD = number("old");
const BEFORE: Field[] = [VIEWS, OLD, meta()];
const MOVED: Field[] = [OLD, meta(VIEWS)];
const MOVED_AND_DELETED: Field[] = [meta(VIEWS)];
const HINTS = { moves: [{ from: ["views"], to: ["meta", "views"] }] };

let instance: TestNextly | undefined;
let basePath: string;

beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-moves-and-counts-"));
  // The schema dialog applies its change, and writes its migration, in development only.
  vi.stubEnv("NODE_ENV", "development");
});

afterEach(async () => {
  try {
    await instance?.destroy();
  } finally {
    instance = undefined;
    vi.unstubAllEnvs();
    await rm(basePath, { recursive: true, force: true });
  }
});

const addPost = (t: TestNextly, slug: string, values: Values) =>
  t.nextly.create({
    collection: POSTS as never,
    data: { title: slug, slug, ...values } as never,
  });

/** The collection with two entries, each holding a value in both fields. */
async function seeded(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({ dialect, basePath, db: DB });
  instance = t;
  await t.getService("collectionService").createCollection(
    {
      name: POSTS,
      label: "Post",
      fields: BEFORE,
    } as Parameters<CollectionService["createCollection"]>[0],
    {}
  );
  await addPost(t, "one", { views: 1, old: 10 });
  await addPost(t, "two", { views: 2, old: 20 });
  return t;
}

/**
 * The body the collection editor applies `fields` with, from the preview it reviewed: every field
 * the preview lists as removed is confirmed by its count, and the drops the review shows, which
 * leave out the moved field, are confirmed by name.
 */
async function editorBody(fields: Field[]): Promise<{
  fields: Field[];
  confirmed: true;
  schemaVersion: number;
  resolutions: Record<string, { action: "confirm_drop" }>;
  renameResolutions: never[];
  hints: typeof HINTS;
  confirmedDeletions: Deletion[];
}> {
  const response = (await dispatchCollections(
    {} as ServiceContainer,
    "previewSchemaChanges",
    { collectionName: POSTS },
    { fields, hints: HINTS }
  )) as { data?: unknown };
  const body: unknown =
    response instanceof Response
      ? await response.json()
      : (response.data ?? response);
  const preview = body as {
    schemaVersion: number;
    changes: { removed: { name: string; rowCount: number }[] };
  };
  const { removed } = preview.changes;
  return {
    fields,
    confirmed: true,
    schemaVersion: preview.schemaVersion,
    resolutions: Object.fromEntries(
      removed
        .filter(field => field.name !== "views")
        .map(field => [field.name, { action: "confirm_drop" as const }])
    ),
    renameResolutions: [],
    hints: HINTS,
    confirmedDeletions: removed.map(field => ({
      field: field.name,
      count: field.rowCount,
    })),
  };
}

/** The apply of `body`: nothing where it saved, or what its refusal says of each field. */
async function apply(body: object): Promise<string | undefined> {
  try {
    await dispatchCollections(
      {} as ServiceContainer,
      "applySchemaChanges",
      { collectionName: POSTS },
      body
    );
    return undefined;
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    return JSON.stringify(error.publicData ?? error.publicMessage);
  } finally {
    clearRegistryRowCache();
  }
}

/** Each entry's values, by slug. */
async function entries(t: TestNextly): Promise<Record<string, Values>> {
  const { items } = await t.nextly.find({
    collection: POSTS as never,
    limit: 10,
  } as never);
  return Object.fromEntries(
    (items as Values[]).map(item => [String(item.slug), item])
  );
}

const byName = (a: Deletion, b: Deletion) => a.field.localeCompare(b.field);

describe.each(getConfiguredTestDialects())(
  "a move sent with the counts the review confirmed (%s)",
  dialect => {
    it("is saved as the editor sends it, the moved field counted among the removed", async () => {
      const t = await seeded(dialect);
      const body = await editorBody(MOVED);
      expect(body.confirmedDeletions).toEqual([{ field: "views", count: 2 }]);
      expect(body.resolutions).toEqual({});

      expect(await apply(body)).toBeUndefined();

      expect(await entries(t)).toMatchObject({
        one: { old: 10, meta: { views: 1 } },
        two: { old: 20, meta: { views: 2 } },
      });
    });

    it("is saved beside a field the save does delete", async () => {
      const t = await seeded(dialect);
      const body = await editorBody(MOVED_AND_DELETED);
      expect(body.confirmedDeletions.sort(byName)).toEqual([
        { field: "old", count: 2 },
        { field: "views", count: 2 },
      ]);

      expect(await apply(body)).toBeUndefined();

      const after = await entries(t);
      expect(after).toMatchObject({
        one: { meta: { views: 1 } },
        two: { meta: { views: 2 } },
      });
      expect(after.one).not.toHaveProperty("old");
    });

    it("is saved with every value where an entry was added since the review, as it deletes none", async () => {
      const t = await seeded(dialect);
      const body = await editorBody(MOVED);
      await addPost(t, "three", { views: 3, old: 30 });

      expect(await apply(body)).toBeUndefined();

      expect(await entries(t)).toMatchObject({
        one: { meta: { views: 1 } },
        three: { old: 30, meta: { views: 3 } },
      });
    });

    it("is saved beside a deletion whose count is the only one the request confirms", async () => {
      const t = await seeded(dialect);
      const body = await editorBody(MOVED_AND_DELETED);

      expect(
        await apply({
          ...body,
          confirmedDeletions: [{ field: "old", count: 2 }],
        })
      ).toBeUndefined();

      expect(await entries(t)).toMatchObject({ one: { meta: { views: 1 } } });
    });

    it("is refused, nothing changed, where the field deleted beside it holds more values than confirmed", async () => {
      const t = await seeded(dialect);
      const body = await editorBody(MOVED_AND_DELETED);
      // The new entry holds no value of the moved field, so only the deleted one's count changed.
      await addPost(t, "three", { old: 30 });
      const before = await entries(t);

      const refusal = await apply(body);

      expect(refusal).toContain("DELETION_COUNT_CHANGED");
      expect(refusal).toContain("fields.old");
      expect(refusal).not.toContain("fields.views");
      expect(await entries(t)).toEqual(before);
    });
  }
);
