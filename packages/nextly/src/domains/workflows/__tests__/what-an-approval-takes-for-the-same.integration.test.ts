/**
 * Two values written differently that an approval takes for the same, and those it doesn't.
 *
 * An approved change is compared with what goes live by the definitions, so a value counts as
 * unchanged only where its write or its read makes the two one. Every pair is asked both ways: the
 * change approved with one, published as it stands, and saved with the other after the approval.
 * Where nothing makes them one, a reader is given one or the other, so the second is a change
 * nobody approved: refused, and the live page stays as it was. The plausible broken version takes
 * every empty value for no value.
 *
 * Asked where a value may stand: on the page's own row, on a field group's row, in a group's JSON,
 * and in a field group held in a group, which is stored as it was sent. How a date's fraction is
 * kept differs by database, and is asked in `an-approved-change-goes-live-as-approved`.
 *
 * Every site keeps its texts per language, one with no languages set up among them, so every pair is
 * asked on that one too, and the pairs of texts wherever the page or its field groups are translated.
 */
import { randomUUID } from "node:crypto";

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  checkbox,
  chips,
  date,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  number,
  relationship,
  repeater,
  select,
  text,
  upload,
} from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import { reviewWorkflow } from "../preset";

import { submitAndApprove } from "./helpers/submit-and-approve";

vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});
perLanguageStorageSuite();

/** Where a value stands on the page. */
const PLACES = {
  page: (value: Doc): Doc => value,
  row: (value: Doc): Doc => ({ own: { mark: 1, ...value } }),
  json: (value: Doc): Doc => ({ box: { mark: 1, ...value } }),
  held: (value: Doc): Doc => ({ hold: { kept: { mark: 1, ...value } } }),
};
type Place = keyof typeof PLACES;

/** The entries links are made to. */
interface Linked {
  one: Doc;
  other: Doc;
}
/** What a value may name: those, and the id the admin gives a new row or field group. */
type Named = Linked & { newId: string };
type Value = Doc | ((named: Named) => Doc);

interface Pair {
  what: string;
  /** The two, each as the fields it is sent in. */
  one: Value;
  other: Value;
  same: readonly Place[];
  different: readonly Place[];
  /** Asked of a Single too, whose version is recorded as it is read back. */
  ofSingle?: true;
  /** Asked from `one` to `other` alone. */
  oneWay?: true;
  /** The databases it is asked on, all of them where absent. */
  on?: readonly TestDialect[];
  /** Where SQLite alone can be asked: the other databases' write fails for one of the two. */
  sqliteAlone?: Place;
}

const EVERYWHERE = Object.keys(PLACES) as Place[];
const none = (field: string, empty: unknown): Pick<Pair, "one" | "other"> => ({
  one: { [field]: null },
  other: { [field]: empty },
});
const row = (value: Doc): Doc => ({ lines: [{ id: "a", mark: 1, ...value }] });

/** An empty text: one kept per language is read as none, and one every language shares is not. */
const TEXTS: Pair[] = [
  {
    what: "no text and an empty one",
    ...none("words", ""),
    same: EVERYWHERE,
    different: [],
    ofSingle: true,
  },
  {
    what: "a text left out of a row and an empty one",
    one: row({}),
    other: row({ words: "" }),
    same: EVERYWHERE,
    different: [],
    ofSingle: true,
  },
  {
    what: "no text and one",
    ...none("words", "unseen"),
    same: [],
    different: EVERYWHERE,
  },
  {
    what: "a text left out of a row and one",
    one: row({}),
    other: row({ words: "unseen" }),
    same: [],
    different: EVERYWHERE,
    ofSingle: true,
  },
  {
    what: "no text every language shares and an empty one",
    ...none("shared", ""),
    same: [],
    different: ["page", "row", "json"],
  },
  {
    what: "no text and an empty one, in a group every language shares",
    one: { whole: { words: null } },
    other: { whole: { words: "" } },
    same: [],
    different: ["page", "row"],
  },
];

