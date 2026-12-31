/**
 * Media held in a group or a repeater beside text counts as used, on every
 * dialect.
 *
 * Such a container is stored in two parts: its rows, order and shared values
 * (an image among them) on the document's own row, and its text on each
 * language's translation row, keyed by row id. The usage record reads both, so
 * the Unused view, `isInUse` and Replace answer for either.
 *
 * Three languages, so a use found only through the default one does not pass
 * for a use found in each.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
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
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { PNG_1X1 } from "../../../services/upload-validation/__tests__/format-fixtures";
import { getMediaStorage } from "../../../storage/storage";
import { MEDIA_USAGE_RECORDED_KEY } from "../usage/media-usage-store";
import { reindexMediaUsage } from "../usage/reindex-usage";

// Written for per-language storage, as every installation now runs it.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;

/** The mark a record built before it held these uses was given. */
const EARLIER_MARK = "media.usage.recorded:3";

const photo = (name: string) => upload({ name, relationTo: "media" });

/** A rich-text value showing one image, by its address. */
const imageText = (url: string): Doc => ({
  root: {
    type: "root",
    version: 1,
    children: [{ type: "image", version: 1, src: url, altText: "" }],
  },
});

const FIELDS = [
  text({ name: "title" }),
  group({
    name: "card",
    fields: [
      text({ name: "heading" }),
      photo("image"),
      // A block document, which lists the items it uses.
      json({ name: "layout" }),
    ],
  }),
  repeater({
    name: "slides",
    fields: [
      text({ name: "heading" }),
      photo("image"),
      richText({ name: "body" }),
      repeater({
        name: "points",
        fields: [text({ name: "label" }), photo("icon")],
      }),
    ],
  }),
  // Field groups held in a container are stored in its value.
  group({
    name: "held",
    fields: [
      fieldGroup({ name: "one", component: "besidehero" }),
      fieldGroup({
        name: "several",
        components: ["besidehero", "besidequote"],
        repeatable: true,
      }),
    ],
  }),
  // One placed directly is a row of its own, with containers of its own.
  fieldGroup({ name: "hero", component: "besidehero" }),
  // One that keeps its own text per language.
  fieldGroup({ name: "local", component: "besidelocal" }),
];

const FIELD_GROUPS = [
  defineFieldGroup({
    slug: "besidelocal",
    localized: true,
    fields: [
      photo("image"),
      repeater({
        name: "slides",
        fields: [richText({ name: "body" }), photo("image")],
      }),
    ],
  }),
  defineFieldGroup({
    slug: "besidehero",
    fields: [
      text({ name: "heading" }),
      photo("image"),
      repeater({
        name: "slides",
        fields: [text({ name: "heading" }), photo("image")],
      }),
    ],
  }),
  defineFieldGroup({
    slug: "besidequote",
    fields: [richText({ name: "words" }), photo("face")],
  }),
];

/** Each shared use `FIELDS` can make: its recorded path, and data making it. */
const SHARED: Array<[path: string, data: (id: string) => Doc]> = [
  ["card.image", id => ({ card: { heading: "Hi", image: id } })],
  [
    "card.layout",
    id => ({
      card: {
        heading: "Hi",
        layout: {
          formatVersion: 1,
          kind: "page",
          nodes: [],
          assets: { mediaIds: [id] },
        },
      },
    }),
  ],
  ["slides.image", id => ({ slides: [{ heading: "Hi", image: id }] })],
  [
    "slides.points.icon",
    id => ({ slides: [{ heading: "Hi", points: [{ label: "A", icon: id }] }] }),
  ],
  ["held.one.image", id => ({ held: { one: { heading: "Hi", image: id } } })],
  [
    "held.one.slides.image",
    id => ({ held: { one: { slides: [{ heading: "Hi", image: id }] } } }),
  ],
  [
    "held.several.face",
    id => ({
      held: { several: [{ _componentType: "besidequote", face: id }] },
    }),
  ],
  [
    "hero.slides.image",
    id => ({ hero: { heading: "Hi", slides: [{ heading: "Hi", image: id }] } }),
  ],
  ["local.image", id => ({ local: { image: id } })],
  ["local.slides.image", id => ({ local: { slides: [{ image: id }] } })],
];

/** Each translated text that can show an image by its address. */
const TEXTS: Array<[path: string, data: (url: string) => Doc]> = [
  ["slides.body", url => ({ slides: [{ body: imageText(url) }] })],
  [
    "held.several.words",
    url => ({
      held: {
        several: [{ _componentType: "besidequote", words: imageText(url) }],
      },
    }),
  ],
];

