/**
 * Media used by a field inside a group with no name counts as used, on every
 * dialect.
 *
 * Such a group only lays a form out: its fields are stored where it sits, on
 * the document's own row, in a named group's or a repeater's value, or on a
 * field group's row. The usage record reads them there, so the Unused view,
 * `isInUse` and Replace answer for them.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  repeater,
  richText,
  text,
  upload,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { PNG_1X1 } from "../../../services/upload-validation/__tests__/format-fixtures";
import { getMediaStorage } from "../../../storage/storage";
import { MEDIA_USAGE_RECORDED_KEY } from "../usage/media-usage-store";
import { reindexMediaUsage } from "../usage/reindex-usage";

// Written for per-language storage, as every installation now runs it.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;

/** The mark of a record built before it held the uses these tests ask for. */
const EARLIER_MARK = "media.usage.recorded:3";

/** A group with no name holding `fields`, as the Schema Builder saves one. */
const laidOut = (fields: unknown[]) =>
  ({ type: "group", label: "Layout", fields }) as unknown as ReturnType<
    typeof group
  >;

const photo = (name: string) => upload({ name, relationTo: "media" });

/** A rich-text value showing one image, by its address. */
const imageText = (url: string): Doc => ({
  root: {
    type: "root",
    version: 1,
    children: [{ type: "image", version: 1, src: url, altText: "" }],
  },
});

/** What a document lays out with no name, at each level content is stored at. */
const FIELDS = [
  text({ name: "title" }),
  laidOut([
    photo("cover"),
    richText({ name: "body" }),
    json({
      name: "settings",
      mediaReferences: (value: unknown) => {
        const id = (value as { picture?: unknown } | null)?.picture;
        return typeof id === "string" ? [{ path: "picture", mediaId: id }] : [];
      },
    }),
    // A group with no name inside another.
    laidOut([photo("deep")]),
    // A field group placed directly: its instance is a row of its own.
    fieldGroup({ name: "badge", component: "laidbadge" }),
  ]),
  group({ name: "card", fields: [laidOut([photo("picture")])] }),
  repeater({ name: "lines", fields: [laidOut([photo("picture")])] }),
  fieldGroup({ name: "hero", component: "laidhero" }),
  // A field group held in a named group is stored in that group's value.
  group({
    name: "held",
    fields: [
      fieldGroup({ name: "badge", component: "laidbadge" }),
      // Every group here has a name.
      fieldGroup({ name: "tag", component: "namedtag" }),
    ],
  }),
];

/** Each use `FIELDS` can make: its recorded path, and data making it. */
const USES: Array<[path: string, data: (id: string) => Doc]> = [
  ["cover", id => ({ cover: id })],
  ["settings.picture", id => ({ settings: { picture: id } })],
  ["deep", id => ({ deep: id })],
  ["badge.picture", id => ({ badge: { picture: id } })],
  ["card.picture", id => ({ card: { picture: id } })],
  ["lines.picture", id => ({ lines: [{ picture: id }] })],
  ["hero.image", id => ({ hero: { heading: "Hi", image: id } })],
  ["held.badge.picture", id => ({ held: { badge: { picture: id } } })],
];

/**
 * Plain objects where a group has no name: `define*` asks every field for a
 * name, and a configuration, a plugin or the Schema Builder may hold one
 * without.
 */
const COLLECTION = {
  slug: "laidposts",
  status: true,
  versions: { drafts: true },
  fields: FIELDS,
} as unknown as ReturnType<typeof defineCollection>;
const SINGLE = {
  slug: "laidsite",
  fields: FIELDS,
} as unknown as ReturnType<typeof defineSingle>;
const FIELD_GROUPS = [
  { slug: "laidbadge", fields: [laidOut([photo("picture")])] },
  { slug: "namedtag", fields: [photo("icon")] },
  {
    slug: "laidhero",
    fields: [text({ name: "heading" }), laidOut([photo("image")])],
  },
] as unknown as ReturnType<typeof defineFieldGroup>[];

