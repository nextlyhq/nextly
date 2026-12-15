/**
 * A page's title as the API writes it, against a real database: any text is
 * a title, kept as typed; one blank or over 200 characters as people see
 * them is refused on `title`, as New page refuses it; a title stored longer
 * before the limit is kept through a save that leaves it as it is; and on
 * MySQL, whose column holds 255 code points, a title that needs more is
 * refused on `title` rather than failing in the database.
 *
 * The unit suites pin the rule (`collections/pages.test.ts`); this pins that
 * core runs it on every create and update of a page.
 *
 * @module __tests__/page-title.integration.test
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asOverwrite } from "../document-version";
import { pageBuilder } from "../plugin";

/** The plugin's own page collection. */
const PAGES = "pages";

/** What a refused write says, field by field, or "written" when it was taken. */
async function refusal(write: Promise<unknown>): Promise<unknown> {
  try {
    await write;
    return "written";
  } catch (error) {
    return (error as { publicData?: unknown }).publicData ?? error;
  }
}

/** A refusal of the title alone, in `message`. */
const onTitle = (message: string) => ({
  errors: [expect.objectContaining({ path: "title", message })],
});

describe.each(getConfiguredTestDialects())(
  "a page's title through the API (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let made = 0;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [pageBuilder()],
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    function create(title: string) {
      made += 1;
      return t.nextly.create({
        collection: PAGES,
        data: { title, slug: `title-${String(made)}` },
        overrideAccess: true,
      });
    }

    /** A page made with `title`, by its id. */
    async function pageTitled(title: string): Promise<string> {
      const created = (await create(title)) as {
        item: { id: string | number };
      };
      return String(created.item.id);
    }

    function update(id: string, data: Record<string, unknown>) {
      return t.nextly.update({
        collection: PAGES,
        id,
        // Over whatever version is stored, as a save from a fresh read is.
        data: asOverwrite(data),
        overrideAccess: true,
      });
    }

    async function storedTitle(id: string): Promise<unknown> {
      const found = (await t.nextly.findByID({
        collection: PAGES,
        id,
        depth: 0,
        overrideAccess: true,
      })) as { title?: unknown };
      return found.title;
    }

    /** Write `title` straight to the page's row, past every check, as a save before the limit did. */
    async function plant(id: string, title: string): Promise<void> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(PAGES))!.tableName;
      // A page's title is kept per language, in the collection's
      // translations table, one row per language.
      await t.adapter.update(
        `${table}_locales`,
        { title },
        { and: [{ column: "_parent", op: "=", value: id }] }
      );
    }

    it("keeps any title as typed: markup-looking, symbols, Urdu, 200 emoji", async () => {
      const titles = [
        "Why <h1> matters",
        "########",
        "ہمارے بارے میں",
        "\u{1F680}".repeat(200),
      ];
      for (const title of titles) {
        expect(await storedTitle(await pageTitled(title))).toBe(title);
      }
    });

    it("refuses a create and an update of 201 characters on title", async () => {
      expect(await refusal(create("t".repeat(201)))).toEqual(
        onTitle("Title must be 200 characters or less.")
      );
      const id = await pageTitled("About");
      expect(
        await refusal(update(id, { title: "\u{1F680}".repeat(201) }))
      ).toEqual(onTitle("Title must be 200 characters or less."));
      expect(await storedTitle(id)).toBe("About");
    });

    it("refuses a title of spaces or zero-width characters on title", async () => {
      expect(await refusal(create("​⁠﻿"))).toEqual(
        onTitle("Give the page a title.")
      );
      const id = await pageTitled("About");
      expect(await refusal(update(id, { title: "   " }))).toEqual(
        onTitle("Give the page a title.")
      );
    });

    it("keeps a stored title over 200 through an unrelated edit, and refuses it once the title changes", async () => {
      const id = await pageTitled("Long");
      const long = "t".repeat(240);
      await plant(id, long);

      // Its address changes; the title is sent back as it was, as a form does.
      expect(
        await refusal(update(id, { title: long, slug: `moved-${id}` }))
      ).toBe("written");
      expect(await storedTitle(id)).toBe(long);

      expect(await refusal(update(id, { title: `${long}!` }))).toEqual(
        onTitle("Title must be 200 characters or less.")
      );
      expect(await storedTitle(id)).toBe(long);
    });

    it("refuses on title, in plain words, a title its column can't hold", async () => {
      // 200 characters as people see them, 400 code points.
      const marked = "کِ".repeat(200);
      const answer = await refusal(create(marked));
      if (dialect === "mysql") {
        expect(answer).toEqual(
          onTitle("This title is too long to save. Shorten it.")
        );
      } else {
        expect(answer).toBe("written");
      }
    });
  }
);