const PAIRS: Pair[] = [
  // No value and an empty list: the rows of a field group alone are read as a list with none.
  ...["picks", "links", "files", "lines"].map(
    (field): Pair => ({
      what: `no ${field} and an empty list`,
      ...none(field, []),
      same: [],
      different: ["page", "row"],
    })
  ),
  ...["texts", "numbers", "tags"].map(
    (field): Pair => ({
      what: `no ${field} and an empty list`,
      ...none(field, []),
      same: [],
      different: ["page", "json"],
    })
  ),
  {
    what: "no leaves and an empty list",
    ...none("leaves", []),
    same: ["page", "row"],
    different: ["json"],
    ofSingle: true,
  },
  {
    what: "no field group of several kinds and an empty list",
    ...none("kind", []),
    same: ["page", "row"],
    different: ["json", "held"],
    ofSingle: true,
  },
  {
    what: "a field group of several kinds, by itself and in a list",
    one: { kind: { _componentType: "leaf", mark: 2 } },
    other: { kind: [{ _componentType: "leaf", mark: 2 }] },
    same: ["page", "row"],
    different: [],
    ofSingle: true,
  },
  // With the id the admin gives a new one, as in JSON its save gives one to one in a list.
  {
    what: "a new field group of several kinds, by itself and in a list",
    one: ({ newId }) => ({
      kind: { id: newId, _componentType: "leaf", mark: 2 },
    }),
    other: ({ newId }) => ({
      kind: [{ id: newId, _componentType: "leaf", mark: 2 }],
    }),
    same: EVERYWHERE,
    different: [],
    ofSingle: true,
  },
  {
    what: "no link and an empty list, where one is held",
    ...none("link", []),
    same: ["page", "row", "json"],
    different: ["held"],
  },
  ...TEXTS,
  {
    what: "no choice and an empty text",
    ...none("pick", ""),
    same: [],
    different: ["page", "row", "json"],
  },
  {
    what: "a choice left out of a row and none",
    one: row({}),
    other: row({ pick: null }),
    same: [],
    different: EVERYWHERE,
    ofSingle: true,
  },
  {
    what: "no date and an empty text",
    ...none("day", ""),
    same: ["page", "row"],
    different: ["json"],
    // PostgreSQL and MySQL refuse an empty text for a date on a field group's row, so it is never
    // stored there and the pair isn't asked: see the row that shows it.
    sqliteAlone: "row",
  },
  // A row's id is the system's: given by the write where the row came without one.
  {
    what: "a row without an id and with one",
    one: { lines: [{ mark: 1 }] },
    other: { lines: [{ mark: 1, id: "a" }] },
    same: ["row"],
    different: [],
    oneWay: true,
  },
  {
    what: "a row with an id and without one",
    one: { lines: [{ mark: 1, id: "a" }] },
    other: { lines: [{ mark: 1 }] },
    same: [],
    different: ["row"],
    oneWay: true,
  },
  {
    what: "a row and the same under another id",
    one: { lines: [{ mark: 1, id: "a" }] },
    other: { lines: [{ mark: 1, id: "b" }] },
    same: [],
    different: ["page", "json", "held"],
  },
  // Values that only look alike.
  {
    what: "no number and zero",
    ...none("amount", 0),
    same: [],
    different: EVERYWHERE,
  },
  {
    what: "no answer and no",
    ...none("yes", false),
    same: [],
    different: EVERYWHERE,
  },
  {
    what: "no JSON and an empty list",
    ...none("payload", []),
    same: [],
    different: ["page", "row"],
  },
  {
    what: "no JSON and an empty object",
    ...none("payload", {}),
    same: [],
    different: ["page", "row"],
  },
  // A key of the author's own under a name every object has: read as inherited, it isn't there.
  ...["__proto__", "constructor", "toString"].map(
    (key): Pair => ({
      what: `a JSON value and the same with a key named ${key}`,
      one: { payload: { a: 1 } },
      other: { payload: JSON.parse(`{"a":1,"${key}":{}}`) as Doc },
      same: [],
      different: ["page", "row", "json", "held"],
    })
  ),
  // One value in two spellings.
  {
    what: "a JSON value and its keys in another order",
    one: { payload: { a: 1, b: [1, 2] } },
    other: { payload: { b: [1, 2], a: 1 } },
    same: ["page", "row", "json", "held"],
    different: [],
  },
  {
    what: "a decimal and the same with more zeros",
    one: { price: 7.25 },
    other: { price: "7.250000" },
    same: ["page", "row", "json"],
    different: ["held"],
  },
  {
    what: "a decimal and the next one",
    one: { price: 7.25 },
    other: { price: 7.250001 },
    same: [],
    different: EVERYWHERE,
  },
  // On a field group's row SQLite keeps a decimal as a double, but a whole number digit by digit.
  {
    what: "two decimals of one double, which SQLite's column keeps",
    one: { long: "0.1" },
    other: { long: "0.10000000000000000555" },
    same: ["row"],
    different: ["json"],
    on: ["sqlite"],
  },
  {
    what: "two decimals of one double, in an exact column",
    one: { long: "0.1" },
    other: { long: "0.10000000000000000555" },
    same: [],
    different: ["row", "json"],
    on: ["postgresql", "mysql"],
  },
  {
    what: "a long decimal and the next one a double tells apart",
    one: { long: "98765432109876.71" },
    other: { long: "98765432109876.73" },
    same: [],
    different: ["row", "json"],
  },
  {
    what: "a long whole number and the next one",
    one: { long: "999999999999999998" },
    other: { long: "999999999999999999" },
    same: [],
    different: ["row", "json"],
  },
  {
    what: "a link by its id and by its entry",
    one: ({ one }) => ({ link: one.id }),
    other: ({ one }) => ({ link: one }),
    same: ["page", "row", "json"],
    different: ["held"],
  },
  {
    what: "a link and one to another entry",
    one: ({ one }) => ({ link: one.id }),
    other: ({ other }) => ({ link: other.id }),
    same: [],
    different: EVERYWHERE,
  },
  {
    what: "a link that names its collection, by id and by entry",
    one: ({ one }) => ({ either: { relationTo: "topics", value: one.id } }),
    other: ({ one }) => ({ either: { relationTo: "topics", value: one } }),
    same: ["page", "row", "json"],
    different: ["held"],
  },
  {
    what: "a link and the same id in another collection",
    one: ({ one }) => ({ either: { relationTo: "topics", value: one.id } }),
    other: ({ one }) => ({ either: { relationTo: "notes", value: one.id } }),
    same: [],
    different: EVERYWHERE,
  },
];

