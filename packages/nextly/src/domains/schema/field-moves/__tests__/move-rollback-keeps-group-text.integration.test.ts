/**
 * Rolling a move into a group back leaves the group's text showing.
 *
 * A group keeps one structure on the entity's table and each language's text beside it, on the
 * language table, whether or not the entity is translated; an entry whose group holds text alone
 * has an empty object for its structure. Where the structure is NULL, the group reads as null and
 * that text is never looked at, though it is still stored. The way back, which removes the
 * containers the move made, must leave a container that text may be kept beside.
 *
 * What separates a right rollback from a wrong one: an entry holding text alone, in the group or
 * in a group inside it, still shows that text, and one that had no group value shows none.
 *
 * It must also finish where the language table no longer has the group's column, as after a later
 * save that deleted the group: that save is rolled back first, and brings back the main table's
 * column only.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  downDatabaseDeps,
  migrateDownCore,
} from "../../../../cli/commands/migrate-down";
import { createLogger } from "../../../../cli/utils/logger";
import { dispatchCollections } from "../../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../../services";
import type { CollectionService } from "../../../collections/services/collection-service";
import { clearRegistryRowCache } from "../../../dynamic-collections/services/collection-row-cache";
import { resolveDataLossConsent } from "../../migrate/data-loss-consent";
import { marksNoTransaction } from "../../migrate/split-sql";
import { parseSqlSections } from "../../migrate/sql-sections";
import { withMigrateLock } from "../../pipeline/locks";

perLanguageStorageSuite();

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const POSTS = "mrb_posts";
const TABLE = "dc_mrb_posts";

type Field = Record<string, unknown>;
type Move = { from: string[]; to: string[] };

const text = (name: string): Field => ({ name, type: "text" });
const number = (name: string): Field => ({ name, type: "number" });
const group = (name: string, fields: Field[]): Field => ({
  name,
  type: "group",
  fields,
});

/** What each entry's group holds: text alone, at either level, text beside a value, or nothing. */
const HELD: Record<string, Record<string, unknown> | undefined> = {
  text: { note: "Hello" },
  "text-inside": { inner: { hint: "Deep" } },
  "text-and-value": { note: "Hi", keep: 3 },
  nothing: undefined,
};

let instance: TestNextly | undefined;
let basePath: string;

