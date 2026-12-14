/**
 * A media item's tags are saved as a list and read back as one, on every
 * dialect.
 *
 * On SQLite the column was plain text, so the list reached the driver as it
 * was and each tag was bound as a statement value of its own: saving any
 * list but one of exactly one tag failed, and one tag was stored as its bare
 * text. PostgreSQL keeps a text array and MySQL a JSON column, which answered
 * lists all along. Rows SQLite stored as bare text are read as a list of that
 * one tag.
 *
 * Each list is read back three ways: the update's own answer, the item by
 * its id, and the library's list, which read the row by different paths.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import { Nextly } from "../nextly";

const PDF = pdfDocument("tags");

function file(name: string) {
  return { data: PDF, name, mimetype: "application/pdf", size: PDF.length };
}

describe.each(getConfiguredTestDialects())(
  "a media item's tags (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let nextly: Nextly;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
      });
      nextly = new Nextly({ overrideAccess: true });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** The column as the database holds it, by a statement of the test's own. */
    async function storedTags(id: string): Promise<unknown> {
      const rows = (await t.adapter.executeQuery(
        `SELECT tags FROM media WHERE id = '${id}'`
      )) as Record<string, unknown>[];
      return rows[0]?.tags;
    }

    /** The item's tags as the library's list answers them. */
    async function listedTags(id: string): Promise<unknown> {
      const { items } = await nextly.media.find({ limit: 100 });
      return items.find(item => item.id === id)?.tags;
    }

    it("reads a new upload, given no tags, as having none", async () => {
      const { id } = await nextly.media.upload({ file: file("untagged.pdf") });

      expect((await nextly.media.findByID({ id }))?.tags ?? null).toBeNull();
      expect((await listedTags(id)) ?? null).toBeNull();
    });

    it.each([
      ["two tags", ["hero", "brand"]],
      ["one tag", ["hero"]],
      ["no tags", []],
    ])("saves %s and reads them back as a list", async (_, tags) => {
      const { id } = await nextly.media.upload({ file: file("tagged.pdf") });

      const saved = await nextly.media.update({ id, data: { tags } });

      expect(saved.item.tags).toEqual(tags);
      expect((await nextly.media.findByID({ id }))?.tags).toEqual(tags);
      expect(await listedTags(id)).toEqual(tags);
    });

    it.runIf(dialect === "sqlite")(
      "keeps the list as JSON text in SQLite's column",
      async () => {
        const { id } = await nextly.media.upload({ file: file("stored.pdf") });

        await nextly.media.update({ id, data: { tags: ["hero", "brand"] } });

        expect(await storedTags(id)).toBe('["hero","brand"]');
      }
    );

    it.runIf(dialect === "sqlite")(
      "reads a tag SQLite stored as bare text as a list of that one tag, and saves it back as JSON",
      async () => {
        const { id } = await nextly.media.upload({ file: file("older.pdf") });
        // A row as SQLite stored one tag before: its bare text.
        await t.adapter.executeQuery(
          `UPDATE media SET tags = 'hero' WHERE id = '${id}'`
        );

        expect((await nextly.media.findByID({ id }))?.tags).toEqual(["hero"]);
        expect(await listedTags(id)).toEqual(["hero"]);

        await nextly.media.update({ id, data: { tags: ["hero", "brand"] } });

        expect(await storedTags(id)).toBe('["hero","brand"]');
      }
    );
  }
);
