/**
 * A collection something depends on is not deleted, on any path that deletes
 * one, and the refusal comes before anything is removed.
 *
 * Three kinds of dependent, each on every path: a field of another
 * collection, a Single or a field group pointing at the collection at any
 * depth; a foreign key the app declares on its own table, pointing at the
 * collection's table (a plugin's key to it is refused at boot, as a plugin's
 * migrations run before the app's, which create it); and a hidden column and
 * index a plugin added to the collection's table. Each refusal names what
 * depends on the collection, and after it the table, its rows, its
 * field-group values, its translations, its registry row and the key, column,
 * values and index are all still there.
 *
 * Every dialect, because the registries store a field list as jsonb, as JSON
 * and as text, and because what a drop does to another owner's key differs
 * between them: a reader that parses one and not the others refuses nothing
 * on that database.
 *
 * @module domains/collections/__tests__/deleting-a-collection-something-depends-on.integration.test
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it, vi } from "vitest";

import { DELETE as deleteCollectionRoute } from "../../../api/collections-schema-detail";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { pruneUnderSchemaLock, runPrune } from "../../../cli/commands/prune";
import { defineCollection, relationship, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import { col } from "../../schema/extension/dsl";
import { readDepartedPlugins } from "../../schema/ownership/recorded-plugins";
import { SchemaOwnersRepository } from "../../schema/ownership/schema-owners-repository";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { resolveFieldGroupRegistryName } from "../../field-groups/storage/resolve-storage-names";
import { getActiveExtensionSchema } from "../../schema/extension/active-schema";
import { fieldGroupTableNameFor } from "../../field-groups/services/field-group-storage-names";
import type { CollectionRegistryService } from "../services/collection-registry-service";

import {
  CARDS,
  LINKS_OWNER,
  LINKS_TABLE,
  MARKER_COLUMN,
  MARKER_PLUGIN,
  META,
  POSTS,
  SETTINGS,
  TAGS,
  TAGS_TABLE,
  cards,
  columnValues,
  linksDb,
  liveForeignKeys,
  liveIndexes,
  markerPlugin,
  metaGroup,
  plainTags,
  posts,
  settings,
  superAdminSession,
  tags,
} from "./helpers/collection-dependents-fixtures";

let current: TestNextly | undefined;

afterEach(async () => {
  resetSessionStandingForTests();
  await current?.destroy();
  current = undefined;
});

const registryOf = (t: TestNextly) =>
  t.getService("collectionRegistryService") as CollectionRegistryService;

const handlerOf = (t: TestNextly) =>
  t.getService("collectionsHandler") as CollectionsHandler;

/** A code-first collection's row as the Builder leaves one, so the Builder's delete reaches past the lock. */
async function unlock(t: TestNextly, slug: string): Promise<void> {
  await t.adapter.update(
    "dynamic_collections",
    { locked: 0 },
    { and: [{ column: "slug", op: "=", value: slug }] }
  );
  // Written past the registry, so its cached rows are cleared as every
  // registry write clears them.
  clearRegistryRowCache();
}

/** What a call rejected with, so the assertion reads the refusal itself. */
async function refusalOf(attempt: Promise<unknown>): Promise<NextlyError> {
  const outcome = await attempt.then(
    () => undefined,
    (error: unknown) => error
  );
  if (!NextlyError.is(outcome)) {
    throw new Error(`expected a NextlyError, got ${String(outcome)}`);
  }
  return outcome;
}

/** The Builder's delete of several collections at once, through the dispatcher. */
function builderBulkDelete(slugs: readonly string[]): Promise<unknown> {
  return dispatchCollections(
    {} as ServiceContainer,
    "deleteCollection",
    { collectionName: slugs[0], together: slugs.slice(1).join(",") },
    undefined
  );
}

/** The schema route's delete, answered as the Builder's admin would be. */
async function schemaRouteDelete(
  t: TestNextly,
  slug: string
): Promise<{ status: number; message: string | undefined }> {
  const response = await deleteCollectionRoute(
    new Request(`http://localhost/api/collections/schema/${slug}`, {
      method: "DELETE",
      headers: await superAdminSession(t),
    }),
    { params: Promise.resolve({ slug }) }
  );
  const body =
    response.status === 204
      ? undefined
      : ((await response.json()) as { error?: { message?: string } });
  return { status: response.status, message: body?.error?.message };
}

