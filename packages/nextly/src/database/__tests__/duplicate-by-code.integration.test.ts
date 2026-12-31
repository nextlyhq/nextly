/**
 * The database's own refusal of a value a unique key holds, met as the site
 * meets it: through the adapter, through Drizzle, and inside a transaction,
 * on a unique column and on a primary key, on every configured database. Each
 * is recognised as a duplicate.
 *
 * @module database/__tests__/duplicate-by-code.integration.test
 */
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { isDuplicate } from "../../shared/lib/unique-violation";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("is a duplicate by whatever way the write reached it", async () => {
    current = await createTestNextly({
      dialect,
      collections: [
        defineCollection({
          slug: "taken",
          fields: [
            text({ name: "title" }),
            text({ name: "code", unique: true }),
          ],
        }),
      ],
    });
    const { adapter, nextly } = current;
    const made = await nextly.create({
      collection: "taken",
      data: { title: "First", code: "one" },
    });
    const row = (id: string, code: string) => ({
      id,
      title: "Second",
      slug: `${id}-slug`,
      code,
    });
    const refusal = (write: () => Promise<unknown>) =>
      write().then(
        () => "written",
        (error: unknown) => error
      );
    const db = adapter.getDrizzle<{
      execute?: (query: unknown) => Promise<unknown>;
      run?: (query: unknown) => unknown;
    }>();
    const raw = async (query: unknown) =>
      db.execute === undefined ? db.run?.(query) : db.execute(query);

    const refusals = {
      "a unique column": () => adapter.insert("dc_taken", row("b", "one")),
      "a primary key": () =>
        adapter.insert("dc_taken", row(String(made.item.id), "two")),
      "in a transaction": () =>
        adapter.transaction(tx => tx.insert("dc_taken", row("c", "one"))),
      "through Drizzle": () =>
        raw(
          sql`insert into dc_taken (id, title, slug, code) values (${"d"}, ${"t"}, ${"d-slug"}, ${"one"})`
        ),
    };
    for (const [way, write] of Object.entries(refusals))
      expect(isDuplicate(await refusal(write)), way).toBe(true);
  });
});