describe.each(getConfiguredTestDialects())(
  "media used inside a group with no name (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        fieldGroups: FIELD_GROUPS,
        collections: [COLLECTION],
        singles: [SINGLE],
      });
      await markBuilt(MEDIA_USAGE_RECORDED_KEY);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const meta = () => t.getService("metaService");
    const media = () => t.getService("mediaService");
    const markBuilt = (key: string) =>
      meta().set(key, { rebuiltAt: new Date().toISOString() });

    async function item(): Promise<{ id: string; url: string }> {
      const id = randomUUID();
      const url = `/uploads/2026/12/laid-${id.slice(0, 8)}.png`;
      await t.adapter.insert("media", {
        id,
        filename: url.slice("/uploads/".length),
        originalFilename: "laid.png",
        mimeType: "image/png",
        size: 1,
        url,
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      return { id, url };
    }

    async function createPost(data: Doc): Promise<string> {
      const created = await t
        .getService("collectionsHandler")
        .createEntry(
          { collectionName: "laidposts", overrideAccess: true },
          { title: "Post", status: "published", ...data }
        );
      const id = (created.data as { id?: unknown } | undefined)?.id;
      if (typeof id !== "string") {
        throw new Error(`no id from create: ${JSON.stringify(created)}`);
      }
      return id;
    }

    /** The paths the record holds for one item. */
    async function pathsOf(mediaId: string): Promise<string[]> {
      const rows = await t.adapter.select<Doc>(MEDIA_USAGE_TABLE, {
        where: { and: [{ column: "mediaId", op: "=", value: mediaId }] },
      });
      return rows.map(row => String(row.fieldPath ?? row.field_path)).sort();
    }

    async function unusedIds(): Promise<{ built: unknown; ids: string[] }> {
      const listed = await media().listMedia(
        { view: "unused", limit: 100 },
        {}
      );
      return {
        built: listed.usageRecorded,
        ids: listed.data.map(found => found.id),
      };
    }

    const reindex = () =>
      reindexMediaUsage({
        adapter: t.adapter,
        heldLanguages: async () => [],
        collections: {
          slugs: async () => ["laidposts"],
          rebuild: (slug, heldLanguages) =>
            t
              .getService("collectionService")
              .rebuildMediaUsage(slug, heldLanguages),
        },
        singles: {
          slugs: async () => ["laidsite"],
          rebuild: (slug, heldLanguages) =>
            t
              .getService("singleEntryService")
              .rebuildMediaUsage(slug, heldLanguages),
        },
        meta: meta(),
      });

    it.each(USES)(
      "an entry's %s is recorded, in use, and not listed as unused",
      async (path, data) => {
        const used = await item();
        const free = await item();

        await createPost(data(used.id));

        // Soft, so a miss says which of the three readers it reaches.
        expect.soft(await pathsOf(used.id)).toEqual([path]);
        expect.soft(await media().isInUse(used.id)).toBe(true);
        const unused = await unusedIds();
        expect(unused.built).toBe(true);
        expect.soft(unused.ids).not.toContain(used.id);
        // POSITIVE CONTROL: an item nothing uses is listed, and not in use.
        expect(unused.ids).toContain(free.id);
        expect(await media().isInUse(free.id)).toBe(false);
      }
    );

    it.each(USES)("a Single's %s is recorded", async (path, data) => {
      const used = await item();

      await t.nextly.updateSingle({
        slug: "laidsite",
        data: { title: "Site", ...data(used.id), _overwrite: true },
      } as never);

      expect(await pathsOf(used.id)).toEqual([path]);
    });

    it("records a held draft's use once it is published", async () => {
      const used = await item();
      const id = await createPost({});
      const save = (data: Doc) =>
        t
          .getService("collectionsHandler")
          .updateEntry(
            { collectionName: "laidposts", entryId: id, overrideAccess: true },
            { ...data, _overwrite: true }
          );

      expect(await save({ cover: used.id })).toMatchObject({ success: true });
      expect(await pathsOf(used.id)).toEqual([]);

      expect(await save({ status: "published" })).toMatchObject({
        success: true,
      });
      expect(await pathsOf(used.id)).toEqual(["cover"]);
    });

    // Read by the schema a live read chooses for the field.
    it.each(["laidhero", "gone"])(
      "records a use in a field group held in a named group (%s)",
      async label => {
        const used = await item();

        await createPost({
          held: { tag: { _componentType: label, icon: used.id } },
        });

        expect(await pathsOf(used.id)).toEqual(["held.tag.icon"]);
        expect(await media().isInUse(used.id)).toBe(true);
      }
    );

    it("keeps a replaced image's old file while rich text there still shows it", async () => {
      const oldFileKept = async (shown: boolean): Promise<boolean> => {
        const uploaded = await t.nextly.media.upload({
          file: {
            data: PNG_1X1,
            name: "shown.png",
            mimetype: "image/png",
            size: PNG_1X1.length,
          },
        });
        const [before] = await t.adapter.select<Doc>("media", {
          where: { and: [{ column: "id", op: "=", value: uploaded.id }] },
        });
        if (shown) await createPost({ body: imageText(String(before.url)) });
        await media().replaceFile(
          uploaded.id,
          {
            buffer: PNG_1X1,
            filename: "after.png",
            mimeType: "image/png",
            size: PNG_1X1.length,
          },
          {}
        );
        return getMediaStorage().exists(String(before.filename), "media");
      };

      expect(await oldFileKept(true)).toBe(true);
      // POSITIVE CONTROL: with nothing showing it, the old file goes.
      expect(await oldFileKept(false)).toBe(false);
    });

    it("trusts no record built before these uses were in it, until it is rebuilt", async () => {
      const used = await item();
      const free = await item();
      await createPost({ cover: used.id });
      // As a site upgrading brings it: the use missing, and the record marked
      // complete under the earlier format.
      await t.adapter.delete(MEDIA_USAGE_TABLE, {
        and: [{ column: "mediaId", op: "=", value: used.id }],
      });
      await meta().delete(MEDIA_USAGE_RECORDED_KEY);
      await markBuilt(EARLIER_MARK);
      try {
        expect((await unusedIds()).built).toBe(false);
        expect(await media().isInUse(used.id)).toBe(true);
        expect(await media().isInUse(free.id)).toBe(true);

        await reindex();

        const unused = await unusedIds();
        expect(unused.built).toBe(true);
        expect(unused.ids).toContain(free.id);
        expect(unused.ids).not.toContain(used.id);
        expect(await media().isInUse(used.id)).toBe(true);
        expect(await media().isInUse(free.id)).toBe(false);
      } finally {
        await meta().delete(EARLIER_MARK);
        await markBuilt(MEDIA_USAGE_RECORDED_KEY);
      }
    });
  }
);