interface Case {
  name: string;
  kind: "entry" | "Single";
  place: Place;
  from: Value;
  to: Value;
  same: boolean;
}

/** `pairs`, each way, in each place it is asked in. */
const casesOf = (pairs: readonly Pair[], dialect: TestDialect): Case[] =>
  pairs.flatMap(pair =>
    (["entry", "Single"] as const)
      .filter(kind => kind === "entry" || pair.ofSingle)
      .filter(() => pair.on?.includes(dialect) ?? true)
      .flatMap(kind =>
        EVERYWHERE.filter(
          place =>
            (dialect === "sqlite" || place !== pair.sqliteAlone) &&
            (pair.same.includes(place) || pair.different.includes(place))
        ).flatMap(place => {
          const asked = { kind, place, same: pair.same.includes(place) };
          const name = `${pair.what}, ${place}, ${kind}`;
          const there = { ...asked, name, from: pair.one, to: pair.other };
          const back = {
            ...asked,
            name: `${name}, the other way`,
            from: pair.other,
            to: pair.one,
          };
          return pair.oneWay ? [there] : [there, back];
        })
      )
  );
const named = (cases: readonly Case[]) =>
  cases.map(asked => [asked.name, asked] as const);

/** The cases that approve each value once: many pairs start from the same one. */
const approvedOnce = (cases: readonly Case[]) =>
  cases.filter(
    (asked, index) =>
      cases.findIndex(
        ({ kind, place, from }) =>
          kind === asked.kind &&
          place === asked.place &&
          (typeof from === "function"
            ? from === asked.from
            : JSON.stringify(from) === JSON.stringify(asked.from))
      ) === index
  );

interface Site {
  /** Whether it has languages set up, and what of it is translated. */
  languages: boolean;
  page: boolean;
  fieldGroups: boolean;
  pairs: readonly Pair[];
}
const SITES: Record<string, Site> = {
  "three languages, nothing translated": {
    languages: true,
    page: false,
    fieldGroups: false,
    pairs: PAIRS,
  },
  "no languages": {
    languages: false,
    page: false,
    fieldGroups: false,
    pairs: PAIRS,
  },
  "a translated page alone": {
    languages: true,
    page: true,
    fieldGroups: false,
    pairs: TEXTS,
  },
  "translated field groups alone": {
    languages: true,
    page: false,
    fieldGroups: true,
    pairs: TEXTS,
  },
  "both translated": {
    languages: true,
    page: true,
    fieldGroups: true,
    pairs: TEXTS,
  },
};

