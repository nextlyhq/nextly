/**
 * A row only a waiting change holds is told by its kind and id as a live one is: one of another
 * kind saved under its id is a new row, which no language's held text of the row it replaces is
 * laid on. The field groups here declare read rules alone, so no create or update rule asks a held
 * save anything.
 *
 * Read in each of three languages, by who may read the replaced row's note and who may not. In a
 * list of rows in tables of their own and in a container, on entries and Singles, in both storage
 * layouts.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "wrt-maker";
const WRITER = "wrt-writer";
const LOCALES = ["en", "fr", "de"] as const;
const FIRST = "en";

const fieldGroups = [
  // Its note is not shown to the writer.
  defineFieldGroup({
    slug: "wrt_quote",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({
        name: "note",
        access: {
          read: ({ user }: { user?: { id?: string } | null }) =>
            user?.id !== WRITER,
        },
      }),
    ],
  }),
  defineFieldGroup({
    slug: "wrt_plain",
    localized: true,
    fields: [text({ name: "words" }), text({ name: "note" })],
  }),
];
const items = () =>
  fieldGroup({
    name: "items",
    components: ["wrt_quote", "wrt_plain"],
    repeatable: true,
  });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    items(),
    group({ name: "box", fields: [items()] }),
  ],
};
const HOLDERS = ["an entry", "a Single"] as const;
const PLACES = [
  "a list of rows in tables of their own",
  "a container",
] as const;
interface Case {
  holder: (typeof HOLDERS)[number];
  place: (typeof PLACES)[number];
  n: number;
}
const CASES: Case[] = HOLDERS.flatMap(holder =>
  PLACES.map(place => ({ holder, place }))
).map((each, n) => ({ ...each, n }));
const singleOf = (n: number) => `wrt_home_${String(n)}`;

describeEachDialectAndStorage(
  "a waiting row of another kind",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: FIRST },
        fieldGroups,
        collections: [defineCollection({ slug: "wrt_pages", ...shape })],
        singles: CASES.map(({ n }) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const holding = ({ place }: Case, rows: Doc[]): Doc =>
      place === "a container" ? { box: { items: rows } } : { items: rows };
    const rowsIn = ({ place }: Case, doc: Doc): Doc[] =>
      ((place === "a container" ? (doc.box as Doc | null) : doc)?.items ??
        []) as Doc[];

    it.each(CASES)(
      "holds no language's text of the row it replaces: $place of $holder",
      async each => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(t, WRITER);
        const start = { title: FIRST, status: "published" };
        let path = `singles/${singleOf(each.n)}`;
        if (each.holder === "an entry") {
          const { id } = await maker.ok(
            maker.send("POST", "collections/wrt_pages/entries?locale=en", start)
          );
          path = `collections/wrt_pages/entries/${String(id)}`;
        } else {
          await maker.ok(maker.save(path, FIRST, start));
        }
        for (const locale of LOCALES.slice(1)) {
          await maker.ok(
            maker.save(path, locale, { title: locale, status: "published" })
          );
        }
        const waiting = async (locale: string, by = maker) =>
          rowsIn(each, await by.read(path, locale, "&draft=1"));

        // The row waits in every language, each with its own words and note, and is live in none.
        const quote = (locale: string) => ({
          _componentType: "wrt_quote",
          words: locale,
          note: `theirs ${locale}`,
        });
        await maker.ok(maker.save(path, FIRST, holding(each, [quote(FIRST)])));
        const [{ id }] = await waiting(FIRST);
        for (const locale of LOCALES.slice(1)) {
          await maker.ok(
            maker.save(path, locale, holding(each, [{ ...quote(locale), id }]))
          );
        }
        // POPULATION CONTROL
        expect(rowsIn(each, await maker.read(path, FIRST))).toEqual([]);
        for (const locale of LOCALES) {
          expect(await waiting(locale), locale).toMatchObject([{ id }]);
        }

        await writer.ok(
          writer.save(
            path,
            FIRST,
            holding(each, [{ _componentType: "wrt_plain", id, words: "x" }])
          )
        );
        for (const by of [maker, writer]) {
          const [row, ...others] = await waiting(FIRST, by);
          expect(others).toEqual([]);
          expect(row).toMatchObject({
            _componentType: "wrt_plain",
            words: "x",
          });
          expect(row.id).not.toBe(id);
        }
        for (const locale of LOCALES) {
          for (const by of [maker, writer]) {
            for (const row of await waiting(locale, by)) {
              if (row._componentType !== "wrt_plain") continue;
              expect(row.note ?? null, locale).toBeNull();
            }
          }
        }
      }
    );
  }
);
