/**
 * A row sent under the id of a stored row of another kind is given an id no other row it is sent
 * beside has: sent again beside the row an earlier save stored it as, it is one more row, and that
 * one keeps its id, the values its writer may not change and each language's text. The same two
 * sent again are the same two rows. Two rows sent under one id are told as any two are: refused
 * where rows are stored in tables of their own, and each kept, under an id of its own, in a
 * container.
 *
 * The row of another kind live, or held by a waiting change alone; saved live and held; the new row
 * sent first and last; in three languages, on entries and Singles, in both storage layouts.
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

const MAKER = "rid-maker";
const WRITER = "rid-writer";
const LOCALES = ["en", "fr", "de"] as const;
const FIRST = "en";
const notWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

const fieldGroups = [
  // Its note is not shown to the writer, who may not take its seal away.
  defineFieldGroup({
    slug: "rid_hero",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: { read: notWriter } }),
      text({ name: "seal", localized: false, access: { update: notWriter } }),
    ],
  }),
  // Its note is shown to the writer, who may not change it.
  defineFieldGroup({
    slug: "rid_card",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: { update: notWriter } }),
    ],
  }),
];
const items = () =>
  fieldGroup({
    name: "items",
    components: ["rid_hero", "rid_card"],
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
/** Where the row of another kind is, and how the saves are made. */
const ROUTES = [
  { route: "live, saved live", waits: false, held: false },
  { route: "live, saved held", waits: false, held: true },
  { route: "in the waiting change alone", waits: true, held: true },
] as const;
const ORDERS = ["first", "last"] as const;
interface Case {
  holder: (typeof HOLDERS)[number];
  place: (typeof PLACES)[number];
  route: string;
  waits: boolean;
  held: boolean;
}
const CASES: Case[] = HOLDERS.flatMap(holder =>
  PLACES.flatMap(place => ROUTES.map(route => ({ holder, place, ...route })))
);
const PAIRS = CASES.flatMap(each => ORDERS.map(order => ({ ...each, order })));
const SINGLES = PAIRS.length + CASES.length * 2;
const singleOf = (n: number) => `rid_home_${String(n)}`;

