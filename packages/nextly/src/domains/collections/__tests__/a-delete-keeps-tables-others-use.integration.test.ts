/**
 * A change takes only the tables nothing else uses, on every dialect.
 *
 * A collection stores in more than its own table: its translations table, named after its own, and
 * a table of links for each many-to-many field. Either name can be another's. An author can give
 * two fields one link table, and a collection can keep a table of its own under the name another's
 * translations table would have. Two fields of one name that point at each other share a link table
 * without anyone naming it: they are the two sides of one relation.
 *
 * So deleting a collection or a Single, removing a field, and pointing one elsewhere each leave a
 * table something else still uses, with every row in it, and take it with the last that does.
 *
 * Links are read through the Direct API from the side that stays: a table that stands and is no
 * longer read would be no use to the site. The cases that share a name by hand make the second
 * field with a table of its own and then rename that table wherever it is recorded, as a site from
 * before such a save was refused holds it.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { seedBuilderCollection } from "../../../plugins/__tests__/seed-builder-entity";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { DynamicCollectionService } from "../../dynamic-collections/services/dynamic-collection-service";
import { readReferencingTables } from "../../schema/pipeline/live-table-facts";

/** What the request's reader may read; everything unless a test says otherwise. */
const readable = vi.hoisted(() => ({
  slugs: {} as { collection?: string[]; single?: string[] },
}));
vi.mock(
  "../../../dispatcher/helpers/readable-field-owners",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../../dispatcher/helpers/readable-field-owners")
    >()),
    readableOwners: () => Promise.resolve(readable.slugs),
  })
);

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

const TAGS = "lt_tags";
const POSTS = "lt_posts";
const PAGES = "lt_pages";
const OTHER = "lt_other";
/** A link table an author named. */
const NAMED = "lt_named_links";
/** Another one, for a field that is then given NAMED behind the Builder. */
const OWN = "lt_own_links";
/** The link table `links` gets in POSTS pointing at TAGS, and in TAGS pointing at POSTS. */
const PAIRED = `dc_${POSTS}_dc_${TAGS}_links`;

type Field = Record<string, unknown> & { name: string };

const BODY: Field = { name: "body", label: "Body", type: "text" };

/** A many-to-many as the Builder sends one, its link table named where `table` is given. */
const linksTo = (target: string, name = "links", table?: string): Field => ({
  name,
  label: name,
  type: "relationship",
  options: {
    target,
    relationType: "manyToMany",
    ...(table === undefined ? {} : { junctionTable: table }),
  },
});

