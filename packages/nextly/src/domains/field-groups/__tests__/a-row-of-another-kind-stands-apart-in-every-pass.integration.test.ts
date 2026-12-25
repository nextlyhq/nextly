/**
 * A row of another kind than the stored one under its id stands apart from it in every pass a save
 * makes: the rows a stored row holds in tables of their own stay with it and none is put in the
 * new row, and a held change holding such a row keeps the stored row beside it, so its publish
 * goes through. A version put back over such a row gives each language its own text again.
 *
 * On entries and Singles, in both storage layouts.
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

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "rsa-maker";
const WRITER = "rsa-writer";
const LOCALES = ["en", "fr", "de"] as const;
const FIRST = "en";
const notWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

const buttons = () =>
  fieldGroup({
    name: "buttons",
    components: ["rsa_button", "rsa_link"],
    repeatable: true,
  });
const blocks = () =>
  fieldGroup({
    name: "blocks",
    components: ["rsa_hero", "rsa_card"],
    repeatable: true,
  });
const fieldGroups = [
  // The url of either is not the writer's to change.
  ...["rsa_button", "rsa_link"].map(slug =>
    defineFieldGroup({
      slug,
      localized: true,
      fields: [
        text({ name: "label" }),
        text({ name: "url", localized: false, access: { update: notWriter } }),
      ],
    })
  ),
  defineFieldGroup({
    slug: "rsa_hero",
    localized: true,
    fields: [text({ name: "words" }), buttons()],
  }),
  defineFieldGroup({
    slug: "rsa_card",
    localized: true,
    fields: [text({ name: "words" }), buttons()],
  }),
];
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    blocks(),
    group({ name: "box", fields: [blocks()] }),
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
const TESTS = [
  "live",
  "held",
  "none live",
  "none held",
  "inner live",
  "inner held",
  "waiting",
  "restored",
] as const;
const singleOf = (n: number) => `rsa_home_${String(n)}`;

describeEachDialectAndStorage(
  "a row of another kind under a stored row's id",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: FIRST },
        fieldGroups,
        collections: [defineCollection({ slug: "rsa_pages", ...shape })],
        singles: Array.from({ length: CASES.length * TESTS.length }, (_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 240_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const hero = (words: string): Doc => ({
      _componentType: "rsa_hero",
      words,
      buttons: [
        { _componentType: "rsa_link", label: "first" },
        { _componentType: "rsa_button", label: "go", url: "kept" },
      ],
    });
    const holding = ({ place }: Case, rows: Doc[]): Doc =>
      place === "a container" ? { box: { blocks: rows } } : { blocks: rows };
    const rowsIn = ({ place }: Case, doc: Doc): Doc[] =>
      ((place === "a container" ? one(doc.box) : doc)?.blocks ?? []) as Doc[];

    /** A live document holding a hero, each language with its own words, and who saves it. */
    async function started(each: Case, test: (typeof TESTS)[number]) {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      const n = each.n * TESTS.length + TESTS.indexOf(test);
      const start = {
        title: FIRST,
        status: "published",
        ...holding(each, [
          { _componentType: "rsa_card", words: "first" },
          hero("en"),
        ]),
      };
      let target: Doc = { slug: singleOf(n) };
      let path = `singles/${singleOf(n)}`;
      if (each.holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/rsa_pages/entries?locale=en", start)
        );
        path = `collections/rsa_pages/entries/${String(id)}`;
        target = { collection: "rsa_pages", id };
      } else {
        await maker.ok(maker.save(path, FIRST, start));
      }
      // The row each case is of is stored after another, so a new row can be sent ahead of it.
      const [first, stored] = rowsIn(each, await maker.read(path, FIRST));
      for (const locale of LOCALES.slice(1)) {
        await maker.ok(
          maker.save(path, locale, {
            title: locale,
            status: "published",
            ...holding(each, [first, { ...stored, words: locale }]),
          })
        );
      }
      const rows = async (more = "", locale: string = FIRST) =>
        rowsIn(each, await maker.read(path, locale, more));
      /** A save trusted code makes, which no rule judges. */
      const trusted = (data: Doc) => {
        const asked = {
          ...target,
          data: { ...data, _overwrite: true },
          locale: FIRST,
          overrideAccess: true,
        };
        return each.holder === "an entry"
          ? t.nextly.update(asked as never)
          : t.nextly.updateSingle(asked as never);
      };
      return { maker, writer, path, first, stored, rows, trusted };
    }
    const kinds = (rows: Doc[]) =>
      rows.map(row => String(row._componentType)).sort();
    const heroOf = (rows: Doc[]) =>
      rows.find(row => row._componentType === "rsa_hero");
    /** The new card, which its writer gives the words "x". */
    const cardOf = (rows: Doc[]) => rows.find(row => row.words === "x");

    const ROUTED = (["live", "held"] as const).flatMap(route =>
      CASES.map(each => ({ ...each, route }))
    );
    /** The stored row as it was, its button's url with it. */
    const expectKept = (rows: Doc[], stored: Doc) => {
      const [, button] = stored.buttons as Doc[];
      const row = heroOf(rows);
      expect(row?.id).toBe(stored.id);
      expect(row?.buttons).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: button.id, url: "kept" }),
        ])
      );
    };
    const BESIDE = ["rsa_card", "rsa_card", "rsa_hero"];

    it.each(ROUTED)(
      "holds its own rows alone, sent under the ids of the stored row's, which stay with it: $place of $holder, saved $route",
      async ({ route, ...each }) => {
        const { maker, writer, path, first, stored, rows } = await started(
          each,
          route
        );
        const [, button] = stored.buttons as Doc[];
        const card = {
          _componentType: "rsa_card",
          id: stored.id,
          words: "x",
          buttons: [
            { _componentType: "rsa_button", id: button.id, label: "b" },
          ],
        };
        await writer.ok(
          writer.save(path, FIRST, {
            ...(route === "live" ? { status: "published" } : {}),
            ...holding(each, [card, first]),
          })
        );
        const check = (now: Doc[]) => {
          expect(kinds(now)).toEqual(BESIDE);
          const own = (cardOf(now)?.buttons ?? []) as Doc[];
          expect(own.map(row => row.label)).toEqual(["b"]);
          expect(own.map(row => row.url ?? null)).toEqual([null]);
          expectKept(now, stored);
        };
        if (route === "held") {
          check(await rows("&draft=1"));
          await maker.ok(maker.save(path, FIRST, { status: "published" }));
        }
        check(await rows());
      }
    );

    it.each(ROUTED)(
      "holds no row where its writer sends none: $place of $holder, saved $route",
      async ({ route, ...each }) => {
        const { maker, writer, path, first, stored, rows } = await started(
          each,
          `none ${route}`
        );
        const card = {
          _componentType: "rsa_card",
          id: stored.id,
          words: "x",
          buttons: [],
        };
        await writer.ok(
          writer.save(path, FIRST, {
            ...(route === "live" ? { status: "published" } : {}),
            ...holding(each, [card, first]),
          })
        );
        if (route === "held") {
          await maker.ok(maker.save(path, FIRST, { status: "published" }));
        }
        const now = await rows();
        expect(kinds(now)).toEqual(BESIDE);
        expect(cardOf(now)?.buttons).toEqual([]);
        expectKept(now, stored);
      }
    );

    it.each(ROUTED)(
      "holds nothing of the stored row where it is inside another row: $place of $holder, saved $route",
      async ({ route, ...each }) => {
        const { maker, writer, path, first, stored, rows } = await started(
          each,
          `inner ${route}`
        );
        const [link, button] = stored.buttons as Doc[];
        const added = { _componentType: "rsa_link", id: button.id, label: "x" };
        await writer.ok(
          writer.save(path, FIRST, {
            ...(route === "live" ? { status: "published" } : {}),
            ...holding(each, [first, { ...stored, buttons: [added, link] }]),
          })
        );
        if (route === "held") {
          await maker.ok(maker.save(path, FIRST, { status: "published" }));
        }
        const now = await rows();
        const inner = (heroOf(now)?.buttons ?? []) as Doc[];
        expect(kinds(inner)).toEqual(["rsa_button", "rsa_link", "rsa_link"]);
        const own = inner.find(row => row.label === "x");
        expect(own?._componentType).toBe("rsa_link");
        expect(own?.url ?? null).toBeNull();
        expectKept(now, stored);
      }
    );

    /**
     * A change trusted code saved, whose rows no rule judged: it holds a card under the stored
     * hero's id. Its writer then saves the card again.
     */
    async function savedOverWaiting(each: Case) {
      const at = await started(each, "waiting");
      const card = {
        _componentType: "rsa_card",
        id: at.stored.id,
        words: "waits",
        buttons: [],
      };
      await at.trusted(holding(each, [card, at.first]));
      // POPULATION CONTROL, and a read changes nothing: each finds the card under the hero's id.
      for (const _read of [1, 2]) {
        const waiting = await at.rows("&draft=1");
        expect(kinds(waiting)).toEqual(["rsa_card", "rsa_card"]);
        expect(waiting.map(row => row.id)).toContain(at.stored.id);
      }
      await at.writer.ok(
        at.writer.save(
          at.path,
          FIRST,
          holding(each, [{ ...card, words: "x" }, at.first])
        )
      );
      return at;
    }
    // A Single's container is held as the waiting change holds it, which has no hero.
    const heldAsItWaits = (each: Case) =>
      each.holder === "a Single" && each.place === "a container";

    it.each(CASES.filter(each => !heldAsItWaits(each)))(
      "in a change that already waits stands beside the stored row, and the change goes live: $place of $holder",
      async each => {
        const { writer, path, stored, rows } = await savedOverWaiting(each);
        const held = await rows("&draft=1");
        expect(kinds(held)).toEqual(BESIDE);
        expect(cardOf(held)?.id).not.toBe(stored.id);
        expectKept(held, stored);
        await writer.ok(writer.save(path, FIRST, { status: "published" }));
        const live = await rows();
        expect(kinds(live)).toEqual(BESIDE);
        expect(cardOf(live)?.buttons).toEqual([]);
        expectKept(live, stored);
      }
    );

    it.each(CASES.filter(heldAsItWaits))(
      "in a change that already waits is one row, and who may take the stored row away publishes it: $place of $holder",
      async each => {
        const { maker, writer, path, stored, rows } =
          await savedOverWaiting(each);
        const held = await rows("&draft=1");
        expect(kinds(held)).toEqual(["rsa_card", "rsa_card"]);
        expect(cardOf(held)?.id).not.toBe(stored.id);
        const refused = await writer.save(path, FIRST, { status: "published" });
        expect(refused.json).toMatchObject({
          error: { code: "VALIDATION_ERROR" },
        });
        expectKept(await rows(), stored);
        await maker.ok(maker.save(path, FIRST, { status: "published" }));
        expect(kinds(await rows())).toEqual(["rsa_card", "rsa_card"]);
      }
    );

    // Rows in tables of their own come back so where each language keeps its own text of them.
    const comesBack = (each: Case) =>
      perLanguageStorage || each.place === "a container";
    it.each(CASES.filter(comesBack))(
      "gives way to a version put back over it, each language's text with it: $place of $holder",
      async each => {
        const { maker, path, first, stored, rows, trusted } = await started(
          each,
          "restored"
        );
        const card = { _componentType: "rsa_card", id: stored.id, words: "x" };
        await trusted({
          status: "published",
          ...holding(each, [{ ...card, buttons: [] }, first]),
        });
        for (const locale of LOCALES) {
          const back = await maker.restore(path, locale, snapshot =>
            JSON.stringify(snapshot).includes("rsa_hero")
          );
          expect(back.status, JSON.stringify(back.json)).toBeLessThan(300);
          await maker.ok(maker.save(path, locale, { status: "published" }));
        }
        const ids = new Set<unknown>();
        for (const locale of LOCALES) {
          const now = heroOf(await rows("", locale));
          expect(now?.words, locale).toBe(locale);
          ids.add(now?.id);
        }
        expect(ids.size).toBe(1);
      }
    );
  }
);
