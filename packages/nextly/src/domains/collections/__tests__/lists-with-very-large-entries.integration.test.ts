/**
 * A sorted list of entries one of which is very large, on every configured
 * dialect. MySQL sorts rows that carry JSON inside a buffer of 256 KB by
 * default, which one entry can pass by itself, so the sizes here lie on both
 * sides of it.
 *
 * The expected order is computed here from the entries as they were created,
 * so one expectation holds every dialect and every size to the same answer:
 * - the entries of every page, those that tie on the sort in the order of
 *   their ids, and the total and the ends of the pages;
 * - with a read rule that answers a filter, a filter on a list of links, a
 *   search and a capped count, each beside the sort;
 * - sorted by a translated field, whose value stands in the translations'
 *   table, an entry with no translation last.
 *
 * What separates a correct list from a plausible broken one: ties left to the
 * database, a row the rule hides joined back beside the others, and a page
 * whose total counts what it doesn't list.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantPublic } from "../../../__tests__/helpers/public-role";
import { recordStatements } from "../../../__tests__/helpers/record-statements";
import { defineCollection, json, relationship, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

const PAGES = "vle_pages";
const RULED = "vle_ruled";
const TITLED = "vle_titled";
const TAGS = "vle_tags";

/** Three entries to each title, so a page always ends among ties. */
const TITLES = ["Alpha", "Bravo", "Charlie", "Delta"];
const PER_TITLE = 3;
/** The large entry's place among them: in the middle of a tie. */
const LARGE = 4;
const HIDDEN = "hidden from a visitor";

interface Entry {
  readonly id: string;
  readonly title: string;
  readonly team: string;
}

const layoutOf = (kilobytes: number, says = "text") => ({
  blocks: [{ kind: "text", says, value: "x".repeat(kilobytes * 1024) }],
});
const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const byTitle = (entries: readonly Entry[], desc = false): Entry[] =>
  [...entries].sort((a, b) => {
    if (a.title === b.title) return byId(a, b);
    return a.title < b.title === desc ? 1 : -1;
  });
const ids = (items: readonly { id?: unknown }[]): string[] =>
  items.map(({ id }) => String(id));

