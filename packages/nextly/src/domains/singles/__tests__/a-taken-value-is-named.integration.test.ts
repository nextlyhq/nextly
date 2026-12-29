/**
 * A save of a Single that the database refuses on the Single's own row is answered by what the
 * database refused, as an entry's is: a value another row holds under a unique index is
 * `DUPLICATE` (409), never the 500 of an unexpected failure, and the answer names no value and no
 * column. Nothing of the refused save is stored.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import { NextlyError } from "../../../errors";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

const SITE = "taken_site";
const PAGES = "taken_pages";

let site: TestNextly | undefined;
afterEach(async () => {
  await site?.destroy();
  site = undefined;
});

/** What a save refused with, as a caller of the Direct API catches it. */
async function refusalOf(save: Promise<unknown>): Promise<NextlyError> {
  const error: unknown = await save.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  if (!NextlyError.is(error)) {
    throw new Error(`expected a NextlyError, got ${String(error)}`);
  }
  return error;
}

describe.each(getConfiguredTestDialects())(
  "a save the database refuses (integration, %s)",
  dialect => {
    it("answers a taken value as DUPLICATE, for a Single as for an entry", async () => {
      const fields = () => [text({ name: "title" })];
      const { adapter, nextly } = (site = await createTestNextly({
        dialect,
        singles: [defineSingle({ slug: SITE, fields: fields() })],
        collections: [defineCollection({ slug: PAGES, fields: fields() })],
      }));
      const saveSingle = (title: string) =>
        nextly.updateSingle({
          slug: SITE,
          data: { title, _overwrite: true },
          overrideAccess: true,
        });
      const createEntry = (title: string) =>
        nextly.create({
          collection: PAGES,
          data: { title },
          overrideAccess: true,
        });
      await saveSingle("mine");
      await createEntry("theirs");

      // A unique index of the site's own on each table, and a second row in the Single's, whose
      // title the Single then asks for. Its id sorts last: a Single is its table's first row, and
      // MySQL reads them in the order of their ids.
      const [row] = await adapter.select<Record<string, unknown>>(
        `single_${SITE}`
      );
      await adapter.insert(`single_${SITE}`, {
        ...row,
        id: "zz-another-row",
        title: "theirs",
        ...(row !== undefined && "slug" in row
          ? { slug: "zz-another-row" }
          : {}),
      });
      for (const table of [`single_${SITE}`, `dc_${PAGES}`]) {
        await adapter.executeQuery(
          `CREATE UNIQUE INDEX ${table}_own ON ${table} (title${dialect === "mysql" ? "(100)" : ""})`
        );
      }

      const entry = await refusalOf(createEntry("theirs"));
      const single = await refusalOf(saveSingle("theirs"));

      expect([entry.code, entry.statusCode]).toEqual(["DUPLICATE", 409]);
      expect([single.code, single.statusCode]).toEqual(["DUPLICATE", 409]);
      expect(single.publicMessage).toBe(entry.publicMessage);
      expect(JSON.stringify(single.toResponseJSON("req"))).not.toMatch(
        /theirs|title/
      );
      expect(
        await adapter.select(`single_${SITE}`, {
          columns: ["title"],
          where: { and: [{ column: "id", op: "=", value: String(row?.id) }] },
        })
      ).toEqual([{ title: "mine" }]);
    }, 60_000);
  }
);
