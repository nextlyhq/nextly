/**
 * A row of a list offering several field groups is the stored row of its own kind and id. One of
 * another kind is a new row under an id of its own: it holds what its writer sends and its field
 * group's create rules allow, as a row they add does, in every language, and the stored row is
 * judged as taken away. A stored row holding a value its writer may not change stays, under its
 * own id, beside the new one.
 *
 * In a container of the document, in one of an instance stored in its own table, and in a list
 * whose rows are stored in tables of their own; saved live, and held then published; on entries
 * and Singles, in both storage layouts, in three languages. Rows of one kind, in any order, and a
 * plain repeater's rows keep what their writer may not change.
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
  repeater,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "rko-maker";
const WRITER = "rko-writer";
const LOCALES = ["en", "fr", "de"] as const;
type Caller = { user?: { id?: string } | null };
const notWriter = ({ user }: Caller) => user?.id !== WRITER;

const items = () =>
  fieldGroup({
    name: "items",
    components: ["rko_quote", "rko_plain", "rko_seal"],
    repeatable: true,
  });
/** A field holding one instance of any of the kinds. */
const lone = () =>
  fieldGroup({
    name: "lone",
    components: ["rko_quote", "rko_plain", "rko_seal"],
  });
const box = () =>
  group({
    name: "box",
    fields: [
      items(),
      lone(),
      repeater({
        name: "lines",
        fields: [
          text({ name: "words" }),
          text({ name: "note", access: { update: notWriter } }),
        ],
      }),
    ],
  });
const fieldGroups = [
  // Its note is not shown to the writer.
  defineFieldGroup({
    slug: "rko_quote",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: { read: notWriter } }),
    ],
  }),
  // Its note is shown to the writer, who may not change it, and its mark is not theirs to set.
  defineFieldGroup({
    slug: "rko_plain",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "note", access: { update: notWriter } }),
      text({ name: "mark", access: { create: notWriter } }),
    ],
  }),
  // A row of it the writer may not take away while it holds a seal.
  defineFieldGroup({
    slug: "rko_seal",
    localized: true,
    fields: [
      text({ name: "words" }),
      text({ name: "seal", access: { update: notWriter } }),
    ],
  }),
  // Stored in its own table where a document holds it directly.
  defineFieldGroup({
    slug: "rko_lead",
    localized: true,
    fields: [text({ name: "words" }), box()],
  }),
];
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    box(),
    fieldGroup({ name: "lead", component: "rko_lead" }),
    items(),
    lone(),
  ],
};

const HOLDERS = ["an entry", "a Single"] as const;
const PLACES = [
  "a container of the document",
  "a container of an instance in its own table",
  "a list of rows in tables of their own",
] as const;
const ROUTES = ["saved live", "held, then published"] as const;
interface Case {
  holder: (typeof HOLDERS)[number];
  place: (typeof PLACES)[number];
  route: (typeof ROUTES)[number];
  n: number;
}
const CASES: Case[] = HOLDERS.flatMap(holder =>
  PLACES.flatMap(place => ROUTES.map(route => ({ holder, place, route })))
).map((each, n) => ({ ...each, n }));
/** Each test's own Single for each case. */
const TESTS = [
  "another kind",
  "sent values",
  "same kind",
  "kept",
  "again",
  "restored",
  "removed",
  "lone",
] as const;
type Test = (typeof TESTS)[number];
const singleOf = (n: number) => `rko_home_${String(n)}`;
const FIRST = "en";

