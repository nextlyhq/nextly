/**
 * A value given where the write would not store it is refused by name: a
 * translated field among the values shared by every language, or a shared
 * field among one language's values. A field group may come in a language's
 * values, since its own tables keep it per language.
 */
import { describe, expect, it } from "vitest";

import type { SanitizedLocalizationConfig } from "../../../i18n/config/types";
import type { SharedStructureShape } from "../../../i18n/shared-structure";
import { restoreBuckets, restoredDocuments } from "../restored-documents";
import type { RestoredEntry, RestoredLanguage } from "../types";

const at = new Date("2024-01-01T00:00:00.000Z");
const LANGUAGES = {
  defaultLocale: "en",
  locales: [
    { code: "en", label: "English", rtl: false, fallbackLocale: [] },
    { code: "de", label: "German", rtl: false, fallbackLocale: [] },
  ],
} as unknown as SanitizedLocalizationConfig;
const BUCKETS = {
  localized: new Set(["title"]),
  perLanguage: new Set(["title", "seo", "links", "stats", "meta"]),
  // A field group's instances, and a list keeping one structure in every
  // language, whose rows' own lists keep it too.
  rowLists: new Map<string, SharedStructureShape | null>([
    ["seo", null],
    // A repeatable field group's instances.
    ["links", null],
    [
      "stats",
      {
        kind: "repeater",
        texts: ["caption"],
        inner: { notes: { kind: "repeater", texts: ["text"], inner: {} } },
      },
    ],
    // A group keeping one structure in every language, holding such a list.
    [
      "meta",
      {
        kind: "group",
        texts: [],
        inner: { links: { kind: "repeater", texts: ["label"], inner: {} } },
      },
    ],
  ]),
};
const language = (values: Record<string, unknown>): RestoredLanguage => ({
  values,
  status: "draft",
  revision: 1,
  updatedAt: at,
  changedAt: null,
  changedBy: null,
});
const entry = (
  values: Record<string, unknown>,
  de: Record<string, unknown>
): RestoredEntry => ({
  kind: "collection",
  slug: "posts",
  id: "0b7f3a52-6c1e-4d3a-9f0e-2a4b6c8d0e1f",
  createdAt: at,
  updatedAt: at,
  status: "draft",
  firstPublishedAt: null,
  revision: 1,
  changedAt: null,
  changedBy: null,
  values,
  languages: { en: language({ title: "Hello" }), de: language(de) },
});

