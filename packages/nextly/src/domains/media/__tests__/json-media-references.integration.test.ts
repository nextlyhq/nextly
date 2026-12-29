/**
 * A `json` field that names media items by id, and says so with
 * `mediaReferences`: the record of where each item is used lists the
 * document, at a save and at a rebuild of the record alike, so the media
 * library shows it under the item's "Used in" and asks before the item is
 * deleted.
 *
 * What separates a correct record from the broken one: a bare id in a JSON
 * value is no reference unless its field declares it, so the control field
 * holding the same id beside it is listed nowhere.
 *
 * @module domains/media/__tests__/json-media-references.integration.test
 */
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, json, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { listMediaUsagePage } from "../usage/media-usage-store";

// Written for per-language storage, as every installation now runs it.
perLanguageStorageSuite();

/** A choice list naming its pictures by media id, as a form's fields do. */
type Choices = { options: { value: string; image?: string }[] }[];

const choicesCollection = () =>
  defineCollection({
    slug: "surveys",
    fields: [
      text({ name: "title" }),
      json({
        name: "choices",
        mediaReferences: value =>
          (Array.isArray(value) ? (value as Choices) : []).flatMap(field =>
            field.options.flatMap(option =>
              typeof option.image === "string"
                ? [{ path: "options.image", mediaId: option.image }]
                : []
            )
          ),
      }),
      // The same shape, declaring nothing: its ids are no references.
      json({ name: "draftChoices" }),
    ],
  });

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())(
  "a json field that declares the media it names (%s)",
  dialect => {
    async function boot() {
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [choicesCollection()],
      });
      const id = randomUUID();
      await current.adapter.insert("media", {
        id,
        filename: "2026/12/red.png",
        originalFilename: "red.png",
        mimeType: "image/png",
        size: 1,
        url: "/uploads/2026/12/red.png",
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      return { t: current, mediaId: id };
    }

    const uses = async (t: TestNextly, mediaId: string) =>
      (
        await listMediaUsagePage(t.adapter, mediaId, {
          byAddressOnly: false,
          offset: 0,
          limit: 10,
        })
      ).rows.map(row => ({
        slug: row.subjectSlug,
        documentId: row.documentId,
      }));

    it("lists the document using it from the moment it is saved", async () => {
      const { t, mediaId } = await boot();
      const created = await t.nextly.create({
        collection: "surveys",
        data: {
          title: "Colours",
          choices: [{ options: [{ value: "red", image: mediaId }] }],
          draftChoices: [{ options: [{ value: "red", image: mediaId }] }],
        },
      });
      const surveyId = String(created.item.id);
      expect(await uses(t, mediaId)).toEqual([
        { slug: "surveys", documentId: surveyId },
      ]);

      // Taken off the choice, the item is used nowhere: only the declared
      // field ever counted.
      await t.nextly.update({
        collection: "surveys",
        id: surveyId,
        data: { choices: [{ options: [{ value: "red" }] }], _overwrite: true },
      });
      expect(await uses(t, mediaId)).toEqual([]);
    }, 120_000);

    it("lists a document saved before the record by a rebuild of it", async () => {
      const { t, mediaId } = await boot();
      const created = await t.nextly.create({
        collection: "surveys",
        data: {
          title: "Colours",
          choices: [{ options: [{ value: "red", image: mediaId }] }],
        },
      });
      // As a database from before the record holds it: no rows at all.
      await t.adapter.delete(MEDIA_USAGE_TABLE, {
        and: [{ column: "mediaId", op: "=", value: mediaId }],
      });
      expect(await uses(t, mediaId)).toEqual([]);

      await (
        t.getService("collectionService") as {
          rebuildMediaUsage: (slug: string) => Promise<number>;
        }
      ).rebuildMediaUsage("surveys", []);
      expect(await uses(t, mediaId)).toEqual([
        { slug: "surveys", documentId: String(created.item.id) },
      ]);
    }, 120_000);
  }
);
