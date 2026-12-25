/**
 * A row's unpublished text in each language belongs to the row's field group. A row holds the text
 * of its own field group alone, waiting and live, whoever reads it; and a row put back has its text
 * in every language.
 *
 * In a list of rows in tables of their own and in a container, on entries and Singles.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineSingle,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import type { Doc } from "./helpers/document-requests";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  PLAIN,
  quote,
  QUOTE,
  requestsOf,
  waiting,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "row_text_pages";
const items = () =>
  fieldGroup({ name: "items", components: [QUOTE, PLAIN], repeatable: true });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  access: { read: () => true },
  fields: [
    text({ name: "title" }),
    items(),
    group({ name: "box", fields: [items()] }),
  ],
};

const CASES = (["an entry", "a Single"] as const).flatMap(holder =>
  (["a list in tables of its own", "a list in a container"] as const).map(
    place => ({ holder, place })
  )
);
type Case = (typeof CASES)[number];
/** Each test's Single is one of its own: two tests a case. */
const homeOf = (test: number, each: Case) =>
  `row_text_home_${String(test)}_${String(CASES.indexOf(each))}`;

describeEachDialect("a row's unpublished text", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    const homes = [0, 1].flatMap(test => CASES.map(each => homeOf(test, each)));
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: noteGroups,
      collections: [defineCollection({ slug: PAGES, ...shape })],
      singles: homes.map(slug => defineSingle({ slug, ...shape })),
    });
    await peopleOf(t, [PAGES, ...homes]);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const holding = ({ place }: Case, rows: Doc[]): Doc =>
    place === "a list in a container"
      ? { box: { items: rows } }
      : { items: rows };
  const rowsIn = ({ place }: Case, doc: Doc): Doc[] =>
    ((place === "a list in a container" ? (doc.box as Doc | null) : doc)
      ?.items ?? []) as Doc[];

  /** A waiting change that held a quote in every language, and holds none. */
  async function without(test: number, each: Case) {
    const by = await requestsOf(t);
    const path = await liveDocument(
      by,
      each.holder === "an entry"
        ? { pages: PAGES }
        : { home: homeOf(test, each) },
      holding(each, [])
    );
    await by.maker.ok(
      by.maker.save(path, FIRST, holding(each, [quote(FIRST)]))
    );
    // The writer is shown the row and its id, and its note in no language; the editor the note.
    const [{ id }] = rowsIn(each, await waiting(by.writer, path, FIRST));
    for (const locale of OTHERS) {
      await by.maker.ok(
        by.maker.save(path, locale, holding(each, [quote(locale, id)]))
      );
    }
    for (const locale of LOCALES) {
      const [seen] = rowsIn(each, await waiting(by.writer, path, locale));
      expect(seen, locale).toMatchObject({ id, words: `words ${locale}` });
      expect(seen.note ?? null, locale).toBeNull();
      expect(
        rowsIn(each, await waiting(by.editor, path, locale)),
        locale
      ).toMatchObject([{ id, note: `kept back ${locale}` }]);
    }
    await by.writer.ok(by.writer.save(path, FIRST, holding(each, [])));
    for (const locale of LOCALES) {
      expect(
        rowsIn(each, await waiting(by.writer, path, locale)),
        locale
      ).toEqual([]);
    }
    return { by, path, id };
  }

  it.each(CASES)(
    "is of the row's own field group alone, waiting and live: $place of $holder",
    async each => {
      const { by, path, id } = await without(0, each);
      await by.writer.ok(
        by.writer.save(
          path,
          FIRST,
          holding(each, [{ _componentType: PLAIN, id, words: "own" }])
        )
      );
      expect(rowsIn(each, await waiting(by.writer, path, FIRST))).toMatchObject(
        [{ _componentType: PLAIN, words: "own" }]
      );
      const texts = (rows: Doc[]) =>
        rows.map(row => [
          row._componentType,
          row.words ?? null,
          row.note ?? null,
        ]);
      for (const locale of OTHERS) {
        for (const who of ["writer", "editor"] as const) {
          expect
            .soft(
              // A row no language's text is on yet may not be shown in another one at all.
              texts(rowsIn(each, await waiting(by[who], path, locale))).filter(
                ([, words, note]) => words !== null || note !== null
              ),
              `waiting in ${locale}, as shown to the ${who}`
            )
            .toEqual([]);
        }
      }

      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      expect(texts(rowsIn(each, await by.visitor(path, FIRST)))).toEqual([
        [PLAIN, "own", null],
      ]);
      for (const locale of OTHERS) {
        expect
          .soft(
            texts(rowsIn(each, await by.visitor(path, locale))),
            `live in ${locale}, as shown to a visitor`
          )
          .toEqual([[PLAIN, null, null]]);
      }
    },
    60_000
  );

  it.each(CASES)(
    "is there in every language where the row is put back: $place of $holder",
    async each => {
      const { by, path, id } = await without(1, each);
      await by.maker.ok(
        by.maker.save(path, FIRST, holding(each, [quote(FIRST, id)]))
      );
      for (const locale of LOCALES) {
        expect(
          rowsIn(each, await waiting(by.editor, path, locale)),
          locale
        ).toMatchObject([
          { id, words: `words ${locale}`, note: `kept back ${locale}` },
        ]);
        const [seen] = rowsIn(each, await waiting(by.writer, path, locale));
        expect(seen.note ?? null, locale).toBeNull();
      }
    },
    60_000
  );
});
