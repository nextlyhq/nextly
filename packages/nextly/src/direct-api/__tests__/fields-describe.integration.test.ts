/**
 * `nextly.fields.describe` on a site with a database: whom it answers, which fields it finds and
 * what it says of each.
 *
 * - it answers the caller a call names, or the visitor, and nobody else: inside an operation made
 *   as a plugin's own person, a field that person alone may read stays untold, and one the caller
 *   may read by their permissions is told as ever;
 * - a relation stored with its kind and target in its options is told as one with `relationTo` is,
 *   at the top and inside a group, its targets among them only where the caller may read them, and
 *   a target the caller may not read is named in no text;
 * - a field is marked translated where a save in one language leaves the other language's value as
 *   it was, and nowhere else: each text of a translated collection, and of one that isn't, is
 *   written in both languages and read back, at the top, in a group, a repeater, a field group and
 *   one of several, in containers and fields that say they are shared;
 * - a collection that isn't translated has languages where a field group of it is, as far as the
 *   caller may read a field of that group.
 *
 * On the storage every installation runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { runAsPrincipal } from "../../auth/principal-scope";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  relationship,
  repeater,
  text,
} from "../../config";
import type {
  DescribedField,
  DescribedSource,
} from "../../domains/schema/describe/describe-source";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { seedBuilderCollection } from "../../plugins/__tests__/seed-builder-entity";
import { makePrincipal } from "../../plugins/principals/principal";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";

perLanguageStorageSuite();

const OPEN = "fd_open";
const TAGS = "fd_tags";
const CLOSED = "fd_closed";
/** No collection the site has: a relation names it, and nothing else. */
const GONE = "fd_gone";
const LINKED = "fd_linked";
const PAGES = "fd_pages";
const LAID = "fd_laid";
const FLAT = "fd_flat";
const QUIET = "fd_quiet";
const CARD = "fd_card";
const LOUD = "fd_loud";
const SECRET = "fd_secret";

type Asker = { principal?: unknown };
const open = { read: () => true };
const shared = (name: string) => text({ name, localized: false });

/** A relation as the Schema Builder stores one of many: its kind and its target in its options. */
const manyToMany = (name: string, target: string, help?: string) => ({
  name,
  type: "relationship",
  options: { relationType: "manyToMany", target },
  ...(help === undefined ? {} : { admin: { description: help } }),
});

/** Every place a text can stand in, each with one that is kept the same in every language. */
const places = () => [
  text({ name: "title" }),
  shared("code"),
  group({ name: "seo", fields: [text({ name: "summary" }), shared("mark")] }),
  group({
    name: "fixed",
    localized: false,
    fields: [
      text({ name: "line" }),
      group({ name: "deep", fields: [text({ name: "word" })] }),
    ],
  }),
  repeater({
    name: "parts",
    fields: [
      text({ name: "word" }),
      shared("mark"),
      group({ name: "box", fields: [text({ name: "deep" })] }),
      fieldGroup({ name: "card", component: CARD }),
    ],
  }),
  repeater({
    name: "steps",
    localized: false,
    fields: [text({ name: "word" })],
  }),
  fieldGroup({ name: "card", component: CARD }),
  fieldGroup({ name: "loud", component: LOUD }),
  fieldGroup({ name: "zone", components: [CARD, LOUD], repeatable: true }),
];

const card = (mark: string) => ({
  heading: `heading ${mark}`,
  code: `code ${mark}`,
  box: { line: `line ${mark}` },
});
const loud = (mark: string) => ({ shout: `shout ${mark}`, tag: `tag ${mark}` });

/** A value for every text of `places`, each saying the language it was written in. */
const written = (mark: string) => ({
  title: `title ${mark}`,
  code: `code ${mark}`,
  seo: { summary: `summary ${mark}`, mark: `mark ${mark}` },
  fixed: { line: `line ${mark}`, deep: { word: `word ${mark}` } },
  parts: [
    {
      word: `word ${mark}`,
      mark: `mark ${mark}`,
      box: { deep: `deep ${mark}` },
      card: card(mark),
    },
  ],
  steps: [{ word: `word ${mark}` }],
  card: card(mark),
  loud: loud(mark),
  zone: [
    { _componentType: CARD, ...card(mark) },
    { _componentType: LOUD, ...loud(mark) },
  ],
});

type Doc = Record<string, unknown>;
const isDoc = (value: unknown): value is Doc =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `stored` with the texts of `next` in its place, its rows' and instances' ids kept. */
function over(stored: unknown, next: unknown): unknown {
  if (Array.isArray(next)) {
    return next.map((each, at) =>
      over(Array.isArray(stored) ? stored[at] : undefined, each)
    );
  }
  if (!isDoc(next)) return next;
  const from = isDoc(stored) ? stored : {};
  return {
    ...(from.id === undefined ? {} : { id: from.id }),
    ...Object.fromEntries(
      Object.entries(next).map(([name, value]) => [
        name,
        over(from[name], value),
      ])
    ),
  };
}