beforeEach(async () => {
  basePath = await mkdtemp(join(tmpdir(), "nextly-move-rollback-"));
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

async function boot(dialect: TestDialect): Promise<TestNextly> {
  instance = await createTestNextly({
    dialect,
    basePath,
    db: DB,
    localization: LOCALIZATION,
  });
  return instance;
}

const run = <T>(t: TestNextly, statement: string) =>
  (t.adapter as unknown as DrizzleAdapter).executeQuery(
    statement
  ) as unknown as Promise<T[]>;

/** `nextly migrate:down` of the newest `step` migrations on `t`'s database. */
async function migrateDown(t: TestNextly, step = 1): Promise<void> {
  const adapter = t.adapter as unknown as DrizzleAdapter;
  const migrationsDir = join(basePath, "migrations");
  await migrateDownCore({
    ...(await downDatabaseDeps({
      adapter,
      dialect: adapter.getCapabilities().dialect,
      migrationsDir,
    })),
    nodeEnv: "test",
    logger: createLogger({ quiet: true }),
    options: {
      step,
      consent: resolveDataLossConsent({ flag: true, env: {} }),
      yes: true,
      dryRun: false,
    },
    fileExists: () => Promise.resolve(true),
    readDownSql: async filename => {
      const name = filename.endsWith(".sql") ? filename : `${filename}.sql`;
      const content = await readFile(join(migrationsDir, name), "utf-8");
      return {
        sql: parseSqlSections(content).downSql,
        transaction: !marksNoTransaction(content),
      };
    },
    withLock: withMigrateLock,
  } as Parameters<typeof migrateDownCore>[0]);
  clearRegistryRowCache();
}

/** The collection as the Builder creates it, not translated. */
async function createPosts(t: TestNextly, fields: Field[]): Promise<void> {
  await t.getService("collectionService").createCollection(
    {
      name: POSTS,
      label: "Post",
      fields,
    } as Parameters<CollectionService["createCollection"]>[0],
    {}
  );
}

async function versionOf(t: TestNextly): Promise<number> {
  const [row] = await run<{ version: number | string | null }>(
    t,
    `SELECT schema_version AS version FROM dynamic_collections WHERE slug = '${POSTS}'`
  );
  return Number(row?.version ?? 1);
}

/** The collection's schema dialog save of `fields`, with the moves the Builder sends. */
async function savePosts(
  t: TestNextly,
  fields: Field[],
  moves: Move[],
  /** The columns the dialog confirmed as deleted. */
  deleted: string[] = []
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "applySchemaChanges",
    { collectionName: POSTS },
    {
      fields,
      confirmed: true,
      schemaVersion: await versionOf(t),
      hints: { moves },
      eventResolutions: deleted.map(column => ({
        kind: "confirm_drop",
        eventId: `destructive_drop:${TABLE}.${column}`,
      })),
    }
  );
  clearRegistryRowCache();
}

/** Every entry's group by its slug: as the app reads it, and its structure as stored. */
async function groupsOf(
  t: TestNextly
): Promise<Record<string, { read: unknown; stored: unknown }>> {
  const { items } = await t.nextly.find({
    collection: POSTS as never,
    limit: 20,
  } as never);
  const rows = await run<{ slug: string; meta: unknown }>(
    t,
    `SELECT slug, meta FROM ${TABLE}`
  );
  return Object.fromEntries(
    rows.map(({ slug, meta }) => [
      slug,
      {
        read: (items as Record<string, unknown>[]).find(i => i.slug === slug)
          ?.meta,
        stored: typeof meta === "string" ? (JSON.parse(meta) as unknown) : meta,
      },
    ])
  );
}

/** Every value held in a group as read, at any level, that is not null. */
function valuesIn(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  return typeof value === "object"
    ? Object.values(value).flatMap(valuesIn)
    : [value];
}

const meta = (more: Field[] = [], inside: Field[] = []) =>
  group("meta", [
    text("note"),
    number("keep"),
    group("inner", [text("hint"), ...inside]),
    ...more,
  ]);
const views = number("views");

describe.each(getConfiguredTestDialects())(
  "a field move rolled back on a collection whose group keeps text (%s)",
  dialect => {
    it.each<{ way: string; before: Field[]; after: Field[]; move: Move }>([
      {
        way: "into the group",
        before: [views, meta()],
        after: [meta([views])],
        move: { from: ["views"], to: ["meta", "views"] },
      },
      {
        way: "into a group inside it",
        before: [views, meta()],
        after: [meta([], [views])],
        move: { from: ["views"], to: ["meta", "inner", "views"] },
      },
      {
        way: "into it from another group",
        before: [group("stats", [views, number("other")]), meta()],
        after: [group("stats", [number("other")]), meta([views])],
        move: { from: ["stats", "views"], to: ["meta", "views"] },
      },
    ])(
      "$way: every entry's text still shows",
      async ({ before, after, move }) => {
        const t = await boot(dialect);
        await createPosts(t, before);
        for (const [slug, held] of Object.entries(HELD)) {
          await t.nextly.create({
            collection: POSTS as never,
            data: {
              title: slug,
              slug,
              ...(move.from.length === 1
                ? { views: 7 }
                : { stats: { views: 7, other: 1 } }),
              ...(held === undefined ? {} : { meta: held }),
            } as never,
          });
        }
        const start = await groupsOf(t);
        // The case this is about: text alone leaves the stored structure with nothing of its own.
        expect(start.text.read).toMatchObject({ note: "Hello" });
        expect(start.text.stored).toEqual({});
        expect(start["text-inside"]).toMatchObject({
          read: { inner: { hint: "Deep" } },
        });

        await savePosts(t, after, [move]);
        expect((await groupsOf(t)).text.read).toMatchObject({ note: "Hello" });

        await migrateDown(t);

        const { nothing, ...held } = await groupsOf(t);
        const { nothing: _, ...heldAtStart } = start;
        expect(
          Object.fromEntries(
            Object.entries(held).map(([slug, g]) => [slug, g.read])
          )
        ).toMatchObject(
          Object.fromEntries(
            Object.entries(heldAtStart).map(([slug, g]) => [slug, g.read])
          )
        );
        // An entry with no group value is left an empty one, holding no value of any field.
        expect(valuesIn(nothing.read)).toEqual([]);
      }
    );

    it("rolls back with the save after it, which deleted the group and its text", async () => {
      const t = await boot(dialect);
      const other = number("other");
      await createPosts(t, [other, views, meta()]);
      await t.nextly.create({
        collection: POSTS as never,
        data: {
          title: "One",
          slug: "one",
          views: 7,
          meta: { note: "Hello" },
        } as never,
      });
      await savePosts(
        t,
        [other, meta([views])],
        [{ from: ["views"], to: ["meta", "views"] }]
      );
      await savePosts(t, [other], [], ["meta"]);

      await migrateDown(t, 2);

      const columns = Object.keys(
        (await run<Record<string, unknown>>(t, `SELECT * FROM ${TABLE}`))[0]
      );
      expect(columns).toEqual(expect.arrayContaining(["views", "meta"]));
    });
  }
);