describeEachDialectAndStorage(
  "a row sent under the id of one of another kind",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let nextSingle = 0;

    beforeAll(async () => {
      nextSingle = 0;
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: FIRST },
        fieldGroups,
        collections: [defineCollection({ slug: "rid_pages", ...shape })],
        singles: Array.from({ length: SINGLES }, (_, n) =>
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

    /** A document live in every language, holding a hero live or in its waiting change alone. */
    async function started(each: Case) {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      const start = { title: FIRST, status: "published" };
      let path = "";
      if (each.holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/rid_pages/entries?locale=en", start)
        );
        path = `collections/rid_pages/entries/${String(id)}`;
      } else {
        path = `singles/${singleOf(nextSingle++)}`;
        await maker.ok(maker.save(path, FIRST, start));
      }
      for (const locale of LOCALES.slice(1)) {
        await maker.ok(
          maker.save(path, locale, { title: locale, status: "published" })
        );
      }
      const read = async (held: boolean, locale: string = FIRST, by = maker) =>
        rowsIn(each, await by.read(path, locale, held ? "&draft=1" : ""));
      /** Saves `rows` in every language, each with its own words and note. */
      const everywhere = async (held: boolean, rows: Doc[]) => {
        for (const locale of LOCALES) {
          const own = rows.map(row => ({
            ...row,
            words: `${String(row.words)} ${locale}`,
            ...(row.note ? { note: `${String(row.note)} ${locale}` } : {}),
          }));
          await maker.ok(
            maker.save(path, locale, {
              ...(held ? {} : { status: "published" }),
              ...holding(each, own),
            })
          );
          if (locale !== FIRST) continue;
          const given = await read(held);
          rows = rows.map((row, at) => ({ ...row, id: given[at].id }));
        }
        return rows;
      };
      const [hero] = await everywhere(each.waits, [
        {
          _componentType: "rid_hero",
          words: "hero",
          note: "hidden",
          seal: "s",
        },
      ]);
      const save = (rows: Doc[], by = writer) =>
        by.save(path, FIRST, {
          ...(each.held ? {} : { status: "published" }),
          ...holding(each, rows),
        });
      return { maker, writer, path, hero, read, everywhere, save };
    }
    const card = (id: unknown, words: string, more: Doc = {}) => ({
      _componentType: "rid_card",
      id,
      words,
      ...more,
    });
    const idsOf = (rows: Doc[]) => rows.map(row => row.id);

    it.each(PAIRS)(
      "is one more row beside the one it was saved as before, which keeps its own values and text, sent $order: $place of $holder, the other kind $route",
      async ({ order, ...each }) => {
        const { maker, writer, hero, read, save, path } = await started(each);
        // Saved once by who may give the card its note, in every language.
        // The row of another kind, where it is live, sent beside it as it is.
        const besides = each.waits ? [] : await read(each.held);
        await maker.ok(
          save(
            [card(hero.id, "saved en", { note: "own en" }), ...besides],
            maker
          )
        );
        const saved = (await read(each.held)).find(
          row => row.words === "saved en"
        );
        expect(saved?.id).not.toBe(hero.id);
        for (const locale of LOCALES.slice(1)) {
          const shown = (await read(each.held, locale)).filter(
            row => row.id !== saved?.id
          );
          await maker.ok(
            maker.save(path, locale, {
              ...(each.held ? {} : { status: "published" }),
              ...holding(each, [
                card(saved?.id, `saved ${locale}`, { note: `own ${locale}` }),
                ...shown,
              ]),
            })
          );
        }

        const others = (await read(each.held)).filter(
          row => row.id !== saved?.id
        );
        const pair = (words: string) => {
          const added = card(hero.id, words);
          const kept = { ...saved, words: "kept" };
          return order === "first" ? [added, kept] : [kept, added];
        };
        await writer.ok(save([...pair("again"), ...others]));
        const after = await read(each.held);
        expect(after).toHaveLength(others.length + 2);
        expect(new Set(idsOf(after)).size).toBe(after.length);
        const added = after.find(row => row.words === "again");
        expect(added?.note ?? null).toBeNull();
        expect(after.find(row => row.words === "kept")).toMatchObject({
          id: saved?.id,
          note: "own en",
        });

        for (const locale of LOCALES.slice(1)) {
          for (const by of [maker, writer]) {
            const rows = await read(each.held, locale, by);
            expect(rows.find(row => row.id === saved?.id)).toMatchObject({
              words: `saved ${locale}`,
              note: `own ${locale}`,
            });
            if (each.waits) continue;
            // Beside a live row of another kind, in a language nobody gave it any text in.
            const own = rows.find(row => row.id === added?.id);
            expect(own?.words ?? null, locale).toBeNull();
            expect(own?.note ?? null, locale).toBeNull();
          }
        }

        // The same two sent once more are the same two rows.
        await writer.ok(save([...pair("once more"), ...others]));
        const again = await read(each.held);
        expect(again).toHaveLength(after.length);
        const sentAgain = again.find(row => row.words === "once more");
        expect(sentAgain?.note ?? null).toBeNull();
        expect(again.find(row => row.words === "kept")).toMatchObject({
          id: saved?.id,
          note: "own en",
        });
        // A new row in a table of its own is given its id as it is saved live.
        if (each.held || each.place === "a container") {
          expect(new Set(idsOf(again))).toEqual(new Set(idsOf(after)));
          expect(sentAgain?.id).toBe(added?.id);
        }
        if (!each.held) return;
        await maker.ok(maker.save(path, FIRST, { status: "published" }));
        const live = await read(false);
        expect(live.map(row => row.words).sort()).toEqual(
          again.map(row => row.words).sort()
        );
        expect(live.find(row => row.words === "kept")?.note).toBe("own en");
      }
    );

    it.each(CASES)(
      "is told as any row is where two are sent under it: $place of $holder, the other kind $route",
      async each => {
        const { writer, hero, read, save } = await started(each);
        const before = await read(each.held);
        const answer = await save([
          card(hero.id, "one"),
          card(hero.id, "two"),
          before[0],
        ]);
        const after = await read(each.held);
        if (each.place !== "a container") {
          expect(answer.status).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("ROW_ID_REPEATED");
          expect(after).toEqual(before);
          return;
        }
        await writer.ok(Promise.resolve(answer));
        expect(after.map(row => row.words).sort()).toEqual([
          "hero en",
          "one",
          "two",
        ]);
        expect(new Set(idsOf(after)).size).toBe(3);
      }
    );

    it.each(CASES.filter(({ held, waits }) => held && !waits))(
      "holds no text of a row taken out of the waiting change before: $place of $holder, the other kind $route",
      async each => {
        const { maker, writer, path, hero, read } = await started(each);
        // Taken out by who may, and another kind added under its id later.
        await maker.ok(maker.save(path, FIRST, holding(each, [])));
        await writer.ok(
          writer.save(path, FIRST, holding(each, [card(hero.id, "new")]))
        );
        for (const locale of LOCALES) {
          for (const by of [maker, writer]) {
            const own = (await read(true, locale, by)).filter(
              row => row._componentType === "rid_card"
            );
            expect(
              own.map(row => row.note ?? null),
              locale
            ).toEqual(own.map(() => null));
          }
        }
      }
    );
  }
);