describe.each(getConfiguredTestDialects())(
  "media beside text in a group or a repeater (%s)",
  (dialect: TestDialect) => {
    describe.each([
      ["one language", undefined],
      ["three languages", ["en", "es", "fr"]],
    ] as const)("on a site with %s", (_name, locales) => {
      let t: TestNextly;

      beforeAll(async () => {
        const translated = locales === undefined ? {} : { localized: true };
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          ...(locales === undefined
            ? {}
            : {
                localization: {
                  locales: [...locales],
                  defaultLocale: "en",
                  fallback: false,
                },
              }),
          fieldGroups: FIELD_GROUPS,
          collections: [
            defineCollection({
              slug: "besideposts",
              ...translated,
              fields: FIELDS,
            }),
            defineCollection({
              slug: "besidedrafts",
              ...translated,
              status: true,
              versions: { drafts: true },
              fields: FIELDS,
            }),
          ],
          singles: [
            defineSingle({ slug: "besidesite", ...translated, fields: FIELDS }),
          ],
        });
        await t.getService("metaService").set(MEDIA_USAGE_RECORDED_KEY, {
          rebuiltAt: new Date().toISOString(),
        });
      }, 120_000);

      afterAll(async () => {
        await t?.destroy();
      });

      const media = () => t.getService("mediaService");

      async function item(): Promise<{ id: string; url: string }> {
        const id = randomUUID();
        const url = `/uploads/2026/12/beside-${id.slice(0, 8)}.png`;
        await t.adapter.insert("media", {
          id,
          filename: url.slice("/uploads/".length),
          originalFilename: "beside.png",
          mimeType: "image/png",
          size: 1,
          url,
          uploadedAt: new Date(),
          updatedAt: new Date(),
        });
        return { id, url };
      }

      async function createPost(
        data: Doc,
        locale?: string,
        collectionName = "besideposts"
      ): Promise<string> {
        const created = await t
          .getService("collectionsHandler")
          .createEntry(
            { collectionName, overrideAccess: true, locale },
            { title: "Post", ...data }
          );
        const id = (created.data as { id?: unknown } | undefined)?.id;
        if (typeof id !== "string") {
          throw new Error(`no id from create: ${JSON.stringify(created)}`);
        }
        return id;
      }

      async function save(
        entryId: string,
        data: Doc,
        locale?: string,
        collectionName = "besideposts"
      ): Promise<void> {
        const saved = await t
          .getService("collectionsHandler")
          .updateEntry(
            { collectionName, entryId, overrideAccess: true, locale },
            { ...data, _overwrite: true }
          );
        expect(saved).toMatchObject({ success: true });
      }

      /** The id its first slide was saved under. */
      async function slideId(entryId: string): Promise<string> {
        const read = (await t.nextly.findByID({
          collection: "besideposts",
          id: entryId,
        } as never)) as { slides: Array<{ id: string }> };
        return read.slides[0].id;
      }

      /** Each use the record holds of one item, as `path@language`. */
      async function usesOf(mediaId: string): Promise<string[]> {
        const rows = await t.adapter.select<Doc>(MEDIA_USAGE_TABLE, {
          where: { and: [{ column: "mediaId", op: "=", value: mediaId }] },
        });
        return rows
          .map(
            row =>
              `${String(row.fieldPath ?? row.field_path)}@${String(row.locale)}`
          )
          .sort();
      }

      const reindex = () =>
        reindexMediaUsage({
          adapter: t.adapter,
          heldLanguages: async () => [],
          collections: {
            slugs: async () => ["besideposts"],
            rebuild: (slug, heldLanguages) =>
              t
                .getService("collectionService")
                .rebuildMediaUsage(slug, heldLanguages),
          },
          singles: {
            slugs: async () => ["besidesite"],
            rebuild: (slug, heldLanguages) =>
              t
                .getService("singleEntryService")
                .rebuildMediaUsage(slug, heldLanguages),
          },
          meta: t.getService("metaService"),
        });

      it.each(SHARED)("records an entry's %s, once", async (path, data) => {
        const used = await item();
        const free = await item();

        await createPost(data(used.id));

        // Every language shares the image, so it is one use, of no language.
        expect.soft(await usesOf(used.id)).toEqual([`${path}@`]);
        expect.soft(await media().isInUse(used.id)).toBe(true);
        const unused = await media().listMedia(
          { view: "unused", limit: 100 },
          {}
        );
        const ids = unused.data.map(found => found.id);
        expect.soft(ids).not.toContain(used.id);
        // POSITIVE CONTROL: an item nothing uses is listed.
        expect(ids).toContain(free.id);
      });

      it.each(SHARED)("records a Single's %s, once", async (path, data) => {
        const used = await item();

        await t.nextly.updateSingle({
          slug: "besidesite",
          data: { title: "Site", ...data(used.id), _overwrite: true },
        } as never);

        expect(await usesOf(used.id)).toEqual([`${path}@`]);
      });

      it.each(TEXTS)(
        "records an image shown by the text at %s",
        async (path, data) => {
          const shown = await item();

          await createPost(data(shown.url));

          expect(await usesOf(shown.id)).toEqual([`${path}@en`]);
        }
      );

      it("asks for a rebuild of a record marked under the earlier format, which then holds these uses", async () => {
        const used = await item();
        const shown = await item();
        const free = await item();
        await createPost({
          slides: [
            { heading: "Hi", image: used.id, body: imageText(shown.url) },
          ],
        });
        // The record as an earlier release kept it, marked complete as it was.
        const meta = t.getService("metaService");
        const mark = { rebuiltAt: new Date().toISOString() };
        await t.adapter.delete(MEDIA_USAGE_TABLE, {
          and: [{ column: "id", op: "IS NOT NULL" }],
        });
        await meta.delete(MEDIA_USAGE_RECORDED_KEY);
        await meta.set(EARLIER_MARK, mark);
        const unused = () =>
          media().listMedia({ view: "unused", limit: 100 }, {});
        try {
          expect((await unused()).usageRecorded).toBe(false);
          for (const { id } of [used, shown, free]) {
            expect(await media().isInUse(id)).toBe(true);
          }

          await reindex();

          const listed = await unused();
          expect(listed.usageRecorded).toBe(true);
          const ids = listed.data.map(found => found.id);
          expect(ids).toContain(free.id);
          expect(ids).not.toContain(used.id);
          expect(ids).not.toContain(shown.id);
          expect(await usesOf(used.id)).toEqual(["slides.image@"]);
          expect(await usesOf(shown.id)).toEqual(["slides.body@en"]);
          expect(await media().isInUse(free.id)).toBe(false);
        } finally {
          await meta.delete(EARLIER_MARK);
          await meta.set(MEDIA_USAGE_RECORDED_KEY, mark);
        }
      });

      it("records a held draft's uses once it is published", async () => {
        const used = await item();
        const shown = await item();
        const id = await createPost(
          { status: "published", slides: [{ heading: "Live" }] },
          undefined,
          "besidedrafts"
        );

        await save(
          id,
          { slides: [{ image: used.id, body: imageText(shown.url) }] },
          undefined,
          "besidedrafts"
        );
        expect(await usesOf(used.id)).toEqual([]);

        await save(id, { status: "published" }, undefined, "besidedrafts");
        expect(await usesOf(used.id)).toEqual(["slides.image@"]);
        expect(await usesOf(shown.id)).toEqual(["slides.body@en"]);
      });

      it("keeps a replaced image's old file while the text of a repeater's row shows it", async () => {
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
          if (shown) {
            await createPost({
              slides: [{ body: imageText(String(before.url)) }],
            });
          }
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

      it("forgets what a removed row used", async () => {
        const kept = await item();
        const removed = await item();
        const shown = await item();
        const id = await createPost({
          slides: [
            { image: removed.id, body: imageText(shown.url) },
            { image: kept.id },
          ],
        });
        const read = (await t.nextly.findByID({
          collection: "besideposts",
          id,
        } as never)) as { slides: Array<{ id: string }> };

        await save(id, {
          slides: [{ id: read.slides[1].id, image: kept.id }],
        });

        expect(await usesOf(kept.id)).toEqual(["slides.image@"]);
        for (const gone of [removed, shown]) {
          expect(await usesOf(gone.id)).toEqual([]);
          expect(await media().isInUse(gone.id)).toBe(false);
        }
      });

      it.skipIf(locales === undefined)(
        "keeps each language's shown image under that language, and forgets every one with the row",
        async () => {
          const shared = await item();
          const english = await item();
          const french = await item();
          const id = await createPost(
            { slides: [{ image: shared.id, body: imageText(english.url) }] },
            "en"
          );
          const row = { id: await slideId(id), image: shared.id };
          await save(
            id,
            { slides: [{ ...row, body: imageText(french.url) }] },
            "fr"
          );

          expect(await usesOf(shared.id)).toEqual(["slides.image@"]);
          expect(await usesOf(english.id)).toEqual(["slides.body@en"]);
          expect(await usesOf(french.id)).toEqual(["slides.body@fr"]);

          // Removed in a language that shows neither: the rows are every
          // language's.
          await save(id, { slides: [] }, "es");

          for (const gone of [shared, english, french]) {
            expect(await usesOf(gone.id)).toEqual([]);
            expect(await media().isInUse(gone.id)).toBe(false);
          }
        }
      );
    });
  }
);
