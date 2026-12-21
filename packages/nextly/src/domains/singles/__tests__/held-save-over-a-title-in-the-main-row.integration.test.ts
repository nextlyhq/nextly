/**
 * A held save of a Single whose own table still has a `title` column, as tables made by earlier
 * migrations do, while its titles are kept per language. What that column holds is not the
 * Single's title: the save answers the pending one, or the live one it did not change.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineSingle, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

const SLUG = "offers";

describeEachDialect("a held save over a title in the main row", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  it.each([
    {
      changes: "the title",
      data: { title: "Held", author: "Ada" },
      title: "Held",
    },
    { changes: "another field", data: { author: "Ada" }, title: "Live" },
  ])(
    "that changes $changes answers the title $title",
    async ({ data, title }) => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              text({ name: "author", localized: false }),
            ],
          }),
        ],
        localization: { locales: ["en"], defaultLocale: "en" },
      } as never);
      const singles = t.getService("singleEntryService");
      const save = async (values: Doc): Promise<Doc> => {
        const saved = await singles.update(
          SLUG,
          { ...values, _overwrite: true },
          { locale: "en", overrideAccess: true }
        );
        expect(saved.success).toBe(true);
        return saved.data as Doc;
      };
      await save({ title: "Live", author: "Bea", status: "published" });
      const sql = async <T>(statement: string): Promise<T[]> =>
        (
          t!.adapter as unknown as {
            executeQuery<R>(statement: string): Promise<R[]>;
          }
        ).executeQuery<T>(statement);
      await sql(`ALTER TABLE single_${SLUG} ADD COLUMN title TEXT`);
      await sql(`UPDATE single_${SLUG} SET title = 'Stale'`);

      const answered = await save(data);

      expect(await sql(`SELECT title FROM single_${SLUG}`)).toMatchObject([
        { title: "Stale" },
      ]);
      expect(answered).toMatchObject({
        title,
        author: "Ada",
        _isWorkingDraft: true,
      });
    }
  );
});