describeEachDialectAndStorage(
  "a row of a list of several kinds",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: FIRST },
        fieldGroups,
        collections: [defineCollection({ slug: "rko_pages", ...shape })],
        singles: Array.from({ length: CASES.length * TESTS.length }, (_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const holding = ({ place }: Case, content: Doc): Doc => {
      if (place === "a container of the document") return { box: content };
      return place === "a list of rows in tables of their own"
        ? content
        : { lead: { words: "lead", box: content } };
    };
    const contentIn = ({ place }: Case, doc: Doc): Doc => {
      if (place === "a container of the document") return doc.box as Doc;
      return place === "a list of rows in tables of their own"
        ? doc
        : (one(doc.lead)?.box as Doc);
    };

    /**
     * The document of one case, holding `content` with each language's own words and note, and how
     * its writer saves it by the case's route.
     */
    async function started(each: Case, test: Test, content: Doc) {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      const start = { title: FIRST, status: "published" };
      const single = each.n * TESTS.length + TESTS.indexOf(test);
      let path = `singles/${singleOf(single)}`;
      if (each.holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/rko_pages/entries?locale=en", {
            ...start,
            ...holding(each, content),
          })
        );
        path = `collections/rko_pages/entries/${String(id)}`;
      } else {
        await maker.ok(
          maker.save(path, FIRST, { ...start, ...holding(each, content) })
        );
      }
      const given = contentIn(each, await maker.read(path, FIRST));
      const rows = given.items as Doc[];
      for (const locale of LOCALES.slice(1)) {
        await maker.ok(
          maker.save(path, locale, {
            title: locale,
            status: "published",
            ...holding(each, {
              ...(given.lines === undefined ? {} : { lines: given.lines }),
              items: rows.map(row => ({
                ...row,
                ...(row.words
                  ? { words: `${locale} ${String(row.words)}` }
                  : {}),
                ...(row.note ? { note: `${locale} ${String(row.note)}` } : {}),
              })),
            }),
          })
        );
      }
      const itemsIn = async (locale: string, by = maker) =>
        contentIn(each, await by.read(path, locale)).items as Doc[];
      const publish = async () => {
        await maker.ok(maker.save(path, FIRST, { status: "published" }));
      };
      const hold = async (sent: Doc) => {
        await writer.ok(writer.save(path, FIRST, holding(each, sent)));
      };
      const save = async (sent: Doc) => {
        if (each.route === "held, then published") {
          await hold(sent);
          await publish();
          return;
        }
        await writer.ok(
          writer.save(path, FIRST, {
            status: "published",
            ...holding(each, sent),
          })
        );
      };
      return { maker, writer, path, given, rows, itemsIn, save, hold, publish };
    }

    const quote = { _componentType: "rko_quote", words: "q", note: "theirs" };
    const plain = { _componentType: "rko_plain", words: "x" };

    /** Each case's rows in each language, by whoever reads them, once the writer sent another kind. */
    const seen = new Map<number, Promise<Map<string, Doc[]>>>();
    async function sentAnotherKind(each: Case): Promise<Map<string, Doc[]>> {
      const { maker, writer, itemsIn, save, rows } = await started(
        each,
        "another kind",
        { items: [quote] }
      );
      // POPULATION CONTROL: each language holds a note of the stored row its writer is not shown.
      for (const locale of LOCALES) {
        expect((await itemsIn(locale))[0].note).toMatch(/theirs$/);
        expect((await itemsIn(locale, writer))[0]).not.toHaveProperty("note");
      }
      await save({ items: [{ ...plain, id: rows[0].id, mark: "sent" }] });
      const answers = new Map<string, Doc[]>();
      for (const locale of LOCALES) {
        answers.set(locale, [
          ...(await itemsIn(locale, maker)),
          ...(await itemsIn(locale, writer)),
        ]);
      }
      return answers;
    }
    const answered = (each: Case) => {
      const known = seen.get(each.n) ?? sentAnotherKind(each);
      seen.set(each.n, known);
      return known;
    };

    it.each(
      LOCALES.flatMap(locale => CASES.map(each => ({ ...each, locale })))
    )(
      "of another kind than the stored one holds no note its writer did not send, in $locale: $place of $holder, $route",
      async ({ locale, ...each }) => {
        const items = (await answered(each)).get(locale) ?? [];
        expect(items.map(row => row._componentType)).toEqual([
          "rko_plain",
          "rko_plain",
        ]);
        expect(items.map(row => row.note ?? null)).toEqual([null, null]);
      }
    );

    it.each(CASES)(
      "of another kind is judged by its create rules: $place of $holder, $route",
      async each => {
        const items = (await answered(each)).get(FIRST) ?? [];
        expect(items.map(row => row.words)).toEqual(["x", "x"]);
        expect(items.map(row => row.mark ?? null)).toEqual([null, null]);
      }
    );

    it.each(CASES)(
      "of another kind holds what its create rules let its writer send, under an id of its own: $place of $holder, $route",
      async each => {
        const { itemsIn, save, rows } = await started(each, "sent values", {
          items: [quote],
        });
        await save({ items: [{ ...plain, id: rows[0].id, note: "sent" }] });
        const items = await itemsIn(FIRST);
        expect(items).toMatchObject([{ ...plain, note: "sent" }]);
        expect(items[0].id).toEqual(expect.any(String));
        expect(items[0].id).not.toBe(rows[0].id);
      }
    );

    it.each(CASES)(
      "of the same kind keeps what its writer may not change, in any order: $place of $holder, $route",
      async each => {
        const row = (words: string) => ({
          ...plain,
          words,
          note: `note ${words}`,
          mark: `mark ${words}`,
        });
        const inContainer =
          each.place !== "a list of rows in tables of their own";
        const { maker, path, itemsIn, save, rows, given } = await started(
          each,
          "same kind",
          {
            items: [row("one"), row("two")],
            ...(inContainer
              ? {
                  lines: [
                    { words: "one", note: "line one" },
                    { words: "two", note: "line two" },
                  ],
                }
              : {}),
          }
        );
        const lines = (given.lines ?? []) as Doc[];
        const [first, second] = lines;
        await save({
          items: [
            { ...rows[1], words: "TWO", note: "sent" },
            { ...rows[0], words: "ONE", note: "sent" },
          ],
          ...(inContainer
            ? {
                lines: [
                  { ...second, words: "TWO", note: "sent" },
                  { ...first, words: "ONE", note: "sent" },
                ],
              }
            : {}),
        });
        expect(await itemsIn(FIRST)).toMatchObject([
          { id: rows[1].id, words: "TWO", note: "note two", mark: "mark two" },
          { id: rows[0].id, words: "ONE", note: "note one", mark: "mark one" },
        ]);
        if (inContainer) {
          const now = contentIn(each, await maker.read(path, FIRST));
          expect(now.lines).toMatchObject([
            { id: second.id, words: "TWO", note: "line two" },
            { id: first.id, words: "ONE", note: "line one" },
          ]);
        }
      }
    );

    it.each(CASES)(
      "stays beside one of another kind where its writer may not take it away, each under its own id: $place of $holder, $route",
      async each => {
        const { itemsIn, save, rows } = await started(each, "kept", {
          items: [
            { ...plain, words: "first" },
            { _componentType: "rko_seal", words: "s", seal: "kept" },
          ],
        });
        // The new row sent before the place of the stored one.
        await save({ items: [{ ...plain, id: rows[1].id }, rows[0]] });
        for (const locale of LOCALES) {
          const items = await itemsIn(locale);
          expect(
            items.filter(row => row._componentType === "rko_seal"),
            locale
          ).toMatchObject([{ id: rows[1].id, seal: "kept" }]);
          expect(items, locale).toHaveLength(3);
          expect(new Set(items.map(row => row.id)).size, locale).toBe(3);
        }
        expect((await itemsIn(FIRST)).map(row => row.words).sort()).toEqual([
          "first",
          "s",
          "x",
        ]);
      }
    );

    it.each(CASES.filter(each => each.route === "held, then published"))(
      "of another kind is one row through a change held twice and published: $place of $holder",
      async each => {
        const { maker, path, itemsIn, hold, publish, rows } = await started(
          each,
          "again",
          { items: [quote] }
        );
        const heldIds = async () =>
          (
            contentIn(each, await maker.read(path, FIRST, "&draft=1"))
              .items as Doc[]
          ).map(row => row.id);
        await hold({ items: [{ ...plain, id: rows[0].id }] });
        const [once] = await heldIds();
        expect(once).not.toBe(rows[0].id);
        // Sent again as before, by a client that did not read the answer, then as it is held.
        await hold({ items: [{ ...plain, id: rows[0].id, words: "y" }] });
        expect(await heldIds()).toEqual([once]);
        await hold({ items: [{ ...plain, id: once, words: "z" }] });
        expect(await heldIds()).toEqual([once]);
        await publish();
        const live = await itemsIn(FIRST);
        expect(live).toHaveLength(1);
        expect(live).toMatchObject([{ ...plain, words: "z" }]);
        // Where drafts are kept whole, a new row in a table of its own is given its id as it goes
        // live, as any new row there is.
        if (
          perLanguageStorage ||
          each.place !== "a list of rows in tables of their own"
        ) {
          expect(live[0].id).toBe(once);
        }
      }
    );

    it.each(CASES)(
      "takes nothing of the stored one where a field's one instance is of another kind, by itself or in a list: $place of $holder, $route",
      async each => {
        const { maker, path, save } = await started(each, "lone", {
          items: [],
          lone: quote,
        });
        const loneIn = async () =>
          one(contentIn(each, await maker.read(path, FIRST)).lone);
        for (const named of [true, false]) {
          for (const inList of [true, false]) {
            const how = `${named ? "under its id" : "without an id"}, ${inList ? "in a list" : "by itself"}`;
            await maker.ok(
              maker.save(path, FIRST, {
                status: "published",
                ...holding(each, { items: [], lone: quote }),
              })
            );
            const stored = await loneIn();
            expect(stored, how).toMatchObject(quote);
            const sent = {
              ...plain,
              ...(named && stored?.id ? { id: stored.id } : {}),
            };
            await save({ items: [], lone: inList ? [sent] : sent });
            const now = await loneIn();
            expect(now, how).toMatchObject(plain);
            expect(now?.note ?? null, how).toBeNull();
          }
        }
      }
    );

    // Rows in tables of their own come back so where each language keeps its own text of them.
    const comesBack = (each: Case, test: Test) =>
      each.route === "saved live" &&
      (perLanguageStorage ||
        test === "removed" ||
        each.place !== "a list of rows in tables of their own");
    it.each(
      (["restored", "removed"] as const).flatMap(test =>
        CASES.filter(each => comesBack(each, test)).map(each => ({
          ...each,
          test,
          how:
            test === "restored"
              ? "a row of another kind took its id"
              : "it was removed",
        }))
      )
    )(
      "comes back with its text in every language from a version, after $how: $place of $holder",
      async ({ test, how: _how, ...each }) => {
        const { maker, path, itemsIn, rows } = await started(each, test, {
          items: [quote],
        });
        await maker.ok(
          maker.save(path, FIRST, {
            status: "published",
            ...holding(each, {
              items: test === "removed" ? [] : [{ ...plain, id: rows[0].id }],
            }),
          })
        );
        for (const locale of LOCALES) {
          const restored = await maker.restore(path, locale, snapshot =>
            JSON.stringify(snapshot).includes("rko_quote")
          );
          expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(
            300
          );
          await maker.ok(maker.save(path, locale, { status: "published" }));
        }
        const text = (locale: string, words: string) =>
          locale === FIRST ? words : `${locale} ${words}`;
        for (const locale of LOCALES) {
          expect(
            (await itemsIn(locale)).filter(
              row => row._componentType === "rko_quote"
            ),
            locale
          ).toMatchObject([
            {
              id: rows[0].id,
              words: text(locale, "q"),
              note: text(locale, "theirs"),
            },
          ]);
        }
      }
    );
  }
);
