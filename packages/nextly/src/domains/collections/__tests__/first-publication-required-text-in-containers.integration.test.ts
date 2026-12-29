/**
 * An entry goes live for the first time with a required text inside a group and a repeater's rows.
 *
 * The text is stored with its language, apart from the rows it belongs to. What goes live is
 * judged with each text in its place, whichever way the entry is published. The plausible broken
 * judgement reads the rows alone and refuses the publish over text that is there.
 */
import { afterEach, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, group, repeater, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";

// The layout every installation runs.
perLanguageStorageSuite();

const SLUG = "articles";
const AT = { collectionName: SLUG, overrideAccess: true };

describeEachDialect("a first publication", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  it.each([
    "a status",
    "its language",
    "every language",
    "the list",
    "a release",
  ])("takes the text in its containers for what it is, by %s", async way => {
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
            group({
              name: "search",
              fields: [text({ name: "heading", required: true })],
            }),
            repeater({
              name: "points",
              fields: [text({ name: "note", required: true })],
            }),
          ],
        }),
      ],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const handler = t.getService("collectionsHandler") as CollectionsHandler;
    const entries = handler.getEntryService();
    const content = {
      search: { heading: "Found as" },
      points: [{ id: "p1", note: "First" }],
    };
    const made = await entries.createEntry(
      { ...AT, locale: "en" },
      { title: "New", ...content, status: "draft" }
    );
    const entryId = String((made.data as { id: string }).id);
    const _overwrite = true;

    if (way === "a release") {
      const author = await seedLiveAuthor(t);
      const { releases } = t.nextly;
      const { id: releaseId } = await releases.create({ title: "Launch" });
      await releases.addMember({
        releaseId,
        scopeKind: "collection",
        scopeSlug: SLUG,
        entryId,
        locale: null,
        action: "publish",
        userId: author,
      });
      expect((await releases.readiness({ releaseId })).hard).toEqual([]);
      await releases.publishNow({ id: releaseId });
    } else if (way === "the list") {
      expect(
        await entries.bulkUpdateEntries({
          ...AT,
          ids: [entryId],
          data: { status: "published", _overwrite },
        })
      ).toMatchObject({ successCount: 1 });
    } else {
      const answer =
        way === "a status"
          ? await entries.updateEntry(
              { ...AT, entryId, locale: "en" },
              { status: "published", _overwrite }
            )
          : await handler.publishParts(
              { ...AT, entryId, data: { _overwrite } },
              {
                direction: "publish",
                locales: way === "every language" ? "all" : ["en"],
              }
            );
      expect(answer, JSON.stringify(answer)).toMatchObject({ success: true });
    }

    const live = await entries.getEntry({ ...AT, entryId, locale: "en" });
    expect(live.data).toMatchObject({ status: "published", ...content });
  });
});