describeEachDialect("a change leaves a table others use", dialect => {
  let t: TestNextly;
  let basePath: string;

  const q = (name: string) =>
    dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
  const query = <T>(statement: string): Promise<T[]> =>
    (
      t.adapter as unknown as {
        executeQuery<R>(sql: string): Promise<R[]>;
      }
    ).executeQuery<T>(statement);

  /** How many rows `table` holds, or null where it does not stand. */
  async function rowsIn(table: string): Promise<number | null> {
    if (!(await t.adapter.tableExists(table))) return null;
    const [row] = await query<{ n: unknown }>(
      `SELECT COUNT(*) AS n FROM ${q(table)}`
    );
    return Number(row?.n);
  }

  const collections = (
    method: string,
    params: Record<string, string>,
    body?: unknown
  ) => dispatchCollections({} as ServiceContainer, method, params, body);

  const make = (
    name: string,
    fields: readonly Field[],
    settings: Record<string, unknown> = {}
  ) =>
    collections(
      "createCollection",
      {},
      { name, label: name, fields, ...settings }
    );

  /** The Builder's save of a collection's fields, its review confirmed. */
  async function save(
    collectionName: string,
    fields: readonly Field[]
  ): Promise<void> {
    const [row] = await query<{ v: unknown }>(
      `SELECT ${q("schema_version")} AS v FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${collectionName}'`
    );
    await collections(
      "applySchemaChanges",
      { collectionName },
      {
        fields,
        confirmed: true,
        schemaVersion: Number(row?.v ?? 1),
        resolutions: { links: { action: "confirm_drop" } },
      }
    );
  }

  /** Deletes collections in one request and gives the answer's `item`. */
  async function remove(
    first: string,
    ...together: string[]
  ): Promise<Record<string, unknown>> {
    const answer = (await collections("deleteCollection", {
      collectionName: first,
      ...(together.length === 0 ? {} : { together: together.join(",") }),
    })) as Response;
    return ((await answer.json()) as { item: Record<string, unknown> }).item;
  }

  /**
   * Gives an entity made with its links in OWN another table instead, NAMED unless said, as a site from before such
   * a save was refused has it. Everything that records the field says so: the registry, the
   * definition file and the migrations' snapshots, which a save and a delete are worked out from.
   */
  async function shareNamed(
    registry: "dynamic_collections" | "dynamic_singles",
    slug: string,
    table = NAMED
  ): Promise<void> {
    await recordAs(registry, slug, text => text.replaceAll(OWN, table));
    await query(`DROP TABLE ${q(OWN)}`);
  }

  /** Changes what records an entity's fields, as text, and leaves the database's tables alone. */
  async function recordAs(
    registry: "dynamic_collections" | "dynamic_singles",
    slug: string,
    change: (text: string) => string
  ): Promise<void> {
    const [row] = await query<{ fields: unknown }>(
      `SELECT ${q("fields")} AS fields FROM ${q(registry)} WHERE ${q("slug")} = '${slug}'`
    );
    const stored =
      typeof row?.fields === "string"
        ? row.fields
        : JSON.stringify(row?.fields);
    expect(change(stored)).not.toBe(stored);
    await t.adapter.update(
      registry,
      { fields: JSON.parse(change(stored)) as unknown },
      { and: [{ column: "slug", op: "=", value: slug }] }
    );
    const snapshots = join(basePath, DB.migrationsDir, "meta");
    for (const path of [
      join(basePath, DB.uiSchemaFile),
      ...(await readdir(snapshots)).map(name => join(snapshots, name)),
    ]) {
      await writeFile(path, change(await readFile(path, "utf-8")));
    }
    clearRegistryRowCache();
  }

  /** PAGES, its field `links` keeping its links where POSTS keeps its own. */
  async function makePagesSharing(): Promise<void> {
    await make(PAGES, [BODY, linksTo(TAGS, "links", OWN)]);
    await shareNamed("dynamic_collections", PAGES);
  }

  /** The statements of the newest migration file, which a deploy runs as they stand. */
  async function newestFile(): Promise<string> {
    const folder = join(basePath, DB.migrationsDir);
    const newest = (await readdir(folder))
      .filter(name => name.endsWith(".sql"))
      .sort()
      .at(-1);
    return readFile(join(folder, newest ?? ""), "utf-8");
  }

  /** The names of the fields the registry records for a collection. */
  async function fieldsOf(slug: string): Promise<string[]> {
    const [row] = await query<{ fields: unknown }>(
      `SELECT ${q("fields")} AS fields FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${slug}'`
    );
    const fields: unknown =
      typeof row?.fields === "string" ? JSON.parse(row.fields) : row?.fields;
    return (fields as Field[]).map(field => field.name);
  }

  const created = async (
    collection: string,
    data: Record<string, unknown>
  ): Promise<string> =>
    String((await t.nextly.create({ collection, data })).item.id);

  /** The entries an entry's `links` names, read as a site reads them. */
  async function linked(collection: string, id: string): Promise<string[]> {
    const entry = (await t.nextly.findByID({ collection, id, depth: 0 })) as {
      links?: unknown;
    } | null;
    const links = entry?.links;
    if (!Array.isArray(links)) return [`not a list: ${JSON.stringify(links)}`];
    return links
      .map(link =>
        typeof link === "string" ? link : String((link as { id: unknown }).id)
      )
      .sort();
  }

  /** What a save or a delete was refused with: each error's code, or the refusal's own. */
  async function refusedWith(change: Promise<unknown>): Promise<unknown> {
    const error: unknown = await change.then(
      () => undefined,
      (reason: unknown) => reason
    );
    if (!NextlyError.is(error)) return error ?? "not refused";
    const { errors } = (error.publicData ?? {}) as {
      errors?: { code?: string }[];
    };
    return errors?.map(({ code }) => code) ?? [error.code];
  }

  /** What a save was refused with, in the words the person saving is given. */
  async function refusalWords(change: Promise<unknown>): Promise<string> {
    const error: unknown = await change.then(
      () => undefined,
      (reason: unknown) => reason
    );
    const { errors } = (
      NextlyError.is(error) ? (error.publicData ?? {}) : {}
    ) as { errors?: { message?: string }[] };
    return (errors ?? []).map(({ message }) => message ?? "").join(" ");
  }

  beforeEach(async () => {
    basePath = await mkdtemp(join(tmpdir(), "nextly-tables-others-use-"));
    vi.stubEnv("NODE_ENV", "development");
    t = await createTestNextly({
      dialect,
      basePath,
      db: DB,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
  }, 180_000);

  afterEach(async () => {
    await t?.destroy();
    readable.slugs = {};
    vi.unstubAllEnvs();
    await rm(basePath, { recursive: true, force: true });
  }, 60_000);

  describe("a link table two fields name", () => {
    let post: string;
    let tag: string;

    /** POSTS keeps its links in NAMED, and has one. */
    beforeEach(async () => {
      await make(TAGS, [BODY]);
      await make(POSTS, [BODY, linksTo(TAGS, "links", NAMED)]);
      tag = await created(TAGS, { title: "News", body: "n" });
      post = await created(POSTS, { title: "Hello", links: [tag] });
      expect(await linked(POSTS, post)).toEqual([tag]);
    }, 120_000);

    async function expectPostsWhole() {
      expect(await rowsIn(NAMED)).toBe(1);
      expect(await linked(POSTS, post)).toEqual([tag]);
    }

    it("stays with its links when the other collection naming it is deleted, and the answer says so", async () => {
      await makePagesSharing();

      const item = await remove(PAGES);

      expect(await rowsIn(`dc_${PAGES}`)).toBeNull();
      await expectPostsWhole();
      expect(item).toMatchObject({
        tablesLeft: [
          {
            table: NAMED,
            usedBy: { kind: "collection", slug: POSTS, field: "links" },
          },
        ],
      });
    }, 120_000);

    it("stays with its links when the other collection's field is removed", async () => {
      await makePagesSharing();

      await save(PAGES, [BODY]);

      // The save did take the field away.
      expect(await fieldsOf(PAGES)).toEqual(["body"]);
      await expectPostsWhole();
    }, 120_000);

    it("stays with its links when a Single naming it is deleted", async () => {
      const slug = "lt_home";
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug,
          label: "Home",
          fields: [BODY, linksTo(TAGS, "links", OWN)],
        }
      );
      await shareNamed("dynamic_singles", slug);

      const answer = (await dispatchSingles(
        "deleteSingle",
        { slug },
        {}
      )) as Response;

      expect(await rowsIn(`single_${slug}`)).toBeNull();
      await expectPostsWhole();
      expect(await newestFile()).not.toContain(NAMED);
      expect(await answer.json()).toMatchObject({
        tablesLeft: [
          {
            table: NAMED,
            usedBy: { kind: "collection", slug: POSTS, field: "links" },
          },
        ],
      });
    }, 120_000);

    it("goes when both collections naming it are deleted together", async () => {
      await makePagesSharing();

      await remove(PAGES, POSTS);

      expect(await rowsIn(NAMED)).toBeNull();
      expect(await rowsIn(`dc_${POSTS}`)).toBeNull();
    }, 120_000);

    it("is refused to a second field on a save, which changes nothing", async () => {
      await make(PAGES, [BODY]);

      expect(
        await refusedWith(save(PAGES, [BODY, linksTo(TAGS, "links", NAMED)]))
      ).toEqual(["JUNCTION_TABLE_SHARED"]);

      await expectPostsWhole();
    }, 120_000);

    it("names who uses it only to someone who may read that", async () => {
      await make(PAGES, [BODY]);
      const second = () => save(PAGES, [BODY, linksTo(TAGS, "links", NAMED)]);

      expect(await refusalWords(second())).toContain(
        `which the field "links" of the collection "${POSTS}" already uses`
      );

      // The same save by someone whose own lists hide POSTS.
      readable.slugs = { collection: [TAGS, PAGES], single: [] };
      const hidden = await refusalWords(second());
      expect(hidden).toContain("which something you can't see already uses");
      expect(hidden).not.toContain(POSTS);
    }, 120_000);

    it("is refused to a new collection's field, which is not made", async () => {
      expect(
        await refusedWith(make(PAGES, [BODY, linksTo(TAGS, "links", NAMED)]))
      ).toEqual(["JUNCTION_TABLE_SHARED"]);

      expect(await rowsIn(`dc_${PAGES}`)).toBeNull();
      await expectPostsWhole();
    }, 120_000);

    it("is refused to a field pointing back under another name", async () => {
      // The same two collections and the same two columns, but not two sides of one field.
      expect(
        await refusedWith(save(TAGS, [BODY, linksTo(POSTS, "others", NAMED)]))
      ).toEqual(["JUNCTION_TABLE_SHARED"]);

      await expectPostsWhole();
    }, 120_000);

    it("does not stop a save that leaves a field already sharing it as it is", async () => {
      await makePagesSharing();

      await save(PAGES, [
        BODY,
        linksTo(TAGS, "links", NAMED),
        { name: "summary", label: "Summary", type: "text" },
      ]);

      await expectPostsWhole();
    }, 120_000);
  });

  describe("the link table of two fields that point at each other", () => {
    let post: string;
    let other: string;
    let tag: string;

    /** One link made from each side: POSTS's first entry to the tag, and the tag to the second. */
    beforeEach(async () => {
      await make(TAGS, [BODY]);
      await make(OTHER, [BODY]);
      await make(POSTS, [BODY, linksTo(TAGS)]);
      await save(TAGS, [BODY, linksTo(POSTS)]);
      tag = await created(TAGS, { title: "News" });
      post = await created(POSTS, { title: "Hello", links: [tag] });
      other = await created(POSTS, { title: "Second" });
      await t.nextly.update({
        collection: TAGS,
        id: tag,
        data: { links: [post, other], _overwrite: true },
      });
    }, 120_000);

    it("is one table read from both sides", async () => {
      expect(await rowsIn(PAIRED)).toBe(2);
      expect(await linked(TAGS, tag)).toEqual([post, other].sort());
      expect(await linked(POSTS, post)).toEqual([tag]);
      expect(await linked(POSTS, other)).toEqual([tag]);
    }, 120_000);

    it("is not named in the file that adds the second side, whose way back would drop it", async () => {
      // The newest file is the one of TAGS's save, above.
      const file = await newestFile();
      expect(file).toContain("lt_tags");
      expect(file).not.toContain(PAIRED);
    }, 120_000);

    it.each([
      ["is removed", [BODY]],
      ["points at another collection", [BODY, linksTo(OTHER)]],
      [
        "becomes a field of one entry",
        [
          BODY,
          {
            name: "links",
            label: "links",
            type: "relationship",
            options: { target: TAGS, relationType: "manyToOne" },
          },
        ],
      ],
      [
        "becomes a text field",
        [BODY, { name: "links", label: "links", type: "text" }],
      ],
    ])(
      "stays with every link when one side %s, and goes when the last does",
      async (_change, fields) => {
        await save(POSTS, fields);

        expect(await rowsIn(PAIRED)).toBe(2);
        expect(await linked(TAGS, tag)).toEqual([post, other].sort());

        await save(TAGS, [BODY]);

        expect(await rowsIn(PAIRED)).toBeNull();
      },
      120_000
    );

    it("holds no links of a side that now points elsewhere", async () => {
      await save(POSTS, [BODY, linksTo(OTHER)]);

      expect(await linked(POSTS, post)).toEqual([]);
    }, 120_000);

    it("says whose links a refused rename would have taken", async () => {
      expect(
        await refusalWords(save(POSTS, [BODY, linksTo(TAGS, "labels")]))
      ).toContain(`the field "links" of the collection "${TAGS}" keeps links`);
    }, 120_000);

    it.each([
      ["a new name", linksTo(TAGS, "labels")],
      ["a table of its own", linksTo(TAGS, "links", NAMED)],
    ])(
      "refuses one side %s, which would take the table from the other",
      async (_change, field) => {
        expect(await refusedWith(save(POSTS, [BODY, field]))).toEqual([
          "JUNCTION_TABLE_IN_USE",
        ]);

        expect(await linked(TAGS, tag)).toEqual([post, other].sort());
        expect(await linked(POSTS, post)).toEqual([tag]);
      },
      120_000
    );

    it("tells a side renamed on a table named by hand to keep its name, not to take another", async () => {
      await save(POSTS, [BODY]);
      await save(TAGS, [BODY]);
      await save(POSTS, [BODY, linksTo(TAGS, "links", NAMED)]);
      await save(TAGS, [BODY, linksTo(POSTS, "links", NAMED)]);

      const words = await refusalWords(
        save(POSTS, [BODY, linksTo(TAGS, "labels", NAMED)])
      );

      expect(words).toContain("Keep its old name");
      expect(words).not.toContain("another name");
    }, 120_000);

    it("goes when both collections are deleted together", async () => {
      await remove(POSTS, TAGS);

      expect(await rowsIn(PAIRED)).toBeNull();
    }, 120_000);
  });

  describe("a link table whose columns are the deleted collection's", () => {
    /** PAGES made NAMED and keeps a link in it; POSTS only names it, so it can keep none there. */
    beforeEach(async () => {
      await make(TAGS, [BODY]);
      await make(PAGES, [BODY, linksTo(TAGS, "links", NAMED)]);
      await make(POSTS, [BODY, linksTo(TAGS, "links", OWN)]);
      await shareNamed("dynamic_collections", POSTS);
      const tag = await created(TAGS, { title: "News" });
      const page = await created(PAGES, { title: "Hello", links: [tag] });
      expect(await linked(PAGES, page)).toEqual([tag]);
    }, 120_000);

    it("goes with it, and the answer says which field named it", async () => {
      const item = await remove(PAGES);

      expect(await rowsIn(`dc_${PAGES}`)).toBeNull();
      expect(await rowsIn(NAMED)).toBeNull();
      expect(item).not.toHaveProperty("tablesLeft");
      expect(item).toMatchObject({
        tablesAlsoNamed: [
          {
            table: NAMED,
            namedBy: { kind: "collection", slug: POSTS, field: "links" },
          },
        ],
      });
    }, 120_000);

    it("stops the delete before anything is removed once its columns no longer say whose it is", async () => {
      // Neither field's column, and the key into the deleted collection's table with it.
      await query(
        `ALTER TABLE ${q(NAMED)} RENAME COLUMN ${q(`${PAGES}_id`)} TO ${q("one_side")}`
      );
      const files = await readdir(join(basePath, DB.migrationsDir));

      const refused: unknown = await remove(PAGES).then(
        () => undefined,
        (error: unknown) => error
      );

      expect(NextlyError.is(refused) && refused.code).toBe("CONFLICT");
      expect(NextlyError.is(refused) && refused.publicMessage).toContain(
        `the table "${NAMED}" stays, since something else uses or names it, and it has a foreign key to "dc_${PAGES}"`
      );
      expect(await rowsIn(`dc_${PAGES}`)).toBe(1);
      expect(await rowsIn(NAMED)).toBe(1);
      expect(await readdir(join(basePath, DB.migrationsDir))).toEqual(files);
    }, 120_000);
  });

  it("leaves a collection's own table that has the name of a deleted field group's translations table", async () => {
    const slug = "lt_card";
    await dispatchComponents(
      "createComponent",
      {},
      { slug, label: "Card", fields: [BODY] }
    );
    const [group] = await query<{ name: string }>(
      `SELECT ${q("table_name")} AS name FROM ${q("dynamic_field_groups")} WHERE ${q("slug")} = '${slug}'`
    );
    const own = String(group?.name);
    await make(OTHER, [BODY]);
    await created(OTHER, { title: "Kept" });
    const taken = `${own}_locales`;
    await query(`ALTER TABLE ${q(`dc_${OTHER}`)} RENAME TO ${q(taken)}`);
    await t.adapter.update(
      "dynamic_collections",
      { table_name: taken },
      { and: [{ column: "slug", op: "=", value: OTHER }] }
    );
    clearRegistryRowCache();

    const answer = (await dispatchComponents(
      "deleteComponent",
      { slug },
      {}
    )) as Response;

    expect(await rowsIn(own)).toBeNull();
    expect(await rowsIn(taken)).toBe(1);
    expect(await answer.json()).toMatchObject({
      tablesLeft: [
        { table: taken, usedBy: { kind: "collection", slug: OTHER } },
      ],
    });
  }, 120_000);

  it("removes nothing where another comes to use a table between the decision and the removal", async () => {
    await make(POSTS, [BODY]);
    await make(OTHER, [BODY]);
    await created(POSTS, { title: "Stays" });
    const files = await readdir(join(basePath, DB.migrationsDir));
    // As another process leaves it where no schema lock holds the two apart: by the time the
    // delete holds its rows, OTHER stores in the table POSTS's translations would have.
    const { holdCollectionsIn } = DynamicCollectionService.prototype;
    vi.spyOn(
      DynamicCollectionService.prototype,
      "holdCollectionsIn"
    ).mockImplementationOnce(async function (
      this: DynamicCollectionService,
      tx,
      ...rest
    ) {
      await tx.update(
        "dynamic_collections",
        { table_name: `dc_${POSTS}_locales` },
        { and: [{ column: "slug", op: "=", value: OTHER }] }
      );
      return holdCollectionsIn.call(this, tx, ...rest);
    });

    const refused: unknown = await remove(POSTS).then(
      () => undefined,
      (error: unknown) => error
    );
    vi.restoreAllMocks();

    expect(NextlyError.is(refused) && refused.publicMessage).toBe(
      `What uses the table "dc_${POSTS}_locales" changed while "${POSTS}" was being deleted. Nothing was removed: try again.`
    );
    expect(await rowsIn(`dc_${POSTS}`)).toBe(1);
    expect(await readdir(join(basePath, DB.migrationsDir))).toEqual(files);
  }, 120_000);

  it("leaves a collection's own table that has the name of the deleted one's translations table", async () => {
    await make(POSTS, [BODY]);
    await make(OTHER, [BODY]);
    await created(OTHER, { title: "Kept" });
    // Such an address is refused today. A site from before holds one, its table named so.
    const taken = `dc_${POSTS}_locales`;
    await query(`ALTER TABLE ${q(`dc_${OTHER}`)} RENAME TO ${q(taken)}`);
    await t.adapter.update(
      "dynamic_collections",
      { table_name: taken },
      { and: [{ column: "slug", op: "=", value: OTHER }] }
    );
    clearRegistryRowCache();

    const item = await remove(POSTS);

    expect(await rowsIn(`dc_${POSTS}`)).toBeNull();
    expect(await rowsIn(taken)).toBe(1);
    expect(item).toMatchObject({
      tablesLeft: [
        { table: taken, usedBy: { kind: "collection", slug: OTHER } },
      ],
    });
  }, 120_000);

  it("deletes a collection together with the one its relationship pointed at before, whose table it still holds a key into", async () => {
    await make(TAGS, [BODY]);
    await make(OTHER, [BODY]);
    await make(POSTS, [
      BODY,
      {
        name: "about",
        label: "About",
        type: "relationship",
        options: { target: TAGS, relationType: "manyToOne" },
      },
    ]);
    const tag = await created(TAGS, { title: "News" });
    await created(POSTS, { title: "Hello", about: tag });
    // A save moves the key with the field today. One that an earlier release pointed elsewhere kept
    // its key: every record names the new target, and the database the old one.
    await recordAs("dynamic_collections", POSTS, text =>
      text.replace(
        new RegExp(`("target"\\s*:\\s*)"${TAGS}"`, "g"),
        `$1"${OTHER}"`
      )
    );
    const holdsKeyInto = (table: string) =>
      readReferencingTables(t.adapter.getDrizzle(), dialect, table);
    expect(await holdsKeyInto(`dc_${TAGS}`)).toEqual([`dc_${POSTS}`]);
    expect(await holdsKeyInto(`dc_${OTHER}`)).toEqual([]);

    // The old target named first: no stored field says that it has to wait.
    await remove(TAGS, POSTS);

    expect(await rowsIn(`dc_${TAGS}`)).toBeNull();
    expect(await rowsIn(`dc_${POSTS}`)).toBeNull();
    expect(await rowsIn(`dc_${OTHER}`)).toBe(0);
  }, 120_000);

  describe("the file a delete through the Builder writes", () => {
    /** POSTS, translated, with an entry in two languages' table. */
    async function makeTranslatedPosts(): Promise<void> {
      await make(POSTS, [{ ...BODY, localized: true }], { localized: true });
      await created(POSTS, { title: "Hello", body: "in English" });
      expect(await rowsIn(`dc_${POSTS}_locales`)).toBe(1);
    }

    it("does not name a translations table the deleted one's field named", async () => {
      await make(TAGS, [BODY]);
      await makeTranslatedPosts();
      await make(PAGES, [BODY, linksTo(TAGS, "links", OWN)]);
      await shareNamed("dynamic_collections", PAGES, `dc_${POSTS}_locales`);

      await remove(PAGES);

      const file = await newestFile();
      expect(file).toContain(`dc_${PAGES}`);
      expect(file).not.toContain(`dc_${POSTS}_locales`);
      expect(await rowsIn(`dc_${POSTS}_locales`)).toBe(1);
    }, 120_000);

    it("does not name a link table of a collection only the registry knows", async () => {
      await make(TAGS, [BODY]);
      await seedBuilderCollection(t.adapter as unknown as DrizzleAdapter, {
        slug: POSTS,
        fields: [
          BODY as Field & { type: string },
          linksTo(TAGS, "links", NAMED) as Field & { type: string },
        ],
      });
      clearRegistryRowCache();
      const tag = await created(TAGS, { title: "News" });
      const post = await created(POSTS, { title: "Hello", links: [tag] });
      await makePagesSharing();

      await remove(PAGES);

      const file = await newestFile();
      expect(file).toContain(`dc_${PAGES}`);
      expect(file).not.toContain(NAMED);
      expect(await linked(POSTS, post)).toEqual([tag]);
    }, 120_000);

    it("does not name another's own table in place of a translations table", async () => {
      await makeTranslatedPosts();
      await make(OTHER, [BODY]);
      await created(OTHER, { title: "Kept" });
      const taken = `dc_${POSTS}_locales`;
      await query(`DROP TABLE ${q(taken)}`);
      await query(`ALTER TABLE ${q(`dc_${OTHER}`)} RENAME TO ${q(taken)}`);
      await t.adapter.update(
        "dynamic_collections",
        { table_name: taken },
        { and: [{ column: "slug", op: "=", value: OTHER }] }
      );
      clearRegistryRowCache();

      await remove(POSTS);

      expect(await newestFile()).not.toContain(taken);
      expect(await rowsIn(taken)).toBe(1);
    }, 120_000);
  });
});