/** Row counts that say TAGS is untouched: its rows, translations, field-group values. */
async function tagsState(t: TestNextly, translated: boolean) {
  const q = (name: string) =>
    t.adapter.dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const count = async (sql: string) =>
    Number(
      (await t.adapter.executeQuery<{ n: unknown }>(sql))[0]?.n ?? Number.NaN
    );
  return {
    table: await t.adapter.tableExists(TAGS_TABLE),
    rows: await count(`SELECT COUNT(*) AS n FROM ${q(TAGS_TABLE)}`),
    registry: (await registryOf(t).getCollectionBySlug(TAGS)) !== null,
    ...(translated
      ? {
          translations: await count(
            `SELECT COUNT(*) AS n FROM ${q(`${TAGS_TABLE}_locales`)}`
          ),
          fieldGroupValues: await count(
            `SELECT COUNT(*) AS n FROM ${q(fieldGroupTableNameFor("current", META))} WHERE ${q("_parent_table")} = '${TAGS_TABLE}'`
          ),
        }
      : {}),
  };
}

const INTACT = { table: true, rows: 1, registry: true };
const INTACT_TRANSLATED = {
  ...INTACT,
  translations: 1,
  fieldGroupValues: 1,
};

const FIELDS_MESSAGE = `"${TAGS}" cannot be deleted while other schema depends on it. Fields that point at it: ${POSTS}.sections.meta.tag, the Single ${SETTINGS}.featured, the field group ${CARDS}.topic. Remove those fields, or point them at another collection, then delete "${TAGS}".`;

/** Boot with TAGS and every kind of field that points at it, and one stored TAGS entry. */
async function bootWithFieldsPointing(dialect: TestDialect, translated = true) {
  current = await createTestNextly({
    dialect,
    collections: [translated ? tags : plainTags, posts],
    singles: [settings],
    fieldGroups: translated ? [metaGroup, cards] : [cards],
    ...(translated
      ? { localization: { locales: ["en", "de"], defaultLocale: "en" } }
      : {}),
  });
  await current.nextly.create({
    collection: TAGS,
    data: translated
      ? { label: "kept", meta: { note: "n" } }
      : { label: "kept" },
  });
  await unlock(current, TAGS);
  return current;
}

/** Boot with TAGS and the app's own table with a key to TAGS's table. */
async function bootWithDeclaredKey(dialect: TestDialect, contributed = false) {
  current = await createTestNextly({
    dialect,
    collections: contributed ? [] : [plainTags],
    plugins: contributed
      ? [
          definePlugin({
            name: "@t/dep-tags-owner",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: { collections: [plainTags] },
          }),
        ]
      : [],
    db: linksDb,
  });
  await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
  await unlock(current, TAGS);
  return current;
}

/** Boot with TAGS and a plugin's hidden column and index on its table, holding a value. */
async function bootWithHiddenColumn(dialect: TestDialect, contributed = false) {
  current = await createTestNextly({
    dialect,
    collections: contributed ? [] : [plainTags],
    plugins: contributed
      ? [
          markerPlugin,
          definePlugin({
            name: "@t/dep-tags-owner",
            version: "1.0.0",
            nextly: ">=0.0.0",
            contributes: { collections: [plainTags] },
          }),
        ]
      : [markerPlugin],
  });
  await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
  await current.adapter.update(
    TAGS_TABLE,
    { [MARKER_COLUMN]: "the plugin's value" },
    {}
  );
  await unlock(current, TAGS);
  return current;
}

/** The live key the plugin declared, in the catalog's own spelling. */
async function declaredKeyName(t: TestNextly, dialect: TestDialect) {
  const keys = await liveForeignKeys(t.adapter, dialect, LINKS_TABLE);
  expect(keys).toHaveLength(1);
  return keys[0];
}

/** What the plugin's key, column and index look like, to compare after a refusal. */
async function pluginState(t: TestNextly, dialect: TestDialect) {
  return {
    keys: await liveForeignKeys(t.adapter, dialect, LINKS_TABLE),
  };
}

async function markerState(t: TestNextly) {
  return {
    values: await columnValues(t.adapter, TAGS_TABLE, MARKER_COLUMN),
    indexes: (await liveIndexes(t.adapter, TAGS_TABLE)).filter(name =>
      name.includes(MARKER_COLUMN)
    ),
  };
}