describeEachDialect("an approval compares by what is kept", dialect => {
  describe.each(Object.entries(SITES))("%s", (_site, site) => {
    const CASES = casesOf(site.pairs, dialect);
    const SINGLES = CASES.filter(({ kind }) => kind === "Single");
    const singleOf = (asked: Case) => `home-${SINGLES.indexOf(asked)}`;
    const language = site.languages ? { locale: "en" } : {};
    const within = (path: string) =>
      site.languages ? `${path}?locale=en&fallback-locale=none&` : `${path}?`;

    let t: TestNextly;
    let api: Awaited<ReturnType<typeof documentRequests>>;
    let linked: Linked;

    beforeAll(async () => {
      const plain = () => [
        number({ name: "mark" }),
        text({ name: "words" }),
        select({ name: "pick", options: [{ label: "A", value: "a" }] }),
      ];
      const values = () => [
        ...plain(),
        select({
          name: "picks",
          hasMany: true,
          options: [{ label: "A", value: "a" }],
        }),
        text({ name: "texts", hasMany: true }),
        number({ name: "numbers", hasMany: true }),
        chips({ name: "tags" }),
        relationship({ name: "link", relationTo: "topics" }),
        relationship({ name: "links", relationTo: "topics", hasMany: true }),
        relationship({ name: "either", relationTo: ["topics", "notes"] }),
        upload({ name: "files", relationTo: "media", hasMany: true }),
        number({ name: "amount" }),
        number({ name: "price", dbType: "decimal", precision: 12, scale: 6 }),
        number({ name: "long", dbType: "decimal", precision: 38, scale: 20 }),
        checkbox({ name: "yes" }),
        date({ name: "day" }),
        json({ name: "payload" }),
        repeater({ name: "lines", fields: plain() }),
        fieldGroup({ name: "leaves", component: "leaf", repeatable: true }),
        fieldGroup({ name: "kind", components: ["leaf", "twig"] }),
        text({ name: "shared", localized: false }),
        group({
          name: "whole",
          localized: false,
          fields: [text({ name: "words" })],
        }),
      ];
      const kept = {
        localized: site.page,
        status: true,
        versions: { drafts: true },
        workflow: reviewWorkflow(),
        fields: [
          text({ name: "title" }),
          ...values(),
          fieldGroup({ name: "own", component: "kinds" }),
          group({ name: "box", fields: values() }),
          group({
            name: "hold",
            fields: [fieldGroup({ name: "kept", component: "kinds" })],
          }),
        ],
      };
      t = await createTestNextly({
        dialect,
        ...(site.languages
          ? {
              localization: {
                locales: ["en", "es", "fr"],
                defaultLocale: "en",
              },
            }
          : {}),
        fieldGroups: Object.entries({
          leaf: plain(),
          twig: plain(),
          kinds: values(),
        }).map(([slug, fields]) =>
          defineFieldGroup({ slug, localized: site.fieldGroups, fields })
        ),
        collections: [
          defineCollection({
            slug: "topics",
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: "notes",
            fields: [text({ name: "title" })],
          }),
          defineCollection({ slug: "pages", ...kept }),
        ],
        singles: SINGLES.map(asked =>
          defineSingle({ slug: singleOf(asked), ...kept })
        ),
      });
      api = await documentRequests(t, await superAdminUser(t, "editor"));
      const topic = (title: string) =>
        api.ok(
          api.send("POST", "collections/topics/entries", { title, slug: title })
        );
      linked = { one: await topic("one"), other: await topic("other") };
    }, 180_000);

    afterAll(() => t?.destroy());

    let made = 0;

    /** The document at `path`, once `change` is saved over it and approved. */
    async function changed(scopeSlug: string, path: string, change: Doc) {
      // A key of its own: one may ask only so often.
      const mine = await documentRequests(t, "editor");
      const live = () =>
        mine.ok(mine.send("GET", `${within(path)}status=all&depth=0`));
      const patch = (body: Doc) =>
        mine.send("PATCH", within(path), { ...body, _overwrite: true });
      // A shared value too, so a translated page has a shared part to approve.
      const mark = (made += 1);
      const save = (value: Doc) => patch({ title: "new", mark, ...value });
      await mine.ok(save(change));
      const scopeKind = path.startsWith("singles/") ? "single" : "collection";
      const entryId = String((await live()).id);
      const parts = site.page ? [null, "en"] : [null];
      await submitAndApprove(t, { scopeKind, scopeSlug, entryId }, parts);
      const publish = () => patch({ status: "published" });
      return { live, save, publish };
    }

    const LIVE = {
      title: "live",
      status: "published",
      _withoutReview: { reason: "The page as it stands" },
    };
    async function approvedEntry(slug: string, change: Doc) {
      const { item } = await t.nextly.create({
        collection: slug,
        ...language,
        data: { ...LIVE, slug: `page-${(made += 1)}` },
      } as never);
      const id = String((item as Doc).id);
      return changed(slug, `collections/${slug}/entries/${id}`, change);
    }

    /** A live page with `asked.from` saved over it and approved. */
    async function approved(asked: Case) {
      const given = { ...linked, newId: randomUUID() };
      const placed = (value: Value) =>
        PLACES[asked.place](typeof value === "function" ? value(given) : value);
      if (asked.kind === "entry") {
        const page = await approvedEntry("pages", placed(asked.from));
        return { ...page, save: (value: Value) => page.save(placed(value)) };
      }
      const slug = singleOf(asked);
      await t.nextly.updateSingle({
        slug,
        ...language,
        data: { ...LIVE, _overwrite: true },
      } as never);
      const page = await changed(slug, `singles/${slug}`, placed(asked.from));
      return { ...page, save: (value: Value) => page.save(placed(value)) };
    }

    it.each(named(approvedOnce(CASES)))(
      "publishes as approved: %s",
      async (_, asked) => {
        const page = await approved(asked);

        const answer = await page.publish();

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect((await page.live()).title).toBe("new");
      }
    );

    it.each(named(CASES.filter(({ same }) => same)))(
      "goes on holding the approval: %s",
      async (_, asked) => {
        const page = await approved(asked);

        await api.ok(page.save(asked.to));
        const answer = await page.publish();

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        expect((await page.live()).title).toBe("new");
      }
    );

    it.each(named(CASES.filter(({ same }) => !same)))(
      "refuses what wasn't approved: %s",
      async (_, asked) => {
        const page = await approved(asked);

        await api.ok(page.save(asked.to));
        const answer = await page.publish();

        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("NOT_APPROVED");
        expect((await page.live()).title).toBe("live");
      }
    );

    // A Builder collection keeps its many-to-many links in a table of their own, which has no way to
    // tell no value from an empty list.
    it.skipIf(site.pairs !== PAIRS || !site.languages).each([
      ["none, then an empty list", null, []],
      ["an empty list, then none", [], null],
    ])(
      "holds for links kept in their own table: %s",
      async (_way, one, other) => {
        vi.stubEnv("NODE_ENV", "development");
        onTestFinished(() => {
          vi.unstubAllEnvs();
        });
        const slug = one === null ? "stories" : "articles";
        const topics = {
          name: "topics",
          type: "relationship",
          options: { relationType: "manyToMany", target: "topics" },
        };
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          {
            name: slug,
            label: slug,
            fields: [
              { name: "title", type: "text" },
              { name: "mark", type: "number" },
              topics,
            ],
            status: true,
            versions: true,
            workflow: "review",
          }
        );
        const page = await approvedEntry(slug, { topics: one });

        await api.ok(page.save({ topics: other }));
        const answer = await page.publish();

        expect(answer.status, JSON.stringify(answer.json)).toBe(200);
        const live = await page.live();
        expect([live.title, live.topics]).toEqual(["new", []]);
      }
    );

    it.skipIf(dialect === "sqlite" || site.pairs !== PAIRS)(
      "answers an empty text for a date on a field group's row with an error, and changes nothing",
      async () => {
        const page = await approvedEntry("pages", { own: { day: "" } });

        expect((await page.publish()).status).toBe(500);
        expect((await page.live()).title).toBe("live");
      }
    );

    it("is never asked about a number sent as a text, which no save takes", async () => {
      const page = await approved({
        name: "a number",
        kind: "entry",
        place: "page",
        from: { amount: 5 },
        to: {},
        same: true,
      });

      expect((await page.save({ amount: "5" })).status).toBe(400);
      expect((await page.publish()).status).toBe(200);
    });
  });
});