describe.each(getConfiguredTestDialects())(
  "a sorted list with a very large entry (%s)",
  dialect => {
    describe.each([300, 2048])("of %i KB", kilobytes => {
      let t: TestNextly;
      let tag: string;
      const entries: Record<typeof PAGES | typeof RULED, Entry[]> = {
        [PAGES]: [],
        [RULED]: [],
      };

      beforeAll(async () => {
        const pages = [
          text({ name: "title" }),
          text({ name: "team" }),
          json({ name: "layout" }),
          relationship({ name: "tags", relationTo: TAGS, hasMany: true }),
        ];
        t = await createTestNextly({
          dialect,
          seedPublic: true,
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          collections: [
            defineCollection({
              slug: TAGS,
              fields: [text({ name: "title" })],
            }),
            defineCollection({
              slug: PAGES,
              search: { searchableFields: ["title"] },
              fields: pages,
            }),
            defineCollection({
              slug: RULED,
              access: { read: () => ({ team: { equals: "public" } }) },
              fields: pages,
            }),
            defineCollection({
              slug: TITLED,
              localized: true,
              fields: [
                text({ name: "title", localized: true }),
                json({ name: "layout", localized: false }),
              ],
            }),
          ],
        });
        await grantPublic(t, [`read-${RULED}`]);
        const made = await t.nextly.create({
          collection: TAGS,
          data: { title: "News" },
        });
        tag = String(made.item.id);
        for (const collection of [PAGES, RULED] as const) {
          entries[collection] = [];
          for (let at = 0; at < TITLES.length * PER_TITLE; at += 1) {
            const title = TITLES[at % TITLES.length] ?? "";
            // One of each title is hidden by the rule, the large one of them too.
            const team = at >= LARGE && at < LARGE + 4 ? "staff" : "public";
            const created = await t.nextly.create({
              collection,
              data: {
                title,
                team,
                layout:
                  at === LARGE
                    ? layoutOf(kilobytes, HIDDEN)
                    : layoutOf(1, team === "staff" ? HIDDEN : "text"),
                tags: at % 2 === 0 ? [tag] : [],
              },
            });
            entries[collection].push({
              id: String(created.item.id),
              title,
              team,
            });
          }
        }
      }, 180_000);

      afterAll(async () => {
        await t?.destroy();
      });

      /** Every page of a list, with what each says of itself. */
      async function everyPage(
        collection: string,
        asked: Record<string, unknown>,
        limit = 5
      ) {
        const pages = [];
        for (let page = 1; ; page += 1) {
          const read = await t.nextly.find({
            collection,
            depth: 0,
            ...asked,
            limit,
            page,
          });
          pages.push(read);
          if (!read.meta.hasNext) return pages;
        }
      }

      it.each([false, true])(
        "gives every page in the sort's order, ties by the id (descending: %s)",
        async desc => {
          const pages = await everyPage(PAGES, {
            sort: desc ? "-title" : "title",
          });
          const want = ids(byTitle(entries[PAGES], desc));
          expect(pages.map(({ items }) => ids(items))).toEqual([
            want.slice(0, 5),
            want.slice(5, 10),
            want.slice(10),
          ]);
          expect(pages.map(({ meta }) => meta.total)).toEqual([12, 12, 12]);
          // The large entry comes whole.
          const large = pages
            .flatMap(({ items }) => items)
            .find(({ id }) => id === entries[PAGES][LARGE]?.id);
          expect(JSON.stringify(large).length).toBeGreaterThan(
            kilobytes * 1024
          );
        }
      );

      it("sorts by when they were made, from any offset", async () => {
        const all = await t.nextly.find({
          collection: PAGES,
          sort: "-createdAt",
          limit: 50,
          depth: 0,
        });
        const want = ids(all.items);
        expect([...want].sort()).toEqual(ids(entries[PAGES]).sort());
        const some = await t.nextly.find({
          collection: PAGES,
          sort: "-createdAt",
          offset: 3,
          limit: 6,
          depth: 0,
        });
        expect(ids(some.items)).toEqual(want.slice(3, 9));
      });

      it("lists for a visitor what a read rule's filter lets through, and nothing of the rest", async () => {
        const visible = byTitle(
          entries[RULED].filter(({ team }) => team === "public")
        );
        expect(visible).toHaveLength(8);
        const pages = await everyPage(
          RULED,
          { sort: "title", overrideAccess: false },
          3
        );
        const want = ids(visible);
        expect(pages.map(({ items }) => ids(items))).toEqual([
          want.slice(0, 3),
          want.slice(3, 6),
          want.slice(6),
        ]);
        expect(
          pages.map(({ meta }) => [
            meta.total,
            meta.totalPages,
            meta.hasPrev,
            meta.hasNext,
          ])
        ).toEqual([
          [8, 3, false, true],
          [8, 3, true, true],
          [8, 3, true, false],
        ]);
        expect(JSON.stringify(pages)).not.toContain(HIDDEN);
        // The control: a trusted list holds the entries the rule hides.
        const trusted = await everyPage(RULED, {
          sort: "title",
          overrideAccess: true,
        });
        expect(JSON.stringify(trusted)).toContain(HIDDEN);
      });

      it("sorts what a filter on a list of links, and a search, find", async () => {
        const tagged = await t.nextly.find({
          collection: PAGES,
          where: { tags: { equals: tag } },
          sort: "-title",
          limit: 50,
          depth: 0,
        });
        const want = entries[PAGES].filter((_, at) => at % 2 === 0);
        expect(ids(tagged.items)).toEqual(ids(byTitle(want, true)));
        expect(tagged.meta.total).toBe(want.length);

        const handler = t.getService("collectionsHandler");
        const found = await handler.listEntries({
          collectionName: PAGES,
          search: "bravo",
          sort: "title",
          limit: 2,
          countUpTo: 2,
          depth: 0,
          overrideAccess: true,
        });
        const bravos = entries[PAGES].filter(({ title }) => title === "Bravo");
        const page = found.data as {
          docs: { id: string }[];
          totalDocs: number;
          totalCapped?: boolean;
        };
        expect(ids(page.docs)).toEqual(ids(byTitle(bravos)).slice(0, 2));
        expect(page).toMatchObject({ totalDocs: 2, totalCapped: true });
      });

      it("sorts by a translated field in the language read, one with no translation last", async () => {
        const german = ["d", "b", null, "a", "c"];
        const made: { id: string; de: string | null }[] = [];
        for (const [at, de] of german.entries()) {
          const created = await t.nextly.create({
            collection: TITLED,
            data: {
              title: `en ${at}`,
              layout: layoutOf(at === 1 ? kilobytes : 1),
            },
          });
          const id = String(created.item.id);
          made.push({ id, de });
          if (de === null) continue;
          await t.nextly.update({
            collection: TITLED,
            id,
            locale: "de",
            data: { title: de, _overwrite: true },
          });
        }
        const read = (sort: string, locale: string, page = 1, limit = 50) =>
          t.nextly.find({
            collection: TITLED,
            sort,
            locale,
            fallbackLocale: false,
            page,
            limit,
            depth: 0,
          });
        const inOrder = (letters: readonly (string | null)[]) =>
          letters.map(letter => made.find(({ de }) => de === letter)?.id);
        expect(ids((await read("title", "de")).items)).toEqual(
          inOrder(["a", "b", "c", "d", null])
        );
        expect(ids((await read("-title", "de")).items)).toEqual(
          inOrder(["d", "c", "b", "a", null])
        );
        const second = await read("title", "de", 2, 2);
        expect(ids(second.items)).toEqual(inOrder(["c", "d"]));
        expect(second.meta.total).toBe(5);
        expect(ids((await read("-title", "en")).items)).toEqual(
          ids(made).reverse()
        );
      });

      it("reads the page in one statement, joined to its keys on MySQL alone", async () => {
        const list = async (sort?: string) => {
          const recorder = await recordStatements(t.adapter, dialect);
          try {
            await t.nextly.find({
              collection: PAGES,
              sort,
              limit: 5,
              depth: 0,
            });
          } finally {
            recorder.uninstall();
          }
          return recorder.statements.filter(
            statement =>
              /^select\b(?! count)/i.test(statement) &&
              /\bfrom\s+["`]dc_vle_pages["`]/i.test(statement) &&
              /\blayout\b/i.test(statement)
          );
        };
        const sorted = await list("title");
        expect(sorted).toHaveLength(1);
        expect(sorted[0]?.includes("nx_sorted_rows")).toBe(dialect === "mysql");
        for (const sort of ["id", "-id", undefined]) {
          const read = await list(sort);
          expect(read, String(sort)).toHaveLength(1);
          expect(read[0]).not.toContain("nx_sorted_rows");
        }
      });
    });
  }
);
