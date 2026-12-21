/**
 * An entry whose groups and repeaters lost their text is put right from its history.
 *
 * A publish of an earlier release could empty a language's text inside a live entry's groups and
 * repeaters. The version saved before that publish still holds it. Restored, it waits as a pending
 * change, and a publish of any kind puts every value back: the text in the rows, and a setting
 * kept per language beside it. The other language keeps its own.
 */
import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  defineCollection,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { restoreVersion } from "../../versions/restore-version";

// The layout every installation runs.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;
const SLUG = "articles";
const AT = { collectionName: SLUG, overrideAccess: true };
const _overwrite = true;

const content = (locale: string): Doc => ({
  title: `title ${locale}`,
  search: { heading: `heading ${locale}`, hidden: true, width: 3 },
  points: [
    { id: "p1", note: `first ${locale}`, rank: 1 },
    { id: "p2", note: `second ${locale}`, rank: 2 },
  ],
});

function dataOf(result: { success: boolean; data?: unknown }): Doc {
  expect(result.success, JSON.stringify(result)).toBe(true);
  return result.data as Doc;
}

describeEachDialect("a version restored over an emptied entry", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  describe.each([{ locales: ["en"] }, { locales: ["en", "de"] }])(
    "languages $locales",
    ({ locales }) => {
      it.each(["its status", "its language", "every language"])(
        "puts every value back, published by %s",
        async way => {
          t = await createTestNextly({
            dialect,
            collections: [
              defineCollection({
                slug: SLUG,
                localized: true,
                status: true,
                versions: { drafts: true },
                fields: [
                  text({ name: "title" }),
                  text({ name: "author", localized: false }),
                  group({
                    name: "search",
                    fields: [
                      text({ name: "heading" }),
                      checkbox({ name: "hidden", localized: true }),
                      number({ name: "width" }),
                    ],
                  }),
                  repeater({
                    name: "points",
                    fields: [text({ name: "note" }), number({ name: "rank" })],
                  }),
                ],
              }),
            ],
            localization: { locales, defaultLocale: "en" },
          });
          const handler = t.getService(
            "collectionsHandler"
          ) as CollectionsHandler;
          const entries = handler.getEntryService();
          const made = dataOf(
            await entries.createEntry(
              { ...AT, locale: "en" },
              { ...content("en"), author: "Bea", status: "published" }
            )
          );
          const entryId = String(made.id);
          const save = async (data: Doc, locale: string) =>
            dataOf(
              await entries.updateEntry(
                { ...AT, entryId, locale },
                { ...data, _overwrite }
              )
            );
          const live = async (locale: string) =>
            dataOf(
              await entries.getEntry({
                ...AT,
                entryId,
                locale,
                fallbackLocale: false,
              })
            );
          for (const locale of locales.slice(1)) {
            await save({ ...content(locale), status: "published" }, locale);
          }

          // A shared field changed and published on its own, and the default
          // language's text gone with it, as that release left the entry.
          await save({ author: "Ada" }, "en");
          const [before] = (
            await t.adapter.select<{
              versionNo: number | null;
              entryId: string;
              isAutosave: unknown;
            }>("nextly_versions")
          )
            .filter(row => row.entryId === entryId && row.versionNo !== null)
            .sort((a, b) => Number(b.versionNo) - Number(a.versionNo));
          dataOf(
            await handler.publishParts(
              { ...AT, entryId, data: { _overwrite } },
              { direction: "publish", locales: [], shared: true }
            )
          );
          await t.adapter.update(
            `dc_${SLUG}_locales`,
            { search: null, points: null },
            {
              and: [
                { column: "_parent", op: "=", value: entryId },
                { column: "_locale", op: "=", value: "en" },
              ],
            }
          );
          const emptied = await live("en");
          expect(emptied).toMatchObject({
            author: "Ada",
            search: { heading: null, hidden: null, width: 3 },
            points: [{ note: null }, { note: null }],
          });

          await restoreVersion({
            scopeKind: "collection",
            slug: SLUG,
            entryId,
            versionNo: Number(before!.versionNo),
            user: {
              id: await superAdminUser(t, "restorer"),
              roles: ["super-admin"],
            },
            version: { _overwrite },
          });
          // It waits as a pending change until it is published.
          expect((await live("en")).search).toEqual(emptied.search);

          if (way === "its status") await save({ status: "published" }, "en");
          else {
            dataOf(
              await handler.publishParts(
                { ...AT, entryId, data: { _overwrite } },
                {
                  direction: "publish",
                  ...(way === "every language"
                    ? { locales: "all" as const }
                    : { locales: ["en"], shared: true }),
                }
              )
            );
          }

          for (const locale of locales) {
            expect(await live(locale), locale).toMatchObject({
              ...content(locale),
              author: "Ada",
            });
          }
        }
      );
    }
  );
});