/** Each text of a document that still says `mark`, by the path it is described at. */
function saying(mark: string, value: unknown, path: string[] = []): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(each =>
      saying(
        mark,
        each,
        isDoc(each) && typeof each._componentType === "string"
          ? [...path, each._componentType]
          : path
      )
    );
  }
  if (isDoc(value)) {
    return Object.entries(value).flatMap(([name, each]) =>
      name.startsWith("_") ? [] : saying(mark, each, [...path, name])
    );
  }
  return typeof value === "string" && value.endsWith(` ${mark}`)
    ? [path.join(".")]
    : [];
}

describe.each(getConfiguredTestDialects())(
  "describing a source's fields (%s)",
  dialect => {
    let t: TestNextly;
    const ada = { id: "ada" };
    const vi = { id: "vi" };
    const person = makePrincipal("accounts:account", "acc_1", {});

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        seedPublic: true,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: CARD,
            fields: [
              text({ name: "heading" }),
              shared("code"),
              group({ name: "box", fields: [text({ name: "line" })] }),
            ],
          }),
          defineFieldGroup({
            slug: LOUD,
            localized: true,
            fields: [text({ name: "shout" }), shared("tag")],
          }),
          defineFieldGroup({
            slug: SECRET,
            localized: true,
            fields: [text({ name: "word", access: { read: () => false } })],
          }),
        ],
        collections: [
          defineCollection({
            slug: OPEN,
            access: open,
            fields: [
              text({ name: "title" }),
              text({
                name: "forMembers",
                access: { read: ({ principal }: Asker) => principal != null },
              }),
              text({
                name: "forReaders",
                access: {
                  read: ({ permissions }) =>
                    permissions.includes(`read-${OPEN}`),
                },
              }),
            ],
          }),
          defineCollection({
            slug: TAGS,
            access: open,
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: CLOSED,
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: PAGES,
            localized: true,
            fields: places(),
          }),
          defineCollection({ slug: FLAT, fields: places() }),
          defineCollection({
            slug: QUIET,
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "secret", component: SECRET }),
            ],
          }),
        ],
      });
      // Stored as the Schema Builder makes them, which the configuration doesn't take.
      await seedBuilderCollection(t.adapter, {
        slug: LINKED,
        storedPerLanguage: true,
        fields: [
          manyToMany("tags", TAGS),
          manyToMany("proofs", CLOSED, `Taken from ${CLOSED}.`),
          {
            name: "more",
            type: "group",
            fields: [
              manyToMany("topics", TAGS),
              manyToMany("lost", GONE, `Kept in ${GONE} once.`),
            ],
          },
        ],
      });
      await seedBuilderCollection(t.adapter, {
        slug: LAID,
        localized: true,
        fields: [
          { name: "intro", type: "text" },
          // It only lays its fields out.
          {
            type: "group",
            fields: [
              { name: "laid", type: "text" },
              { name: "laidcard", type: "component", component: CARD },
            ],
          },
        ],
      });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "vi", "Vi", minute(2));
      const reads: [string, string][] = [
        ["read", OPEN],
        ["read", TAGS],
        ["read", LINKED],
      ];
      await giveRole(t, "vi", await role(t, "fd-viewer", reads));
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    async function told(
      collection: string,
      user?: { id: string },
      field?: string
    ): Promise<DescribedSource> {
      const answer = await t.nextly.fields.describe({
        collection,
        ...(user === undefined ? {} : { user }),
        ...(field === undefined ? {} : { field }),
      });
      if (answer.kind !== "described") throw new Error(answer.kind);
      return answer.source;
    }
    const names = (source: DescribedSource) =>
      source.fields.map(field => field.name);
    const named = (source: DescribedSource, name: string) =>
      source.fields.find(field => field.name === name);

    it("tells the visitor nothing of what a plugin's person alone may read", async () => {
      const inside = await runAsPrincipal(person, () => told(OPEN));
      expect(names(inside)).not.toContain("forMembers");
    });

    it("tells the visitor what the visitor may read, whoever the operation is made as", async () => {
      expect(names(await told(OPEN))).toContain("forReaders");
      const inside = await runAsPrincipal(person, () => told(OPEN));
      expect(names(inside)).toContain("forReaders");
    });

    it("answers a person it names the same inside a plugin's person's operation", async () => {
      const before = await told(OPEN, vi);
      expect(names(before)).toEqual(
        expect.arrayContaining(["title", "forReaders"])
      );
      expect(await runAsPrincipal(person, () => told(OPEN, vi))).toEqual(
        before
      );
    });

    it("tells of a relation whose kind and target its options hold", async () => {
      const all = await told(LINKED, ada);
      expect(named(all, "tags")).toMatchObject({
        type: "relationship",
        many: true,
        linksTo: [TAGS],
      });
      expect(named(all, "proofs")).toMatchObject({ linksTo: [CLOSED] });
      expect(named(all, "tags")).not.toHaveProperty("choices");
      expect(named(all, "more")?.holds).toEqual(["topics", "lost"]);
      const one = await told(LINKED, ada, "more.topics");
      expect(one.fields).toEqual([
        expect.objectContaining({ name: "topics", linksTo: [TAGS] }),
      ]);
    });

    it("names no target the caller may not read, in the relation or in a text", async () => {
      const mine = await told(LINKED, vi);
      expect(named(mine, "proofs")).toMatchObject({ many: true });
      expect(named(mine, "proofs")).not.toHaveProperty("linksTo");
      expect(JSON.stringify(mine)).not.toContain(CLOSED);
      // One in no registry and no configuration is known from the relation alone.
      const inside = await told(LINKED, vi, "more");
      expect(names(inside)).toEqual(["topics", "lost"]);
      expect(JSON.stringify(inside)).not.toContain(GONE);
      expect(named(await told(LINKED, ada), "proofs")?.help).toContain(CLOSED);
    });

    /** The path of every field told as translated, at any depth. */
    async function translated(
      collection: string,
      path: readonly string[] = []
    ): Promise<string[]> {
      const { fields } = await told(
        collection,
        ada,
        path.length === 0 ? undefined : path.join(".")
      );
      const found: string[] = [];
      const inside = async ({ name, holds, accepts }: DescribedField) => {
        if (holds !== undefined) {
          found.push(...(await translated(collection, [...path, name])));
        }
        for (const slug of accepts ?? []) {
          found.push(...(await translated(collection, [...path, name, slug])));
        }
      };
      for (const field of fields) {
        if (field.translated) found.push([...path, field.name].join("."));
        await inside(field);
      }
      return found;
    }

    /** The path of every text whose English value a save in German leaves as it was. */
    async function keptByLanguage(
      collection: string,
      texts: (mark: string) => Doc = written
    ): Promise<string[]> {
      const as = { overrideAccess: true, depth: 0 } as const;
      const { item } = await t.nextly.create({
        collection,
        data: texts("en"),
        locale: "en",
        ...as,
      });
      const id = String((item as unknown as { id: string }).id);
      const read = (locale: string) =>
        t.nextly.findByID({ collection, id, locale, ...as });
      const data = over(await read("en"), texts("de")) as Doc;
      await t.nextly.update({
        collection,
        id,
        data: { ...data, _overwrite: true },
        locale: "de",
        ...as,
      });
      // The control: the save took every text it was given.
      expect(saying("en", await read("de"))).toEqual([]);
      return saying("en", await read("en"));
    }

    it("marks as translated each text a language keeps for itself, and no other", async () => {
      const marked = (await translated(PAGES)).sort();
      expect(marked).toEqual((await keptByLanguage(PAGES)).sort());
      expect(marked).toEqual(
        [
          "title",
          "seo.summary",
          "parts.word",
          "parts.box.deep",
          "parts.card.heading",
          "parts.card.box.line",
          "card.heading",
          "card.box.line",
          "loud.shout",
          `zone.${CARD}.heading`,
          `zone.${CARD}.box.line`,
          `zone.${LOUD}.shout`,
        ].sort()
      );
    });

    it("marks no text of a group with no name, which every language shares", async () => {
      const texts = (mark: string) => ({
        title: `title ${mark}`,
        intro: `intro ${mark}`,
        laid: `laid ${mark}`,
        laidcard: card(mark),
      });
      const marked = (await translated(LAID)).sort();
      expect(marked).toEqual((await keptByLanguage(LAID, texts)).sort());
      expect(marked).toEqual(
        expect.arrayContaining(["intro", "laidcard.heading"])
      );
      expect(marked).not.toContain("laid");
    });

    it("marks in a source that isn't translated what its translated field groups hold", async () => {
      expect((await translated(FLAT)).sort()).toEqual(
        ["loud.shout", `zone.${LOUD}.shout`].sort()
      );
      expect((await told(FLAT, ada)).languages).toEqual(["en", "de"]);
      expect(await keptByLanguage(FLAT)).toEqual(
        expect.arrayContaining(["loud.shout", `zone.${LOUD}.shout`])
      );
    });

    it("says no language of a source whose translated field the caller may not read", async () => {
      expect((await told(QUIET, ada)).languages).toEqual([]);
    });
  }
);
