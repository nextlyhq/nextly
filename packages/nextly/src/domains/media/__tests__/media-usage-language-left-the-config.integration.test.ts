/**
 * The media usage record of a language the configuration no longer lists, on
 * every dialect. Its content stays stored, and listing it again shows it, so
 * what that content uses stays recorded through a save in another language and
 * through a rebuild, or the Unused view would offer its items for deletion.
 *
 * The same site is started twice on one database: with both languages, then
 * without the second. What separates a right record from a plausible broken
 * one: the text of a translated field, which has always been read in every
 * language its rows hold, beside a field group's, whose instances are read one
 * language at a time.
 *
 * The site has one database connection, which a save's transaction holds: a read
 * the record makes anywhere but on that transaction waits for it, and fails.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  richText,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { consoleLogger } from "../../../shared/types";
import { reindexMediaUsage } from "../usage/reindex-usage";
import { fieldGroupLanguages } from "../usage/stored-languages";

perLanguageStorageSuite();

/** How long a read waits for the one connection before it fails. */
const POOL_WAIT_MS = 5_000;

const POSTS = "leftlangposts";
const HOME = "leftlanghome";

/** An item for each place and language: `body` is a translated field, `promo` a field group. */
const ITEM = Object.fromEntries(
  ["body.en", "body.fr", "promo.en", "promo.fr", "inner.en", "inner.fr"].map(
    place => [place, { id: randomUUID(), url: `/uploads/2026/12/${place}.png` }]
  )
);

/** A rich-text value showing one item, by its address. */
const showing = (place: string) => ({
  root: {
    type: "root",
    version: 1,
    children: [
      { type: "image", version: 1, src: ITEM[place].url, altText: "" },
    ],
  },
});

const fields = () => [
  text({ name: "title" }),
  richText({ name: "body", localized: true }),
  fieldGroup({ name: "promo", component: "leftlangpromo" }),
];

/** What a document holds in `language`. */
const content = (language: string) => ({
  title: `In ${language}`,
  body: showing(`body.${language}`),
  promo: {
    blurb: showing(`promo.${language}`),
    more: { note: showing(`inner.${language}`) },
  },
});

describe.each(getConfiguredTestDialects())(
  "media used in a language the configuration no longer lists (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;
    let site: TestNextly | undefined;

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-left-language-"));
      url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      if (dialect !== "sqlite") {
        const made = await createScratchDatabase(dialect, "nextly_left_lang");
        url = made.url;
        drop = made.drop;
      }
    });
    afterEach(async () => {
      await site?.destroy();
      site = undefined;
      await drop();
      rmSync(dir, { recursive: true, force: true });
    });

    /** The site on this test's database, its configuration listing `locales`. */
    async function start(locales: string[]): Promise<TestNextly> {
      await site?.destroy();
      const adapter = await createAdapter({
        type: dialect,
        url,
        pool: { min: 0, max: 1, connectionTimeoutMs: POOL_WAIT_MS },
      } as Parameters<typeof createAdapter>[0]);
      site = await createTestNextly({
        adapter,
        localization: { locales, defaultLocale: "en", fallback: false },
        fieldGroups: [
          defineFieldGroup({
            slug: "leftlanginner",
            localized: true,
            fields: [richText({ name: "note" })],
          }),
          defineFieldGroup({
            slug: "leftlangpromo",
            localized: true,
            fields: [
              richText({ name: "blurb" }),
              fieldGroup({ name: "more", component: "leftlanginner" }),
            ],
          }),
        ],
        collections: [defineCollection({ slug: POSTS, fields: fields() })],
        singles: [defineSingle({ slug: HOME, fields: fields() })],
      });
      return site;
    }

    /** Each recorded use, as `slug field language`, by the item it names. */
    async function recorded(t: TestNextly): Promise<string[]> {
      const rows =
        await t.adapter.select<Record<string, unknown>>(MEDIA_USAGE_TABLE);
      return rows
        .map(row =>
          [
            row.subjectSlug ?? row.subject_slug,
            row.fieldPath ?? row.field_path,
            row.locale,
          ].join(" ")
        )
        .sort();
    }
    /** The rebuild, as `nextly media reindex-usage` asks it. */
    const rebuild = (one: TestNextly) =>
      reindexMediaUsage({
        adapter: one.adapter,
        heldLanguages: () => fieldGroupLanguages(one.adapter, consoleLogger),
        collections: {
          slugs: async () => [POSTS],
          rebuild: (slug, heldLanguages) =>
            one
              .getService("collectionService")
              .rebuildMediaUsage(slug, heldLanguages),
        },
        singles: {
          slugs: async () => [HOME],
          rebuild: (slug, heldLanguages) =>
            one
              .getService("singleEntryService")
              .rebuildMediaUsage(slug, heldLanguages),
        },
        meta: one.getService("metaService"),
      });
    const everyUse = [POSTS, HOME]
      .flatMap(slug =>
        ["body", "promo.blurb", "promo.more.note"].flatMap(field =>
          ["en", "fr"].map(language => `${slug} ${field} ${language}`)
        )
      )
      .sort();

    it("stays recorded through a save in another language and through a rebuild", async () => {
      const both = await start(["en", "fr"]);
      for (const { id, url: address } of Object.values(ITEM)) {
        await both.adapter.insert("media", {
          id,
          filename: address.slice("/uploads/".length),
          originalFilename: "kept.png",
          mimeType: "image/png",
          size: 1,
          url: address,
          uploadedAt: new Date(),
          updatedAt: new Date(),
        });
      }
      const { item } = await both.nextly.create({
        collection: POSTS,
        locale: "en",
        data: content("en"),
        overrideAccess: true,
      });
      const id = String((item as { id: unknown }).id);
      const save = async (
        t: TestNextly,
        language: string,
        own: Record<string, unknown> = {}
      ) => {
        const data = { ...content(language), ...own, _overwrite: true };
        await t.nextly.update({
          collection: POSTS,
          id,
          locale: language,
          data,
          overrideAccess: true,
        });
        await t.nextly.updateSingle({
          slug: HOME,
          locale: language,
          data,
          overrideAccess: true,
        });
      };
      await save(both, "en");
      await save(both, "fr");
      expect(await recorded(both)).toEqual(everyUse);

      const one = await start(["en"]);
      await save(one, "en");
      expect(await recorded(one), "after a save").toEqual(everyUse);

      await rebuild(one);
      expect(await recorded(one), "after a rebuild").toEqual(everyUse);

      // Listed again: still recorded, and a use really taken away is not.
      const back = await start(["en", "fr"]);
      await save(back, "en");
      expect(await recorded(back), "listed again").toEqual(everyUse);
      await save(back, "fr", {
        promo: { blurb: null, more: { note: null } },
      });
      const without = everyUse.filter(use => !/ promo\..* fr$/.test(use));
      expect(await recorded(back), "taken out in French").toEqual(without);

      // Nor does a site without the language bring it back.
      const last = await start(["en"]);
      await save(last, "en");
      expect(await recorded(last), "saved after").toEqual(without);
      await rebuild(last);
      expect(await recorded(last), "rebuilt after").toEqual(without);
    }, 120_000);
  }
);
