/**
 * A deleted document's suggested translations go with it, on the delete's own transaction, through
 * both ways an entry is deleted: no other document's do, and a delete that is undone keeps them. A
 * suggested value reads back as it was stored: a null, an empty text and text that looks like JSON.
 */
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../../schemas/translation-suggestions";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import type { CollectionService } from "../../../../services/collections";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import { fieldUnit, unitKey, type UnitAddress } from "../unit-address";

// Written for per-language storage as every installation runs it: a working draft holds what its
// part changes, so a cleared component's suggestion is judged by what each draft holds.
perLanguageStorageSuite();

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    fieldGroups: [
      // A single component holding one text.
      defineFieldGroup({
        slug: "sr_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "posts",
        localized: true,
        fields: [text({ name: "title", localized: true })],
      }),
      // Its text is a single component's, and it keeps working drafts.
      defineCollection({
        slug: "sites",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          // A field every language shares, so a draft of it alone holds no text.
          text({ name: "code", localized: false }),
          fieldGroup({ name: "seo", component: "sr_seo" }),
        ],
      }),
    ],
  });
}

async function createPost(): Promise<string> {
  const created = (await t!.nextly.create({
    collection: "posts",
    locale: "en",
    data: { title: "Hi" },
  })) as unknown as { item: { id: string } };
  return created.item.id;
}

/** A suggestion for the title of entry `entryId` of `scopeSlug`; its id. */
async function suggest(
  entryId: string,
  over: { scopeSlug?: string; value?: unknown } = {}
): Promise<string> {
  const id = randomUUID();
  const { scopeSlug = "posts", value = "Hola" } = over;
  await t!.adapter.insert(TRANSLATION_SUGGESTIONS_TABLE, {
    id,
    scopeKind: "collection",
    scopeSlug,
    entryId,
    targetLocale: "es",
    sourceLocale: "en",
    fieldPath: "title",
    unitKey: unitKey(fieldUnit("title")),
    unitAddress: fieldUnit("title"),
    value: { value },
    origin: "machine",
    sourceFingerprint: "f",
    createdAt: new Date(),
  });
  return id;
}

async function suggestionIds(): Promise<string[]> {
  const rows = await t!.adapter.select<{ id: string }>(
    TRANSLATION_SUGGESTIONS_TABLE,
    { columns: ["id"] }
  );
  return rows.map(row => row.id).sort();
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");

/** Saves `data` of the `sites` entry as `locale`, trusted, whatever its status. */
async function saveSite(
  entryId: string,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const result = await handler().updateEntry(
    {
      collectionName: "sites",
      entryId,
      overrideAccess: true,
      locale,
      user: { id: "ann" },
    },
    { ...data, _overwrite: true }
  );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

/** A `sites` entry published in both languages, with its component text. */
async function publishedSite(): Promise<string> {
  const created = (await t!.nextly.create({
    collection: "sites",
    locale: "en",
    data: { title: "Hi", seo: { metaTitle: "One" } },
  })) as unknown as { item: { id: string } };
  const id = created.item.id;
  await saveSite(id, "en", { status: "published" });
  await saveSite(id, "es", {
    seo: { metaTitle: "Uno" },
    status: "published",
  });
  return id;
}

/** A suggestion for the site's component text, and one for its title; their ids. */
async function suggestSiteTexts(entryId: string): Promise<string[]> {
  const address: UnitAddress = [{ field: "seo" }, { field: "metaTitle" }];
  const ids = [randomUUID(), randomUUID()];
  const rows = [
    {
      id: ids[0],
      fieldPath: "seo",
      unitKey: unitKey(address),
      unitAddress: address,
    },
    {
      id: ids[1],
      fieldPath: "title",
      unitKey: unitKey(fieldUnit("title")),
      unitAddress: fieldUnit("title"),
    },
  ];
  for (const row of rows) {
    await t!.adapter.insert(TRANSLATION_SUGGESTIONS_TABLE, {
      scopeKind: "collection",
      scopeSlug: "sites",
      entryId,
      targetLocale: "es",
      sourceLocale: "en",
      value: { value: "Hola" },
      origin: "machine",
      sourceFingerprint: "f",
      createdAt: new Date(),
      ...row,
    });
  }
  return ids;
}

describe.each(getConfiguredTestDialects())(
  "suggested translations (%s)",
  dialect => {
    it("go with a deleted entry, and no other document's do", async () => {
      await boot(dialect);
      const [deleted, kept] = [await createPost(), await createPost()];
      await suggest(deleted);
      const others = [
        await suggest(kept),
        // Another collection's entry of the same id.
        await suggest(deleted, { scopeSlug: "pages" }),
      ].sort();

      await t!.nextly.delete({ collection: "posts", id: deleted });

      expect(await suggestionIds()).toEqual(others);
    });

    it("go with an entry deleted in a caller's transaction, and stay when it is undone", async () => {
      await boot(dialect);
      const [deleted, kept] = [await createPost(), await createPost()];
      const gone = await suggest(deleted);
      const stays = await suggest(kept);
      const service = container.get<CollectionService>("collectionService");
      const remove = (undo: boolean) =>
        service.withTransaction(async tx => {
          // Trusted server code, as a plugin's own write is by default.
          await service.deleteEntryInTransaction(tx, "posts", deleted, {
            overrideAccess: true,
          });
          if (undo) throw new Error("undone");
        });

      await expect(remove(true)).rejects.toThrow();
      expect(await suggestionIds()).toEqual([gone, stays].sort());

      await remove(false);
      expect(await suggestionIds()).toEqual([stays]);
    });

    it.each<[string, unknown]>([
      ["a null", null],
      ["an empty text", ""],
      ["text that reads as JSON", '{"a":1}'],
      ["a structure", { blocks: [{ text: "Hola" }] }],
    ])("read %s back as it was suggested", async (_what, value) => {
      await boot(dialect);
      await suggest("e1", { value });

      const [row] = await t!.adapter.select<{
        value: unknown;
        unitAddress: unknown;
      }>(TRANSLATION_SUGGESTIONS_TABLE);

      expect(row?.value).toEqual({ value });
      expect(row?.unitAddress).toEqual(fieldUnit("title"));
    });

    // Broken by counting every working draft as holding a text whose address names no row: a
    // component a live save cleared kept its suggestion under a draft that held the title alone.
    it("go with a component a live save cleared, though a held draft changes the title alone", async () => {
      await boot(dialect);
      const id = await publishedSite();
      const [component, title] = await suggestSiteTexts(id);
      // Held: a status-less save of the published entry, a shared field's alone.
      await saveSite(id, "es", { code: "draft-code" });

      // Live: the save that clears the component takes its suggestion with it.
      await saveSite(id, "es", { seo: null, status: "published" });

      expect(await suggestionIds()).toEqual([title]);
      expect(component).toBeDefined();
    });

    it("stay with a cleared component a held draft still holds", async () => {
      await boot(dialect);
      const id = await publishedSite();
      await suggestSiteTexts(id);
      // Held: a status-less save that sets the component's text again.
      await saveSite(id, "es", { seo: { metaTitle: "Borrador" } });

      await saveSite(id, "es", { seo: null, status: "published" });

      const rows = await t!.adapter.select<{
        id: string;
        fieldPath: string;
      }>(TRANSLATION_SUGGESTIONS_TABLE);
      expect(rows.map(row => row.fieldPath).sort()).toEqual(["seo", "title"]);
    });
  }
);
