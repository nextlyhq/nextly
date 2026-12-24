/**
 * The unpublished text of a field holding one block, in each language, belongs to the block's field
 * group. A block holds the text of its own field group alone, waiting and live, whoever reads it;
 * and one whose text alone is edited in a language keeps every other one's.
 *
 * On the document, in a group and in a repeater's row; the block live, and in the waiting change
 * alone. On entries and Singles.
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
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { one, type Doc } from "./helpers/document-requests";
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

const PAGES = "one_block_pages";
const block = () => fieldGroup({ name: "block", components: [QUOTE, PLAIN] });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  access: { read: () => true },
  fields: [
    text({ name: "title" }),
    block(),
    group({ name: "box", fields: [block()] }),
    repeater({ name: "lines", fields: [text({ name: "label" }), block()] }),
  ],
};

const PLACES = ["the document", "a group", "a repeater's row"] as const;
const CASES = (["an entry", "a Single"] as const).flatMap(holder =>
  PLACES.flatMap(place =>
    [true, false].map(live => ({
      holder,
      place,
      live,
      was: live ? "live" : "waiting alone",
    }))
  )
);
type Case = (typeof CASES)[number];
const homeOf = (test: number, each: Case) =>
  `one_block_home_${String(test)}_${String(CASES.indexOf(each))}`;

describeEachDialect("one block's unpublished text", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    const homes = [0, 1, 2].flatMap(test =>
      CASES.filter(({ holder }) => holder === "a Single").map(each =>
        homeOf(test, each)
      )
    );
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

  /** `held` in the field at `place`, on the row `row` where a repeater's row holds it. */
  const holding = ({ place }: Case, held: Doc | null, row?: unknown): Doc => {
    if (place === "the document") return { block: held };
    if (place === "a group") return { box: { block: held } };
    return {
      lines: [{ ...(row === undefined ? {} : { id: row }), block: held }],
    };
  };
  const holderOf = ({ place }: Case, doc: Doc): Doc | undefined => {
    if (place === "the document") return doc;
    return one(place === "a group" ? doc.box : doc.lines);
  };
  const blockIn = (each: Case, doc: Doc) => one(holderOf(each, doc)?.block);

  /** A quote waiting in every language with its own text there, live before it or not. */
  async function started(test: number, each: Case) {
    const by = await requestsOf(t);
    const path = await liveDocument(
      by,
      each.holder === "an entry"
        ? { pages: PAGES }
        : { home: homeOf(test, each) },
      each.live ? holding(each, { ...quote("live"), note: "live" }) : {}
    );
    const before = await waiting(by.maker, path, FIRST);
    const row = () => (each.place === "a repeater's row" ? rowId : undefined);
    let rowId = each.live ? holderOf(each, before)?.id : undefined;
    const idOf = (doc: Doc) => blockIn(each, doc)?.id;
    await by.maker.ok(
      by.maker.save(
        path,
        FIRST,
        holding(each, quote(FIRST, idOf(before) ?? undefined), row())
      )
    );
    const first = await waiting(by.maker, path, FIRST);
    rowId = holderOf(each, first)?.id;
    for (const locale of OTHERS) {
      await by.maker.ok(
        by.maker.save(
          path,
          locale,
          holding(each, quote(locale, idOf(first) ?? undefined), row())
        )
      );
    }
    // The writer is shown the block, and its note in no language; the editor the note.
    for (const locale of LOCALES) {
      const seen = blockIn(each, await waiting(by.writer, path, locale));
      expect(seen, locale).toMatchObject({
        _componentType: QUOTE,
        words: `words ${locale}`,
      });
      expect(seen?.note ?? null, locale).toBeNull();
      expect(
        blockIn(each, await waiting(by.editor, path, locale)),
        locale
      ).toMatchObject({ note: `kept back ${locale}` });
    }
    return { by, path, row: row(), id: idOf(first) };
  }

  it.each(CASES)(
    "is of the block's own field group alone, waiting and live: in $place of $holder, $was",
    async each => {
      const { by, path, row, id } = await started(0, each);
      const own: Doc = { _componentType: PLAIN, words: "own" };
      if (each.place === "the document") {
        await by.writer.ok(by.writer.save(path, FIRST, holding(each, null)));
        for (const locale of LOCALES) {
          expect(
            blockIn(each, await waiting(by.writer, path, locale)) ?? null,
            locale
          ).toBeNull();
        }
        expect(id).toBeTruthy();
        own.id = id;
      }
      await by.writer.ok(by.writer.save(path, FIRST, holding(each, own, row)));

      const textsOf = (doc: Doc) => {
        const held = blockIn(each, doc);
        return [
          held?._componentType ?? null,
          held?.words ?? null,
          held?.note ?? null,
        ];
      };
      expect(textsOf(await waiting(by.writer, path, FIRST))).toEqual([
        PLAIN,
        "own",
        null,
      ]);
      for (const locale of OTHERS) {
        for (const who of ["writer", "editor"] as const) {
          expect
            .soft(
              textsOf(await waiting(by[who], path, locale)),
              `waiting in ${locale}, as shown to the ${who}`
            )
            .toEqual([PLAIN, null, null]);
        }
      }

      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      expect(textsOf(await by.visitor(path, FIRST))).toEqual([
        PLAIN,
        "own",
        null,
      ]);
      for (const locale of OTHERS) {
        expect
          .soft(
            textsOf(await by.visitor(path, locale)),
            `live in ${locale}, as shown to a visitor`
          )
          .toEqual([PLAIN, null, null]);
      }
    },
    60_000
  );

  it.each(CASES)(
    "stays in every other language where one's is edited: in $place of $holder, $was",
    async each => {
      const { by, path, row, id } = await started(1, each);
      await by.maker.ok(
        by.maker.save(
          path,
          FIRST,
          holding(
            each,
            { ...quote(FIRST, id ?? undefined), words: "edited" },
            row
          )
        )
      );
      expect(
        blockIn(each, await waiting(by.editor, path, FIRST))
      ).toMatchObject({ words: "edited" });
      for (const locale of OTHERS) {
        expect(
          blockIn(each, await waiting(by.editor, path, locale)),
          locale
        ).toMatchObject({
          _componentType: QUOTE,
          words: `words ${locale}`,
          note: `kept back ${locale}`,
        });
      }
    },
    60_000
  );

  it.each(CASES.filter(({ place, live }) => place !== "the document" && !live))(
    "waits for its block until its language is published: in $place of $holder",
    async each => {
      const { by, path, row } = await started(2, each);
      const put = async (block: Doc) =>
        by.maker.ok(by.maker.save(path, FIRST, holding(each, block, row)));
      const words = async (locale: string) =>
        blockIn(each, await waiting(by.editor, path, locale))?.words ?? null;
      const [FR, DE] = OTHERS;
      await put({ _componentType: PLAIN, words: "own" });
      expect([await words(FR), await words(DE)]).toEqual([null, null]);
      // Through a save of its language, and back with the block.
      await by.editor.ok(by.editor.save(path, FR, { title: "titre" }));
      await put(quote(FIRST));
      expect([await words(FR), await words(DE)]).toEqual([
        "words fr",
        "words de",
      ]);
      await put({ _componentType: PLAIN, words: "own" });
      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      await put(quote(FIRST));
      expect([await words(FR), await words(DE)]).toEqual([null, null]);
    },
    60_000
  );
});