describe("where a restored value belongs", () => {
  it("refuses a translated field among the shared values", () => {
    expect(
      restoredDocuments(
        entry({ title: "Shared" }, { title: "Hallo" }),
        LANGUAGES,
        true,
        BUCKETS
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "title",
          code: "TRANSLATED",
          locale: null,
        }),
      ],
    });
  });

  it("refuses a shared field among one language's values, in that language", () => {
    expect(
      restoredDocuments(
        entry({ rank: 1 }, { title: "Hallo", rank: 2 }),
        LANGUAGES,
        true,
        BUCKETS
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "rank",
          code: "NOT_TRANSLATED",
          locale: "de",
        }),
      ],
    });
  });

  it("takes a translated field and a field group in a language's values", () => {
    const shaped = restoredDocuments(
      entry({ rank: 1 }, { title: "Hallo", seo: { meta: "x" } }),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect(
      "documents" in shaped && shaped.documents.map(d => d.locale)
    ).toEqual(["en", "de"]);
  });

  it("merges a field group's shared values with each language's own, at every depth", () => {
    const shaped = restoredDocuments(
      entry(
        { rank: 1, seo: { weight: 5, links: [{ url: "/a" }, { url: "/b" }] } },
        {
          title: "Hallo",
          seo: { meta: "Hallo SEO", links: [{ text: "A" }, { text: "B" }] },
        }
      ),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect("documents" in shaped && shaped.documents[1]?.values).toEqual({
      rank: 1,
      title: "Hallo",
      seo: {
        weight: 5,
        meta: "Hallo SEO",
        links: [
          { url: "/a", text: "A" },
          { url: "/b", text: "B" },
        ],
      },
    });
    // The language that gives none of the group keeps the shared part whole.
    expect("documents" in shaped && shaped.documents[0]?.values).toEqual({
      rank: 1,
      title: "Hello",
      seo: { weight: 5, links: [{ url: "/a" }, { url: "/b" }] },
    });
  });

  it("takes a language's list as given where it does not line up with the shared one", () => {
    const shaped = restoredDocuments(
      entry(
        { seo: { links: [{ url: "/a" }] } },
        { seo: { links: [{ text: "A" }, { text: "B" }] } }
      ),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect("documents" in shaped && shaped.documents[1]?.values.seo).toEqual({
      links: [{ text: "A" }, { text: "B" }],
    });
  });

  it("lays each row of a language's list on the shared row of the same id, whatever their order", () => {
    const shaped = restoredDocuments(
      entry(
        {
          stats: [
            { id: "a", rank: 1 },
            { id: "b", rank: 2 },
          ],
        },
        {
          title: "Hallo",
          stats: [
            { id: "b", caption: "B" },
            { id: "a", caption: "A" },
          ],
        }
      ),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect("documents" in shaped && shaped.documents[1]?.values.stats).toEqual([
      { id: "a", rank: 1, caption: "A" },
      { id: "b", rank: 2, caption: "B" },
    ]);
  });

  it("refuses a field group whose shared values differ from the default language's, by its instance shape", () => {
    const seoShape: SharedStructureShape = {
      kind: "group",
      texts: ["metaTitle"],
      inner: {},
    };
    const buckets = {
      ...BUCKETS,
      instanceShapes: new Map([
        ["seo", seoShape],
        ["links", seoShape],
      ]),
    };
    const shaped = (en: Record<string, unknown>, de: Record<string, unknown>) =>
      restoredDocuments(
        {
          ...entry({}, { title: "Hallo", ...de }),
          languages: {
            en: language({ title: "Hello", ...en }),
            de: language({ title: "Hallo", ...de }),
          },
        },
        LANGUAGES,
        true,
        buckets
      );

    // One instance, its shared weight given otherwise.
    expect(
      shaped(
        { seo: { id: "s", weight: 1, metaTitle: "Hello" } },
        { seo: { id: "s", weight: 2, metaTitle: "Hallo" } }
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "seo.weight",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        }),
      ],
    });
    // A list of them, the same ids, one weight given otherwise.
    expect(
      shaped(
        { links: [{ id: "a", weight: 1, metaTitle: "A" }] },
        { links: [{ id: "a", weight: 3, metaTitle: "A de" }] }
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "links.0.weight",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        }),
      ],
    });
    // The control: the same shared values, each language's own title.
    expect(
      "documents" in
        shaped(
          { seo: { id: "s", weight: 1, metaTitle: "Hello" } },
          { seo: { id: "s", weight: 1, metaTitle: "Hallo" } }
        )
    ).toBe(true);
  });

  it("compares a field group's instances by their own type's shape", () => {
    const zone: SharedStructureShape = {
      kind: "group",
      texts: ["caption"],
      inner: {},
      byType: {
        // One type translates its caption; the other shares it.
        a: { kind: "group", texts: ["caption"], inner: {} },
        b: { kind: "group", texts: [], inner: {} },
      },
    };
    const shaped = (en: unknown[], de: unknown[]) =>
      restoredDocuments(
        {
          ...entry({}, { title: "Hallo", links: de }),
          languages: {
            en: language({ title: "Hello", links: en }),
            de: language({ title: "Hallo", links: de }),
          },
        },
        LANGUAGES,
        true,
        { ...BUCKETS, instanceShapes: new Map([["links", zone]]) }
      );

    expect(
      shaped(
        [{ id: "x", _componentType: "b", caption: "Same" }],
        [{ id: "x", _componentType: "b", caption: "Anders" }]
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "links.0.caption",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        }),
      ],
    });
    // The control: the type that translates it takes each language's own.
    expect(
      "documents" in
        shaped(
          [{ id: "y", _componentType: "a", caption: "Hello" }],
          [{ id: "y", _componentType: "a", caption: "Hallo" }]
        )
    ).toBe(true);
  });

  it("holds a field group to the first language that gives it, where the default gives none", () => {
    const three = {
      ...LANGUAGES,
      locales: [
        ...LANGUAGES.locales,
        { code: "fr", label: "French", rtl: false, fallbackLocale: [] },
      ],
    } as unknown as SanitizedLocalizationConfig;
    const shaped = restoredDocuments(
      {
        ...entry({}, { title: "Hallo" }),
        languages: {
          en: language({ title: "Hello" }),
          de: language({ title: "Hallo", links: [{ id: "a" }, { id: "b" }] }),
          fr: language({ title: "Bonjour", links: [{ id: "a" }] }),
        },
      },
      three,
      true,
      BUCKETS
    );
    expect(shaped).toEqual({
      issues: [
        expect.objectContaining({
          path: "links.1",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "fr",
        }),
      ],
    });
  });

  it("refuses a field group one language gives as nothing where another gives its instances, since the write clears it on nothing", () => {
    const three = {
      ...LANGUAGES,
      locales: [
        ...LANGUAGES.locales,
        { code: "fr", label: "French", rtl: false, fallbackLocale: [] },
      ],
    } as unknown as SanitizedLocalizationConfig;
    const shaped = (french: unknown) =>
      restoredDocuments(
        {
          ...entry({}, { title: "Hallo" }),
          languages: {
            en: language({ title: "Hello", links: [{ id: "a" }] }),
            de: language({ title: "Hallo", links: [{ id: "a" }] }),
            fr: language({ title: "Bonjour", links: french }),
          },
        },
        three,
        true,
        BUCKETS
      );

    expect(shaped(null)).toEqual({
      issues: [
        expect.objectContaining({
          path: "links",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "fr",
        }),
      ],
    });
    // The control: a language that gives none of it says nothing of it.
    expect("documents" in shaped(undefined)).toBe(true);
  });

  it("refuses a row with no id in a list a field group's instance keeps in every language", () => {
    const withCards: SharedStructureShape = {
      kind: "group",
      texts: ["metaTitle"],
      inner: { cards: { kind: "repeater", texts: ["caption"], inner: {} } },
    };
    const shaped = (cards: unknown[]) =>
      restoredDocuments(
        {
          ...entry({}, { title: "Hallo", seo: { id: "s", cards } }),
          languages: {
            en: language({ title: "Hello", seo: { id: "s", cards } }),
            de: language({ title: "Hallo", seo: { id: "s", cards } }),
          },
        },
        LANGUAGES,
        true,
        { ...BUCKETS, instanceShapes: new Map([["seo", withCards]]) }
      );

    expect(shaped([{ caption: "Eins" }])).toEqual({
      issues: ["en", "de"].map(locale =>
        expect.objectContaining({
          path: "seo.cards.0",
          code: "ROW_ID_REQUIRED",
          locale,
        })
      ),
    });
    // The control: the nested row with its id.
    expect("documents" in shaped([{ id: "c", caption: "Eins" }])).toBe(true);
  });

  it("reads each row of a zone inside a field group's instance by its own type's shape, at every depth", () => {
    const blocks: SharedStructureShape = {
      kind: "repeater",
      texts: [],
      // Every type's together: the first type's single group.
      inner: { items: { kind: "group", texts: ["label"], inner: {} } },
      byType: {
        a: {
          kind: "repeater",
          texts: [],
          inner: { items: { kind: "group", texts: ["label"], inner: {} } },
        },
        // The other type keeps a list of its own under the same name.
        b: {
          kind: "repeater",
          texts: [],
          inner: { items: { kind: "repeater", texts: ["label"], inner: {} } },
        },
      },
    };
    const instance: SharedStructureShape = {
      kind: "group",
      texts: ["metaTitle"],
      inner: { blocks },
    };
    const shaped = (items: unknown[]) => {
      const seo = {
        id: "s",
        blocks: [{ id: "k", _componentType: "b", items }],
      };
      return restoredDocuments(
        {
          ...entry({}, { title: "Hallo", seo }),
          languages: {
            en: language({ title: "Hello", seo }),
            de: language({ title: "Hallo", seo }),
          },
        },
        LANGUAGES,
        true,
        { ...BUCKETS, instanceShapes: new Map([["seo", instance]]) }
      );
    };

    expect(shaped([{ label: "Eins" }])).toEqual({
      issues: ["en", "de"].map(locale =>
        expect.objectContaining({
          path: "seo.blocks.0.items.0",
          code: "ROW_ID_REQUIRED",
          locale,
        })
      ),
    });
    // The control: the row with its id.
    expect("documents" in shaped([{ id: "i", label: "Eins" }])).toBe(true);
  });

  it("lets a language give a field group the default language gives none of", () => {
    expect(
      "documents" in
        restoredDocuments(
          entry({}, { title: "Hallo", seo: { id: "s", weight: 1 } }),
          LANGUAGES,
          true,
          {
            ...BUCKETS,
            instanceShapes: new Map([
              ["seo", { kind: "group", texts: ["metaTitle"], inner: {} }],
            ]),
          }
        )
    ).toBe(true);
  });

  it("takes a version with no language in a translated entry's history, and refuses one in a language the site lacks", () => {
    const version = (locale: string | null) => ({
      versionNo: locale === null ? 1 : 2,
      status: "draft",
      locale,
      snapshot: {},
      label: null,
      sourceVersionNo: null,
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    const withHistory = (locale: string | null): RestoredEntry => ({
      ...entry({ rank: 1 }, { title: "Hallo" }),
      versions: [version(locale)],
    });

    expect(
      "documents" in
        restoredDocuments(withHistory(null), LANGUAGES, true, BUCKETS)
    ).toBe(true);
    expect(
      restoredDocuments(withHistory("fr"), LANGUAGES, true, BUCKETS)
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "versions.0",
          code: "UNKNOWN_LANGUAGE",
        }),
      ],
    });
  });

  it("lets a list or group that keeps one structure in every language come with the shared values too, and lists its rows and the field groups", () => {
    const buckets = restoreBuckets(
      {
        localizedFields: [
          { name: "title" },
          {
            name: "stats",
            sharedStructure: { kind: "repeater", texts: [], inner: {} },
          },
        ],
      },
      [
        { name: "title", type: "text" },
        { name: "stats", type: "repeater" },
        { name: "seo", type: "component", component: "seo" },
      ],
      true
    );

    expect(buckets && [...buckets.localized]).toEqual(["title"]);
    expect(buckets && [...buckets.perLanguage].sort()).toEqual([
      "seo",
      "stats",
      "title",
    ]);
    expect(buckets && [...buckets.rowLists.keys()].sort()).toEqual([
      "seo",
      "stats",
    ]);
  });

  it("finds a field group placed inside a layout container, as the write reaches it", () => {
    const buckets = restoreBuckets(
      { localizedFields: [{ name: "title" }] },
      [
        { name: "title", type: "text" },
        {
          type: "collapsible",
          fields: [{ name: "seo", type: "component", component: "seo" }],
        },
      ],
      true
    );

    expect(buckets && [...buckets.perLanguage].sort()).toEqual([
      "seo",
      "title",
    ]);
    expect(buckets && [...buckets.rowLists.keys()]).toEqual(["seo"]);
  });

  it("refuses a row with no id in a list each language writes, where the entry has more than one language", () => {
    const rows = (de: unknown[]) =>
      restoredDocuments(
        entry(
          { stats: [{ id: "r1", count: 1 }] },
          { title: "Hallo", stats: de }
        ),
        LANGUAGES,
        true,
        BUCKETS
      );

    // Two rows where the shared list has one: they do not line up, so the
    // language's list is taken as given, and neither row has an id.
    expect(rows([{ caption: "eins" }, { caption: "zwei" }])).toEqual({
      issues: [
        expect.objectContaining({
          path: "stats.0",
          code: "ROW_ID_REQUIRED",
          locale: "de",
        }),
        expect.objectContaining({
          path: "stats.1",
          code: "ROW_ID_REQUIRED",
          locale: "de",
        }),
      ],
    });
    // The controls: a row lined up with the shared one takes its id, and a
    // row given its own id needs nothing more.
    expect("documents" in rows([{ caption: "eins" }])).toBe(true);
    expect("documents" in rows([{ id: "r1", caption: "eins" }])).toBe(true);
  });

  it("takes a numeric row id a list's own id field holds, as its rows are stored by, and refuses one given twice", () => {
    const rows = (stats: unknown[]) =>
      restoredDocuments(
        {
          ...entry({ stats }, { title: "Hallo", stats }),
          languages: {
            en: language({ title: "Hello", stats }),
            de: language({ title: "Hallo", stats }),
          },
        },
        LANGUAGES,
        true,
        BUCKETS
      );

    expect("documents" in rows([{ id: 7, caption: "Sieben" }])).toBe(true);
    // The same row's key whether its id is given as a number or as text.
    expect(
      rows([
        { id: 7, caption: "Sieben" },
        { id: "7", caption: "Sept" },
      ])
    ).toEqual({
      issues: ["en", "de"].map(locale =>
        expect.objectContaining({
          path: "stats.1.id",
          code: "DUPLICATE",
          locale,
        })
      ),
    });
    // A number no row is stored by is no id.
    expect(rows([{ id: Number.NaN, caption: "Keine" }])).toEqual({
      issues: ["en", "de"].map(locale =>
        expect.objectContaining({
          path: "stats.0",
          code: "ROW_ID_REQUIRED",
          locale,
        })
      ),
    });
  });

  it("lays a language's rows on the shared rows of the same numeric id, whatever their order", () => {
    const shaped = restoredDocuments(
      {
        ...entry(
          {
            stats: [
              { id: 1, count: 10 },
              { id: 2, count: 20 },
            ],
          },
          {
            title: "Hallo",
            stats: [
              { id: 2, caption: "Zwei" },
              { id: 1, caption: "Eins" },
            ],
          }
        ),
        languages: {
          en: language({
            title: "Hello",
            stats: [
              { id: 2, caption: "Two" },
              { id: 1, caption: "One" },
            ],
          }),
          de: language({
            title: "Hallo",
            stats: [
              { id: 2, caption: "Zwei" },
              { id: 1, caption: "Eins" },
            ],
          }),
        },
      },
      LANGUAGES,
      true,
      BUCKETS
    );

    expect(shaped).toEqual({
      documents: [
        expect.objectContaining({
          locale: "en",
          values: expect.objectContaining({
            stats: [
              { id: 1, count: 10, caption: "One" },
              { id: 2, count: 20, caption: "Two" },
            ],
          }),
        }),
        expect.objectContaining({
          locale: "de",
          values: expect.objectContaining({
            stats: [
              { id: 1, count: 10, caption: "Eins" },
              { id: 2, count: 20, caption: "Zwei" },
            ],
          }),
        }),
      ],
    });
  });

  it("keeps requiring a field group's instances to carry a text id", () => {
    const shaped = restoredDocuments(
      {
        ...entry({}, { title: "Hallo", links: [{ id: 7 }] }),
        languages: {
          en: language({ title: "Hello", links: [{ id: 7 }] }),
          de: language({ title: "Hallo", links: [{ id: 7 }] }),
        },
      },
      LANGUAGES,
      true,
      BUCKETS
    );

    expect(shaped).toEqual({
      issues: ["en", "de"].map(locale =>
        expect.objectContaining({
          path: "links.0",
          code: "ROW_ID_REQUIRED",
          locale,
        })
      ),
    });
  });

  it("refuses a language whose rows or shared values differ from the default language's, naming the field", () => {
    const shaped = (de: Record<string, unknown>) =>
      restoredDocuments(
        entry(
          {
            stats: [{ id: "r1", count: 1 }],
            meta: { layout: "wide" },
            links: [
              { id: "a", weight: 1 },
              { id: "b", weight: 2 },
            ],
          },
          { title: "Hallo", ...de }
        ),
        LANGUAGES,
        true,
        BUCKETS
      );
    const differs = (...paths: string[]) => ({
      issues: paths.map(path =>
        expect.objectContaining({
          path,
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        })
      ),
    });

    // A row the default language's list does not have: the list does not
    // line up with the shared one, so it is taken as given, without its count.
    expect(
      shaped({
        stats: [
          { id: "r1", caption: "eins" },
          { id: "r2", caption: "zwei" },
        ],
      })
    ).toEqual(differs("stats.0.count", "stats.1"));
    // A value every language shares, given otherwise.
    expect(shaped({ meta: { layout: "narrow" } })).toEqual(
      differs("meta.layout")
    );
    // A field group's instances, one of them left out.
    expect(shaped({ links: [{ id: "a", metaTitle: "A" }] })).toEqual(
      differs("links.1")
    );
    // The control: the same rows and shared values, with the language's own text.
    expect(
      "documents" in
        shaped({
          stats: [{ id: "r1", caption: "eins" }],
          meta: { layout: "wide" },
          links: [
            { id: "a", metaTitle: "A" },
            { id: "b", metaTitle: "B" },
          ],
        })
    ).toBe(true);
  });

  it("refuses a row with no id in a list nested in a shared row, and a row id given twice", () => {
    const shaped = (de: unknown[]) =>
      restoredDocuments(
        entry({}, { title: "Hallo", stats: de }),
        LANGUAGES,
        true,
        BUCKETS
      );

    expect(
      shaped([{ id: "r1", caption: "eins", notes: [{ text: "a" }] }])
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "stats.0.notes.0",
          code: "ROW_ID_REQUIRED",
          locale: "de",
        }),
      ],
    });
    expect(
      shaped([
        { id: "r1", caption: "eins" },
        { id: "r1", caption: "zwei" },
      ])
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "stats.1.id",
          code: "DUPLICATE",
          locale: "de",
        }),
      ],
    });
    // A list a group keeps in every language is checked as well.
    expect(
      restoredDocuments(
        entry({}, { title: "Hallo", meta: { links: [{ label: "eins" }] } }),
        LANGUAGES,
        true,
        BUCKETS
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "meta.links.0",
          code: "ROW_ID_REQUIRED",
          locale: "de",
        }),
      ],
    });
    // The control: nested rows with their ids, each id once, alike in every
    // language.
    expect(
      "documents" in
        restoredDocuments(
          entry(
            { stats: [{ id: "r1", notes: [{ id: "n1" }] }, { id: "r2" }] },
            {
              title: "Hallo",
              stats: [
                { id: "r1", caption: "eins", notes: [{ id: "n1", text: "a" }] },
                { id: "r2", caption: "zwei" },
              ],
            }
          ),
          LANGUAGES,
          true,
          BUCKETS
        )
    ).toBe(true);
  });

  it("refuses a working draft in a language the site lacks, or two in one language", () => {
    const draft = (locale: string | null) => ({
      locale,
      snapshot: {},
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    const withDrafts = (locales: (string | null)[]) =>
      restoredDocuments(
        {
          ...entry({}, { title: "Hallo" }),
          workingDrafts: locales.map(draft),
        },
        LANGUAGES,
        true,
        BUCKETS
      );

    expect(withDrafts(["fr", "en", "en"])).toEqual({
      issues: [
        expect.objectContaining({
          path: "workingDrafts.0",
          code: "UNKNOWN_LANGUAGE",
        }),
        expect.objectContaining({
          path: "workingDrafts.2",
          code: "DUPLICATE",
        }),
      ],
    });
    // The control: the shared draft and one in each language.
    expect("documents" in withDrafts([null, "en", "de"])).toBe(true);
  });

  it("CONTROL: with no buckets, as for a collection without languages, refuses neither", () => {
    expect(
      "documents" in
        restoredDocuments(
          entry({ title: "Shared" }, { rank: 2 }),
          LANGUAGES,
          true
        )
    ).toBe(true);
  });
});