/** The message names the key's owner, the key and its table; SQLite keeps no key names. */
function expectNamesTheKey(message: string, key: string, dialect: TestDialect) {
  expect(message).toContain(`"${TAGS}"`);
  expect(message).toContain(`on "${LINKS_TABLE}" (${LINKS_OWNER})`);
  if (dialect !== "sqlite") {
    expect(message).toContain(`"${key.split("->")[0]}"`);
  }
}

function expectNamesTheMarker(message: string, indexes: readonly string[]) {
  expect(message).toContain(
    `the column "${MARKER_COLUMN}" on "${TAGS_TABLE}" (plugin "${MARKER_PLUGIN}")`
  );
  expect(indexes).toHaveLength(1);
  expect(message).toContain(
    `the index "${indexes[0]}" on "${TAGS_TABLE}" (plugin "${MARKER_PLUGIN}")`
  );
}

describeEachDialect("deleting a collection something depends on", dialect => {
  // -------------------------------------------------------------------------
  // The Builder's delete
  // -------------------------------------------------------------------------

  it("refuses the Builder's delete while fields point at it, naming each, and removes nothing", async () => {
    const t = await bootWithFieldsPointing(dialect);
    const before = await tagsState(t, true);
    expect(before).toEqual(INTACT_TRANSLATED);

    const result = await handlerOf(t).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 409,
      message: FIELDS_MESSAGE,
    });
    expect(await tagsState(t, true)).toEqual(INTACT_TRANSLATED);
  }, 120_000);

  it("refuses the Builder's delete while a declared key points at its table, and keeps the key", async () => {
    const t = await bootWithDeclaredKey(dialect);
    const key = await declaredKeyName(t, dialect);

    const result = await handlerOf(t).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({ success: false, statusCode: 409 });
    expectNamesTheKey(String(result.message), key, dialect);
    expect(await pluginState(t, dialect)).toEqual({ keys: [key] });
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses the Builder's delete while a plugin's hidden column and index are on its table, and keeps them", async () => {
    const t = await bootWithHiddenColumn(dialect);
    const before = await markerState(t);
    expect(before.values).toEqual(["the plugin's value"]);

    const result = await handlerOf(t).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({ success: false, statusCode: 409 });
    expectNamesTheMarker(String(result.message), before.indexes);
    expect(await markerState(t)).toEqual(before);
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses the Builder's delete of a collection defined in code, and removes nothing", async () => {
    // A code-first collection's row is locked: its definition is the code's,
    // and the code would only create it again.
    current = await createTestNextly({
      dialect,
      collections: [
        plainTags,
        defineCollection({ slug: POSTS, fields: [text({ name: "title" })] }),
      ],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 403,
      message:
        "This collection is defined in code, so it can't be deleted here.",
    });
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses a Builder bulk delete whole when one of the set is defined in code", async () => {
    current = await createTestNextly({
      dialect,
      collections: [
        plainTags,
        defineCollection({ slug: POSTS, fields: [text({ name: "title" })] }),
      ],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    // POSTS as the Builder leaves one; TAGS still locked.
    await unlock(current, POSTS);

    const refusal = await refusalOf(builderBulkDelete([POSTS, TAGS]));

    expect(refusal.statusCode).toBe(403);
    expect(await tagsState(current, false)).toEqual(INTACT);
    expect(await registryOf(current).getCollectionBySlug(POSTS)).not.toBeNull();
  }, 120_000);

  it("refuses the Builder's delete while a field inside a group with no name points at it, naming it where it is stored", async () => {
    // A group with no name only lays fields out: its fields are stored at the
    // level it sits in, so the relationship is `meta.tag`. The code-first
    // config refuses a field with no name, so the Builder creates the shape.
    const LAID_OUT = "dep_laid_out";
    current = await createTestNextly({ dialect, collections: [plainTags] });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    await unlock(current, TAGS);
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      {
        name: LAID_OUT,
        label: "Laid out",
        fields: [
          { name: "title", type: "text" },
          {
            name: "meta",
            type: "group",
            fields: [
              {
                type: "group",
                label: "Layout",
                fields: [
                  { name: "tag", type: "relationship", relationTo: TAGS },
                ],
              },
            ],
          },
        ],
      }
    );

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 409,
      message: `"${TAGS}" cannot be deleted while other schema depends on it. Fields that point at it: ${LAID_OUT}.meta.tag. Remove those fields, or point them at another collection, then delete "${TAGS}".`,
    });
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("deletes a collection whose only reference is to itself", async () => {
    // The control for the field refusals: what they refuse over is a field
    // outside the collection, not a reference as such.
    current = await createTestNextly({
      dialect,
      collections: [
        defineCollection({
          slug: TAGS,
          fields: [
            text({ name: "label" }),
            relationship({ name: "parent", relationTo: TAGS }),
          ],
        }),
      ],
    });
    await unlock(current, TAGS);

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    // Outside development the drop is written as a migration rather than run,
    // so the registry row is what the delete removes here.
    expect(result).toMatchObject({ success: true });
    expect(await registryOf(current).getCollectionBySlug(TAGS)).toBeNull();
  }, 120_000);

  it("deletes, in one Builder bulk delete, a collection and the only one that points at it", async () => {
    current = await createTestNextly({
      dialect,
      collections: [
        plainTags,
        defineCollection({
          slug: POSTS,
          fields: [relationship({ name: "tag", relationTo: TAGS })],
        }),
      ],
    });
    await unlock(current, TAGS);
    await unlock(current, POSTS);

    await builderBulkDelete([TAGS, POSTS]);

    expect(await registryOf(current).getCollectionBySlug(TAGS)).toBeNull();
    expect(await registryOf(current).getCollectionBySlug(POSTS)).toBeNull();
  }, 120_000);

  /**
   * TAGS and POSTS made in the Builder, whose relationships carry a foreign
   * key: POSTS's required `tag` restricts a TAGS row's delete. With `cycle`,
   * TAGS's optional `featured` points back at POSTS. One row each, linked.
   */
  async function builderPair(cycle: boolean): Promise<TestNextly> {
    const t = await createTestNextly({ dialect });
    // The Builder runs a create's statements only in development.
    vi.stubEnv("NODE_ENV", "development");
    try {
      await buildPair(t, cycle);
    } finally {
      vi.unstubAllEnvs();
    }
    return t;
  }

  async function buildPair(t: TestNextly, cycle: boolean): Promise<void> {
    const relation = (name: string, target: string, required: boolean) => ({
      name,
      type: "relationship",
      required,
      options: { relationType: "manyToOne", target },
    });
    const handler = handlerOf(t) as unknown as {
      createCollection(data: Record<string, unknown>): Promise<{
        success: boolean;
        message?: string;
      }>;
      updateCollection(
        params: { collectionName: string },
        body: Record<string, unknown>
      ): Promise<{ success: boolean; message?: string }>;
    };
    const made = [
      await handler.createCollection({
        name: TAGS,
        label: "Tag",
        fields: [{ name: "label", type: "text" }],
      }),
      await handler.createCollection({
        name: POSTS,
        label: "Post",
        fields: [relation("tag", TAGS, true)],
      }),
    ];
    expect(made.map(result => result.success)).toEqual([true, true]);
    const tag = await t.nextly.create({
      collection: TAGS,
      data: { label: "kept" },
    });
    const post = await t.nextly.create({
      collection: POSTS,
      data: { tag: tag.item.id },
    });
    if (cycle) {
      const updated = await handler.updateCollection(
        { collectionName: TAGS },
        {
          fields: [
            { name: "label", type: "text" },
            relation("featured", POSTS, false),
          ],
        }
      );
      expect(updated).toMatchObject({ success: true });
      await t.nextly.update({
        collection: TAGS,
        id: String(tag.item.id),
        data: { featured: post.item.id, _overwrite: true },
      });
    }
  }

  /**
   * TAGS and POSTS made in the Builder, POSTS with a many-to-many to TAGS
   * whose junction table holds keys to both, and one link stored. With
   * `both`, TAGS has a many-to-many back to POSTS, with a link too.
   */
  async function builderManyToMany(both: boolean): Promise<TestNextly> {
    const t = await createTestNextly({ dialect });
    const manyToMany = (name: string, target: string) => ({
      name,
      type: "relationship",
      options: { relationType: "manyToMany", target },
    });
    const handler = handlerOf(t) as unknown as {
      createCollection(data: Record<string, unknown>): Promise<{
        success: boolean;
      }>;
      updateCollection(
        params: { collectionName: string },
        body: Record<string, unknown>
      ): Promise<{ success: boolean }>;
    };
    vi.stubEnv("NODE_ENV", "development");
    try {
      const made = [
        await handler.createCollection({
          name: TAGS,
          label: "Tag",
          fields: [{ name: "label", type: "text" }],
        }),
        await handler.createCollection({
          name: POSTS,
          label: "Post",
          fields: [manyToMany("tags", TAGS)],
        }),
      ];
      expect(made.map(result => result.success)).toEqual([true, true]);
      const tag = await t.nextly.create({
        collection: TAGS,
        data: { label: "kept" },
      });
      const post = await t.nextly.create({
        collection: POSTS,
        data: { tags: [tag.item.id] },
      });
      if (both) {
        const updated = await handler.updateCollection(
          { collectionName: TAGS },
          {
            fields: [
              { name: "label", type: "text" },
              manyToMany("posts", POSTS),
            ],
          }
        );
        expect(updated).toMatchObject({ success: true });
        await t.nextly.update({
          collection: TAGS,
          id: String(tag.item.id),
          data: { posts: [post.item.id], _overwrite: true },
        });
      }
    } finally {
      vi.unstubAllEnvs();
    }
    return t;
  }

  /** The Builder's bulk delete as development runs it: the drops run here. */
  async function bulkDeleteInDevelopment(slugs: readonly string[]) {
    vi.stubEnv("NODE_ENV", "development");
    try {
      await builderBulkDelete(slugs);
    } finally {
      vi.unstubAllEnvs();
    }
  }

  async function expectBothGone(t: TestNextly) {
    expect(await t.adapter.tableExists(TAGS_TABLE)).toBe(false);
    expect(await t.adapter.tableExists(`dc_${POSTS}`)).toBe(false);
    expect(await registryOf(t).getCollectionBySlug(TAGS)).toBeNull();
    expect(await registryOf(t).getCollectionBySlug(POSTS)).toBeNull();
  }

  it("drops, in development, a collection and the one whose rows require it, in the order the key allows", async () => {
    // Selected referenced-first: the key refuses TAGS's drop while a POSTS
    // row still points at it, so the set must be dropped POSTS first.
    current = await builderPair(false);

    await bulkDeleteInDevelopment([TAGS, POSTS]);

    await expectBothGone(current);
  }, 120_000);

  it("drops, in development, a collection and one whose many-to-many links point at it", async () => {
    // The junction table belongs to POSTS and holds a key to TAGS, so TAGS
    // cannot be dropped while it stands.
    current = await builderManyToMany(false);

    await bulkDeleteInDevelopment([TAGS, POSTS]);

    await expectBothGone(current);
  }, 120_000);

  it("drops, in development, two collections joined both ways by many-to-many links", async () => {
    current = await builderManyToMany(true);

    await bulkDeleteInDevelopment([TAGS, POSTS]);

    await expectBothGone(current);
  }, 120_000);

  it("refuses, before anything is removed, two collections whose keys point at each other", async () => {
    // No order drops a pair of tables keyed to each other on SQLite or
    // MySQL, so the set is refused on every database, naming both keys.
    const t = await builderPair(true);

    const refusal = await refusalOf(
      (async () => {
        vi.stubEnv("NODE_ENV", "development");
        try {
          await builderBulkDelete([TAGS, POSTS]);
        } finally {
          vi.unstubAllEnvs();
        }
      })()
    );

    expect(refusal.statusCode).toBe(409);
    expect(refusal.publicMessage).toBe(
      `Nothing was deleted, because "${TAGS}", "${POSTS}" hold foreign keys to one another's tables ("fk_${TAGS_TABLE}_featured" on "${TAGS_TABLE}", "fk_dc_${POSTS}_tag" on "dc_${POSTS}"), so no order drops them. Remove one of those relationship fields, then delete them together.`
    );
    expect(await t.adapter.tableExists(TAGS_TABLE)).toBe(true);
    expect(await t.adapter.tableExists(`dc_${POSTS}`)).toBe(true);
    expect(await registryOf(t).getCollectionBySlug(TAGS)).not.toBeNull();
    expect(await registryOf(t).getCollectionBySlug(POSTS)).not.toBeNull();
  }, 120_000);

  it("refuses a Builder bulk delete whole while something outside it points at one of them", async () => {
    const t = await bootWithFieldsPointing(dialect, false);
    await unlock(t, POSTS);

    // POSTS goes too, so only the Single's and the field group's fields count.
    const refusal = await refusalOf(builderBulkDelete([TAGS, POSTS]));

    expect(refusal.statusCode).toBe(409);
    expect(refusal.publicMessage).toBe(
      `Nothing was deleted, because other schema depends on "${TAGS}". "${TAGS}": Fields that point at it: the Single ${SETTINGS}.featured, the field group ${CARDS}.topic. Remove those fields, or point them at another collection, then try again.`
    );
    expect(await tagsState(t, false)).toEqual(INTACT);
    expect(await t.adapter.tableExists(`dc_${POSTS}`)).toBe(true);
    expect(await registryOf(t).getCollectionBySlug(POSTS)).not.toBeNull();
  }, 120_000);

  // -------------------------------------------------------------------------
  // The schema route
  // -------------------------------------------------------------------------

  it("refuses the schema route's delete while fields point at it", async () => {
    const t = await bootWithFieldsPointing(dialect);

    const response = await schemaRouteDelete(t, TAGS);

    expect(response).toEqual({ status: 409, message: FIELDS_MESSAGE });
    expect(await tagsState(t, true)).toEqual(INTACT_TRANSLATED);
  }, 120_000);

  it("refuses the schema route's delete while a declared key points at its table", async () => {
    const t = await bootWithDeclaredKey(dialect);
    const key = await declaredKeyName(t, dialect);

    const response = await schemaRouteDelete(t, TAGS);

    expect(response.status).toBe(409);
    expectNamesTheKey(String(response.message), key, dialect);
    expect(await pluginState(t, dialect)).toEqual({ keys: [key] });
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses the schema route's delete while a plugin's hidden column and index are on its table", async () => {
    const t = await bootWithHiddenColumn(dialect);
    const before = await markerState(t);

    const response = await schemaRouteDelete(t, TAGS);

    expect(response.status).toBe(409);
    expectNamesTheMarker(String(response.message), before.indexes);
    expect(await markerState(t)).toEqual(before);
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("still lets the schema route delete a collection nothing depends on", async () => {
    current = await createTestNextly({ dialect, collections: [plainTags] });
    await unlock(current, TAGS);

    const response = await schemaRouteDelete(current, TAGS);

    expect(response.status).toBe(204);
    expect(await registryOf(current).getCollectionBySlug(TAGS)).toBeNull();
  }, 120_000);

  // -------------------------------------------------------------------------
  // nextly prune
  // -------------------------------------------------------------------------

  const prune = (t: TestNextly, currentSlugs: string[]) =>
    runPrune({
      registry: registryOf(t),
      adapter: t.adapter,
      currentSlugs,
      // The schema lock the command drops under, on this instance's database.
      lock: pruneUnderSchemaLock(t.adapter),
      // Every drop approved, as `--accept-data-loss` approves it.
      approve: () => Promise.resolve(true),
      extensionSchema: () => Promise.resolve(getActiveExtensionSchema(dialect)),
    });

  it("refuses a prune whose orphan a remaining field points at, before dropping anything", async () => {
    current = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: "@t/dep-tags-owner",
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: { collections: [plainTags] },
        }),
      ],
      collections: [posts],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });

    const refusal = await refusalOf(prune(current, [POSTS]));

    expect(refusal.publicMessage).toBe(
      `"${TAGS}" cannot be deleted while other schema depends on it. Fields that point at it: ${POSTS}.sections.meta.tag. Remove those fields, or point them at another collection, then delete "${TAGS}".`
    );
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses a prune whose orphan a declared key points at", async () => {
    const t = await bootWithDeclaredKey(dialect, true);
    const key = await declaredKeyName(t, dialect);

    const refusal = await refusalOf(prune(t, []));

    expect(refusal.statusCode).toBe(409);
    expectNamesTheKey(refusal.publicMessage, key, dialect);
    expect(await pluginState(t, dialect)).toEqual({ keys: [key] });
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses a prune whose orphan holds a plugin's hidden column and index", async () => {
    const t = await bootWithHiddenColumn(dialect, true);
    const before = await markerState(t);

    const refusal = await refusalOf(prune(t, []));

    expect(refusal.statusCode).toBe(409);
    expectNamesTheMarker(refusal.publicMessage, before.indexes);
    expect(await markerState(t)).toEqual(before);
    expect(await tagsState(t, false)).toEqual(INTACT);
  }, 120_000);

  it("prunes a plugin's collection its next version no longer declares, with the hidden column and index the same plugin added to its table", async () => {
    // The plugin that declares TAGS adds the column and index to it too: they are its own, and go
    // with its collection once the plugin, still configured, stops declaring it. Another owner's
    // on the same table refuses (the case above).
    const plugin = "@t/dep-tags-and-marker";
    current = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: plugin,
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            collections: [plainTags],
            schema: {
              extend: [
                ({ schema }) => {
                  schema.extendTable(TAGS_TABLE, {
                    columns: {
                      [MARKER_COLUMN]: col.shortText({ nullable: true }),
                    },
                    indexes: [{ columns: [MARKER_COLUMN] }],
                  });
                },
              ],
            },
          },
        }),
      ],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    // The controls: the column and index are there, recorded as the plugin's; and with the plugin
    // taken out of the configuration, the prune keeps its collection, as every road keeps a
    // departed plugin's data.
    expect((await markerState(current)).indexes).toHaveLength(1);
    const departed = await pruneConfigured(current, new Set());
    expect([...departed.dropped]).toEqual([]);
    expect(await current.adapter.tableExists(TAGS_TABLE)).toBe(true);

    // Still configured, in a version that no longer declares the collection.
    const result = await pruneConfigured(current, new Set([plugin]));

    expect([...result.dropped]).toEqual([TAGS]);
    expect(await current.adapter.tableExists(TAGS_TABLE)).toBe(false);
    expect(await registryOf(current).getCollectionBySlug(TAGS)).toBeNull();
  }, 120_000);

  it("refuses pruning a plugin's collection where the record names another owner for a part the plugin also declares", async () => {
    // The plugin declares the column on its collection's table, but the owner record names another
    // plugin for it, as when that one added it first: the record's owner is not the plugin's to drop.
    const plugin = "@t/dep-tags-and-marker";
    current = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: plugin,
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            collections: [plainTags],
            schema: {
              extend: [
                ({ schema }) => {
                  schema.extendTable(TAGS_TABLE, {
                    columns: {
                      [MARKER_COLUMN]: col.shortText({ nullable: true }),
                    },
                  });
                },
              ],
            },
          },
        }),
      ],
    });
    const owners = new SchemaOwnersRepository(
      current.adapter.getDrizzle(),
      dialect
    );
    const marker = (await owners.read([TAGS_TABLE])).find(
      row => row.elementKind === "column" && row.elementName === MARKER_COLUMN
    );
    // The control: the push recorded the column as the plugin's.
    expect(marker?.ownerId).toBe(plugin);
    await owners.upsert([{ ...marker!, ownerId: "@t/other-marker" }]);

    const refused = await pruneConfigured(current, new Set([plugin])).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(NextlyError.is(refused), String(refused)).toBe(true);
    expect((refused as NextlyError).publicMessage).toContain("@t/other-marker");
    expect(await current.adapter.tableExists(TAGS_TABLE)).toBe(true);
  }, 120_000);

  /** `nextly prune` with the configuration listing `configured`, which declares no collection. */
  const pruneConfigured = (t: TestNextly, configured: ReadonlySet<string>) =>
    runPrune({
      registry: registryOf(t),
      adapter: t.adapter,
      currentSlugs: [],
      lock: pruneUnderSchemaLock(t.adapter),
      approve: () => Promise.resolve(true),
      extensionSchema: () => Promise.resolve(getActiveExtensionSchema(dialect)),
      // Which plugins left, read from the database as the command reads it.
      departedPlugins: () =>
        readDepartedPlugins({
          adapter: t.adapter as never,
          dialect,
          configured,
        }),
    });

  it("prunes orphans that point only at each other, dropping every one", async () => {
    // Each points at the other, so whichever is dropped first still has a
    // field pointing at it until the second goes: only a check that knows
    // they go together lets the prune finish.
    current = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: "@t/dep-together",
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: {
            collections: [
              defineCollection({
                slug: TAGS,
                fields: [relationship({ name: "featured", relationTo: POSTS })],
              }),
              defineCollection({
                slug: POSTS,
                fields: [relationship({ name: "tag", relationTo: TAGS })],
              }),
            ],
          },
        }),
      ],
    });

    const result = await prune(current, []);

    expect([...result.dropped].sort()).toEqual([POSTS, TAGS]);
    expect(await current.adapter.tableExists(TAGS_TABLE)).toBe(false);
    expect(await registryOf(current).getCollectionBySlug(TAGS)).toBeNull();
  }, 120_000);

  // -------------------------------------------------------------------------
  // What cannot be read is not taken for nothing
  // -------------------------------------------------------------------------

  it("refuses the Builder's delete when the field-group registry cannot be read", async () => {
    current = await createTestNextly({
      dialect,
      collections: [plainTags],
      fieldGroups: [cards],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    await unlock(current, TAGS);
    // A stored field list that is a JSON string, not a list: what a damaged
    // row reads as on every dialect.
    const registry = await resolveFieldGroupRegistryName(current.adapter);
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    await current.adapter.executeQuery(
      `UPDATE ${q(registry)} SET ${q("fields")} = '"damaged"' WHERE ${q("slug")} = '${CARDS}'`
    );

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 503,
      message: `"${TAGS}" was not deleted, because the fields of collections, Singles and field groups could not be read, so whether anything depends on it is unknown. Nothing was removed. Fix the cause in the server log and try again.`,
    });
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses the Builder's delete when the collection's own stored fields are not a list", async () => {
    current = await createTestNextly({ dialect, collections: [plainTags] });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    await unlock(current, TAGS);
    // The collection's own row damaged the same way: its tables, and so what
    // could depend on them, cannot be named.
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const row = `${q("dynamic_collections")} WHERE ${q("slug")} = '${TAGS}'`;
    const [{ fields: stored }] = await current.adapter.executeQuery<{
      fields: unknown;
    }>(`SELECT ${q("fields")} AS ${q("fields")} FROM ${row}`);
    await current.adapter.executeQuery(
      `UPDATE ${q("dynamic_collections")} SET ${q("fields")} = '"damaged"' WHERE ${q("slug")} = '${TAGS}'`
    );

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 503,
      message: `"${TAGS}" was not deleted, because the fields of collections, Singles and field groups could not be read, so whether anything depends on it is unknown. Nothing was removed. Fix the cause in the server log and try again.`,
    });
    // Repaired, so the registry can read the row again: everything is there.
    const text = typeof stored === "string" ? stored : JSON.stringify(stored);
    await current.adapter.executeQuery(
      `UPDATE ${q("dynamic_collections")} SET ${q("fields")} = '${text.replaceAll("'", "''")}' WHERE ${q("slug")} = '${TAGS}'`
    );
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses the Builder's delete when the record of other owners' elements cannot be read", async () => {
    current = await createTestNextly({ dialect, collections: [plainTags] });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });
    await unlock(current, TAGS);
    // The table is there, so the record is not merely absent, but it holds
    // none of the columns an owner row is read from.
    await current.adapter.executeQuery(`DROP TABLE nextly_schema_owners`);
    await current.adapter.executeQuery(
      `CREATE TABLE nextly_schema_owners (unrelated integer)`
    );

    const result = await handlerOf(current).deleteCollection({
      collectionName: TAGS,
    });

    expect(result).toMatchObject({
      success: false,
      statusCode: 503,
      message: `"${TAGS}" was not deleted, because the record of columns, indexes, foreign keys and checks other owners added to its tables could not be read, so whether anything depends on it is unknown. Nothing was removed. Fix the cause in the server log and try again.`,
    });
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);

  it("refuses a prune when the declared foreign keys cannot be read", async () => {
    current = await createTestNextly({
      dialect,
      plugins: [
        definePlugin({
          name: "@t/dep-tags-owner",
          version: "1.0.0",
          nextly: ">=0.0.0",
          contributes: { collections: [plainTags] },
        }),
      ],
    });
    await current.nextly.create({ collection: TAGS, data: { label: "kept" } });

    const refusal = await refusalOf(
      runPrune({
        registry: registryOf(current),
        adapter: current.adapter,
        currentSlugs: [],
        // The schema lock the command drops under, as above.
        lock: pruneUnderSchemaLock(current.adapter),
        approve: () => Promise.resolve(true),
        extensionSchema: () =>
          Promise.reject(new Error("a plugin's schema hook threw")),
      })
    );

    expect(refusal.statusCode).toBe(503);
    expect(refusal.publicMessage).toBe(
      `"${TAGS}" was not deleted, because the foreign keys plugins and the app declare and the record of columns, indexes, foreign keys and checks other owners added to its tables could not be read, so whether anything depends on it is unknown. Nothing was removed. Fix the cause in the server log and try again.`
    );
    expect(await tagsState(current, false)).toEqual(INTACT);
  }, 120_000);
});
