/**
 * Which part's draft each of a document's keys belongs to (`partKeysOf`).
 *
 * An unnamed group only arranges the form: its children are stored at the
 * level it sits in, so each one is a key of the document, a translated one the
 * language's, as the translations table holds it, and any other the shared
 * part's. Classifying only named top-level fields would leave those keys in
 * neither draft, and a held edit to one would be lost.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../i18n/per-language-storage";
import {
  combinedDraft,
  draftSlotParts,
  heldDraftAsText,
  partKeysOf,
  partsWritten,
  storePartDrafts,
  type PartKeys,
} from "../part-drafts";
import type { VersionRow, VersionsRepository } from "../versions-repository";

describe("partKeysOf", () => {
  // As stored: a text field in an unnamed group is the language's, as a top-level one is, its
  // number the shared part's, and a relation kept in a junction marked translated the shared
  // part's, so a held edit to each is promoted where it is stored.
  it("classifies the fields of an unnamed group as stored, and a junction relation into the shared part", async () => {
    const details = {
      type: "group",
      fields: [
        { type: "number", name: "rank" },
        { type: "text", name: "caption" },
      ],
    };
    const topics = {
      type: "relationship",
      name: "topics",
      localized: true,
      options: { relationType: "manyToMany", target: "topics" },
    };
    const keys = await partKeysOf([
      { type: "text", name: "title" },
      details,
      topics,
    ]);

    expect([...keys.language].sort()).toEqual(["caption", "title"]);
    expect([...keys.shared].sort()).toEqual(["rank", "slug", "topics"]);
  });

  it("keeps a named group as one key of its own", async () => {
    const meta = {
      type: "group",
      name: "meta",
      fields: [{ type: "number", name: "weight" }],
    };
    const keys = await partKeysOf([{ type: "number", name: "views" }, meta]);

    // The group's value is one stored key; its children are not top-level.
    expect([...keys.language, ...keys.shared].sort()).toEqual([
      "meta",
      "slug",
      "title",
      "views",
    ]);
  });

  // A draft's part follows where the value is stored. A named group or
  // repeater is stored whole on the shared row, a component inside it
  // included, so its key is the shared draft's: a publish of it writes the
  // shared row, and every language shows it.
  it("keeps a named container that holds a component in the shared part, where it is stored", async () => {
    const layout = {
      type: "group",
      name: "layout",
      fields: [{ type: "component", name: "hero", component: "hero" }],
    };
    const items = {
      type: "repeater",
      name: "items",
      fields: [
        {
          type: "group",
          name: "inner",
          fields: [{ type: "component", name: "cta", component: "cta" }],
        },
      ],
    };
    const stats = {
      type: "group",
      name: "stats",
      fields: [{ type: "number", name: "views" }],
    };
    const keys = await partKeysOf([layout, items, stats]);

    expect([...keys.language]).toEqual([]);
    expect([...keys.shared].sort()).toEqual([
      "items",
      "layout",
      "slug",
      "stats",
      "title",
    ]);
  });

  // Every collection's entries carry a system `title` and `slug`, stored on
  // the shared row and left out of the stored field list. Undeclared, they are
  // the shared draft's, so a held edit to one is kept; declared, the
  // declaration decides.
  it("keeps the system title and slug in the shared part unless they are declared", async () => {
    const undeclared = await partKeysOf([{ type: "text", name: "body" }]);
    expect([...undeclared.language]).toEqual(["body"]);
    expect([...undeclared.shared].sort()).toEqual(["slug", "title"]);

    const declared = await partKeysOf([
      { type: "text", name: "title" },
      { type: "text", name: "body" },
    ]);
    expect([...declared.language].sort()).toEqual(["body", "title"]);
    expect([...declared.shared]).toEqual(["slug"]);
  });
});

/**
 * The parts a write records on its version (`partsWritten`), from the keys it
 * set: a language only for its own keys or its own status, the shared part
 * only for a shared key, and a write under no language always the one shared
 * part.
 */
describe("partsWritten", () => {
  const keys = {
    language: new Set(["title"]),
    shared: new Set(["views", "slug"]),
    structured: new Map(),
  };

  it("names the language of a held save that set a translated value, and not the shared part", () => {
    expect(
      partsWritten({ locale: "es", touched: new Set(["title"]), keys })
    ).toEqual({ locales: ["es"], shared: false });
  });

  it("names only the shared part for a held save in a language that set a shared value alone", () => {
    expect(
      partsWritten({ locale: "es", touched: new Set(["views"]), keys })
    ).toEqual({ locales: [], shared: true });
  });

  it("names no language for a write that set a shared value and not the language's status", () => {
    expect(
      partsWritten({
        locale: "es",
        touched: new Set(["views", "updatedAt"]),
        keys,
        statusWritten: false,
      })
    ).toEqual({ locales: [], shared: true });
  });

  it("names the language of a write that set no value of it but its status, as a publish by status alone", () => {
    expect(
      partsWritten({
        locale: "es",
        touched: new Set(["status", "updatedAt"]),
        keys,
        statusWritten: true,
      })
    ).toEqual({ locales: ["es"], shared: false });
  });

  it("names the shared part for a write of the document's own status", () => {
    expect(
      partsWritten({
        locale: "en",
        touched: new Set(["status"]),
        keys,
        statusWritten: true,
        documentStatusWritten: true,
      })
    ).toEqual({ locales: ["en"], shared: true });
  });

  it("names the shared part alone for a write under no language, whatever it set", () => {
    expect(
      partsWritten({ locale: null, touched: new Set(["title"]), keys })
    ).toEqual({ locales: [], shared: true });
  });
});

/**
 * A document that keeps no translations of its own stores every field on its
 * shared row; only its components, kept per language whatever their parent,
 * belong to a language.
 */
describe("partKeysOf, for a document without translations of its own", () => {
  it("puts its own fields in the shared part and its components in the language", async () => {
    const banner = { type: "component", name: "banner", component: "banner" };
    const keys = await partKeysOf([{ type: "text", name: "title" }, banner], {
      translated: false,
    });

    expect([...keys.language]).toEqual(["banner"]);
    expect([...keys.shared].sort()).toEqual(["slug", "title"]);
  });
});

/** The part a working draft's row records, by the slot it is kept under. */
describe("draftSlotParts", () => {
  afterEach(() => _resetPerLanguageStorage());

  it("names the shared part for the shared draft", () => {
    setPerLanguageStorage(true);
    expect(draftSlotParts(null)).toEqual({ locales: [], shared: true });
  });

  it("names the language alone for a language's draft kept by part", () => {
    setPerLanguageStorage(true);
    expect(draftSlotParts("es")).toEqual({ locales: ["es"], shared: false });
  });

  it("names the language and the shared part for a whole document kept in one language", () => {
    setPerLanguageStorage(false);
    expect(draftSlotParts("es")).toEqual({ locales: ["es"], shared: true });
  });
});

/**
 * A repeater or group that keeps one structure across languages is held by both parts: its
 * structure (rows, ids, order, shared values) by the shared part, the text inside by each
 * language, keyed by row id. The broken implementations these separate: the field filed whole in
 * one part (a translation starting a shared draft, or a reorder held for one language alone), a
 * language's draft keeping its own copy of the structure, and the shared draft carrying the text
 * of the language that saved it.
 */
describe("a structured field's shares", () => {
  const slides = {
    type: "repeater",
    name: "slides",
    fields: [
      { type: "text", name: "caption" },
      { type: "number", name: "rank" },
    ],
  };
  const live = {
    slides: [
      { id: "r1", caption: "primero", rank: 1 },
      { id: "r2", caption: "segundo", rank: 2 },
    ],
  };
  const row = (snapshot: Record<string, unknown>) =>
    ({ snapshot }) as unknown as VersionRow;

  it("files a repeater holding text in neither whole part, with what it translates inside", async () => {
    const keys = await partKeysOf([{ type: "text", name: "title" }, slides]);

    expect([...keys.structured.keys()]).toEqual(["slides"]);
    expect(keys.structured.get("slides")).toMatchObject({
      kind: "repeater",
      texts: ["caption"],
    });
    expect([...keys.language]).toEqual(["title"]);
    expect([...keys.shared].sort()).toEqual(["slug"]);
  });

  it("keeps the repeater whole in the shared part of a document without translations", async () => {
    const keys = await partKeysOf([slides], { translated: false });

    expect(keys.structured.size).toBe(0);
    expect([...keys.shared]).toContain("slides");
  });

  it("names the language alone for a changed caption, the shared part alone for a reorder", async () => {
    const keys = await partKeysOf([slides]);
    const touched = new Set(["slides"]);

    expect(
      partsWritten({
        locale: "es",
        touched,
        keys,
        values: {
          before: live,
          after: {
            slides: [
              { id: "r1", caption: "primero 2", rank: 1 },
              { id: "r2", caption: "segundo", rank: 2 },
            ],
          },
        },
      })
    ).toEqual({ locales: ["es"], shared: false });
    expect(
      partsWritten({
        locale: "es",
        touched,
        keys,
        values: {
          before: live,
          after: { slides: [...live.slides].reverse() },
        },
      })
    ).toEqual({ locales: [], shared: true });
    // A blank and an absent value read alike: nothing changed.
    expect(
      partsWritten({
        locale: "es",
        touched,
        keys,
        values: {
          before: { slides: [{ id: "r1", caption: null, rank: 1 }] },
          after: { slides: [{ id: "r1", rank: 1 }] },
        },
      })
    ).toEqual({ locales: [], shared: false });
    // Without the values to judge by, both shares count as changed.
    expect(partsWritten({ locale: "es", touched, keys })).toEqual({
      locales: ["es"],
      shared: true,
    });
  });

  it("lays a language's held text on the shared draft's structure, each row by its id", async () => {
    const keys = await partKeysOf([slides]);
    const combined = combinedDraft(
      {},
      {
        shared: row({
          slides: [
            { id: "r2", rank: 20 },
            { id: "r1", rank: 1 },
          ],
        }),
        language: row({ slides: { r1: { caption: "primero 2" } } }),
      },
      { keys, live }
    );

    // The held order and shared value; the held text on its own row, the live text on the other.
    expect(combined.slides).toEqual([
      { id: "r2", caption: "segundo", rank: 20 },
      { id: "r1", caption: "primero 2", rank: 1 },
    ]);
  });

  it("lays a language's held text on the live structure, never on a copy of its own", async () => {
    const keys = await partKeysOf([slides]);
    const reordered = { slides: [...live.slides].reverse() };
    const combined = combinedDraft(
      {},
      { language: row({ slides: { r1: { caption: "primero 2" } } }) },
      { keys, live: reordered }
    );

    expect(combined.slides).toEqual([
      { id: "r2", caption: "segundo", rank: 2 },
      { id: "r1", caption: "primero 2", rank: 1 },
    ]);
  });

  // A held draft that clears a text means it: publishing it clears the text, rather than putting
  // back the translation the language has live.
  it("keeps a text a language's held draft clears, rather than the live one", async () => {
    const keys = await partKeysOf([slides]);
    const combined = combinedDraft(
      {},
      { language: row({ slides: { r1: { caption: "" } } }) },
      { keys, live }
    );

    expect(combined.slides).toEqual([
      { id: "r1", caption: null, rank: 1 },
      { id: "r2", caption: "segundo", rank: 2 },
    ]);
  });

  it("leaves out a language's held text with no structure to lay it on", async () => {
    const keys = await partKeysOf([slides]);
    const combined = combinedDraft(
      {},
      { language: row({ slides: { r1: { caption: "primero 2" } } }) },
      { keys, live: {} }
    );

    expect(combined).not.toHaveProperty("slides");
  });

  /** A versions store that records the drafts written to it, by slot. */
  function recordingRepo() {
    const written = new Map<string | null, Record<string, unknown>>();
    const repo = {
      upsertWorkingDraft: (draft: {
        locale: string | null;
        snapshot: Record<string, unknown>;
      }) => {
        written.set(draft.locale, draft.snapshot);
        return Promise.resolve();
      },
    } as unknown as VersionsRepository;
    return { repo, written };
  }

  it("stores a held caption in the language's draft alone, keyed by row id", async () => {
    const keys = await partKeysOf([slides]);
    const { repo, written } = recordingRepo();

    await storePartDrafts(repo, {
      ref: { scopeKind: "single", scopeSlug: "site", entryId: "1" },
      locale: "es",
      document: {
        slides: [
          { id: "r1", caption: "primero 2", rank: 1 },
          { id: "r2", caption: "segundo", rank: 2 },
        ],
      },
      before: live,
      touched: new Set(["slides"]),
      keys,
      existing: {},
    });

    expect([...written.keys()]).toEqual(["es"]);
    expect(written.get("es")).toEqual({
      slides: { r1: { caption: "primero 2" }, r2: { caption: "segundo" } },
    });
  });

  it("stores a held reorder in the shared draft alone, as structure without any text", async () => {
    const keys = await partKeysOf([slides]);
    const { repo, written } = recordingRepo();

    await storePartDrafts(repo, {
      ref: { scopeKind: "single", scopeSlug: "site", entryId: "1" },
      locale: "es",
      document: { slides: [...live.slides].reverse() },
      before: live,
      touched: new Set(["slides"]),
      keys,
      existing: {},
    });

    expect([...written.keys()]).toEqual([null]);
    expect(written.get(null)).toEqual({
      slides: [
        { id: "r2", rank: 2 },
        { id: "r1", rank: 1 },
      ],
    });
  });
});

/**
 * A field offering several component types holds one instance where it is not repeatable. The live
 * document, as a read gives it, holds that instance in a list, and a save gives the instance
 * itself. The broken implementation these separate takes the list for a value without text: the
 * other language's form then opens empty, a held text is passed over, and a save of the title
 * counts as a change of the shared part.
 */
describe("one instance of several component types, live in a list", () => {
  // Instances' ids, UUIDs as the system gives them: a held draft keeps their text by them.
  const I1 = "1f0c2b5e-0000-4000-8000-0000000000f1";
  const I2 = "1f0c2b5e-0000-4000-8000-0000000000f2";
  const lead = {
    type: "component",
    name: "lead",
    components: ["hero", "cta"],
  };
  const components = (slug: string) =>
    slug === "hero"
      ? [
          { type: "text", name: "title" },
          { type: "number", name: "size" },
        ]
      : slug === "cta"
        ? [{ type: "text", name: "label" }]
        : undefined;
  const keysOf = () =>
    partKeysOf([{ type: "text", name: "title" }, lead], { components });
  const hero = (title: string, size = 1) => ({
    id: I1,
    _componentType: "hero",
    title,
    size,
  });
  const structure = { id: I1, _componentType: "hero", size: 1 };
  const row = (snapshot: Record<string, unknown>) =>
    ({ snapshot }) as unknown as VersionRow;
  const leadOf = (document: Record<string, unknown>): unknown =>
    Array.isArray(document.lead) ? document.lead[0] : document.lead;

  it("shows a language its own live text where only the shared part is held", async () => {
    const combined = combinedDraft(
      {},
      { shared: row({ lead: structure }) },
      { keys: await keysOf(), live: { lead: [hero("Hola")] } }
    );
    expect(leadOf(combined)).toEqual(hero("Hola"));
  });

  it("lays a language's held text on the live instance", async () => {
    const combined = combinedDraft(
      {},
      { language: row({ lead: { title: "Hola 2" } }) },
      { keys: await keysOf(), live: { lead: [hero("Hola")] } }
    );
    expect(leadOf(combined)).toEqual(hero("Hola 2"));
  });

  // An earlier release left a value out of the shared part where a rule kept it from the person who
  // saved. Broken by showing it as empty, which the next save of the form then sends.
  it.each([
    ["not named in the shared part, as it is live", {}, 1],
    ["emptied in the shared part, as empty", { size: null }, null],
    ["changed in the shared part, as changed", { size: 2 }, 2],
  ])("shows a shared value %s", async (_what, size, shown) => {
    const { size: _size, ...unnamed } = structure;
    const combined = combinedDraft(
      {},
      { shared: row({ lead: { ...unnamed, ...size } }) },
      { keys: await keysOf(), live: { lead: [hero("Hola")] } }
    );
    expect(leadOf(combined)).toEqual({ ...hero("Hola"), size: shown });
  });

  it("gives an instance of another kind, or another one, nothing of the live one", async () => {
    const keys = await keysOf();
    const live = { lead: [hero("Hola")] };
    for (const lead of [
      { id: I2, _componentType: "hero" },
      { id: I1, _componentType: "cta" },
    ]) {
      const combined = combinedDraft(
        {},
        { shared: row({ lead }) },
        { keys, live }
      );
      const { size, title } = leadOf(combined) as Record<string, unknown>;
      expect([size ?? null, title ?? null]).toEqual([null, null]);
    }
  });

  // Shared parts stored by an earlier release hold the list, one language's text included.
  it("never shows a language the text a held shared part carries from another", async () => {
    const shared = row({ lead: [hero("Hello")] });
    const keys = await keysOf();
    const live = { lead: [hero("Hola")] };
    expect(
      leadOf(
        combinedDraft(
          {},
          { shared, language: row({ lead: { title: "Hola 2" } }) },
          { keys, live }
        )
      )
    ).toEqual(hero("Hola 2"));
    expect(leadOf(combinedDraft({}, { shared }, { keys, live }))).toEqual(
      hero("Hola")
    );
    expect(
      leadOf(combinedDraft({}, { shared }, { keys, live: { lead: [] } }))
    ).toMatchObject({ _componentType: "hero", title: null });
  });

  // A new row's text no part holds is unset, not `null`: `null` is a value set empty, and its save
  // fills a default only where a value is unset, as for a change kept whole.
  // A new row's text no part holds is unset where a language's text is laid on it, not `null`:
  // `null` is a value set empty, and its save fills a default only where a value is unset, as for
  // a change kept whole. The shared part on its own lays no language's text, and its new rows read
  // `null` as before: a row holding nothing but its kind would read as no row.
  it("leaves a new instance's text no part holds unset under a language's text, and null otherwise", async () => {
    const keys = await keysOf();
    const live = { lead: [hero("Hola")] };
    const another = { id: I2, _componentType: "hero", size: 3 };
    const combined = (
      language: Record<string, unknown> | undefined,
      liveNow: Record<string, unknown> = live
    ) =>
      leadOf(
        combinedDraft(
          {},
          {
            shared: row({ lead: another }),
            ...(language ? { language: row({ lead: language }) } : {}),
          },
          { keys, live: liveNow }
        )
      );
    // Put in place of the live one, and with none live, under a language's text kept for it.
    expect(combined({ [I2]: { size: 3 } })).toEqual(another);
    expect(combined({ [I2]: { size: 3 } }, { lead: [] })).toEqual(another);
    // A language holding text for the replaced instance alone lays none on this one: it reads as
    // the shared part on its own gives it, so it never reads as no instance at all.
    expect(combined({ [I1]: { title: "Hola 2" } })).toEqual({
      ...another,
      title: null,
    });
    // What a language holds is laid on it, a text it sets empty included.
    expect(combined({ title: "Nuevo" })).toEqual({
      ...another,
      title: "Nuevo",
    });
    expect(combined({ title: "" })).toEqual({ ...another, title: null });
    // The shared part on its own: `null`, as before.
    expect(combined(undefined)).toEqual({ ...another, title: null });
    // The stored instance: its live text, or `null` where it has none, as before.
    expect(
      leadOf(
        combinedDraft({}, { shared: row({ lead: structure }) }, { keys, live })
      )
    ).toEqual(hero("Hola"));
    expect(
      leadOf(
        combinedDraft(
          {},
          { shared: row({ lead: structure }) },
          {
            keys,
            live: { lead: [structure] },
          }
        )
      )
    ).toEqual({ ...structure, title: null });
  });

  it("lays a live row's text on the waiting row of its kind alone", async () => {
    const list = { ...lead, repeatable: true };
    const keys = await partKeysOf([list], {
      components: (slug: string) => [
        { type: "text", name: "title" },
        ...(slug === "hero" ? [{ type: "number", name: "size" }] : []),
      ],
    });
    const waiting = (kind: string) =>
      combinedDraft(
        {},
        { shared: row({ lead: [{ id: I1, _componentType: kind }] }) },
        { keys, live: { lead: [hero("Hola")] } }
      ).lead;
    expect(waiting("hero")).toMatchObject([{ title: "Hola" }]);
    expect(waiting("cta")).toEqual([
      { id: I1, _componentType: "cta", title: null },
    ]);
  });

  it.each([
    ["on the document", (level: Record<string, unknown>) => level],
    ["in another group", (level: Record<string, unknown>) => ({ deep: level })],
  ])(
    "shows a plain group %s as the change holds it, over its live text, whatever type key either holds",
    async (_where, inside) => {
      const words = [
        { type: "text", name: "words" },
        { type: "text", name: "more" },
        { type: "number", name: "size" },
      ];
      const meta = {
        type: "group",
        name: "meta",
        fields: [...words, { type: "group", name: "deep", fields: words }],
      };
      const keys = await partKeysOf([meta], { components });
      const shown = (
        waiting: Record<string, unknown>,
        text: Record<string, unknown> | undefined
      ) =>
        combinedDraft(
          {},
          {
            shared: row({ meta: inside(waiting) }),
            ...(text ? { language: row({ meta: inside(text) }) } : {}),
          },
          {
            keys,
            live: {
              meta: inside({
                _componentType: "one",
                words: "Hola",
                more: "Mas",
                size: 1,
              }),
            },
          }
        ).meta;
      expect(shown({ _componentType: "two" }, undefined)).toMatchObject(
        inside({ words: "Hola", more: "Mas" })
      );
      expect(
        shown({ _componentType: "two" }, { words: "Nuevo" })
      ).toMatchObject(inside({ words: "Nuevo", more: "Mas" }));
      // A value the change took out of the group stays out of it.
      const same = shown({ _componentType: "one" }, undefined);
      expect(JSON.stringify(same)).not.toContain('"size"');
    }
  );

  it("lays a live row's text on a plain repeater's row whatever type key either holds", async () => {
    const lines = {
      type: "repeater",
      name: "lines",
      fields: [{ type: "text", name: "words" }],
    };
    const keys = await partKeysOf([lines], { components });
    const line = (more: Record<string, unknown>) => [{ id: I1, ...more }];
    const combined = combinedDraft(
      {},
      { shared: row({ lines: line({ _componentType: "one" }) }) },
      {
        keys,
        live: { lines: line({ _componentType: "two", words: "Hola" }) },
      }
    );
    expect(combined.lines).toMatchObject([{ words: "Hola" }]);
  });

  // A field offering one field group still names each instance's and matches it by id: a block
  // under another id is a new row, as the save makes it, not the live block filled in.
  it("tells a new block of a field offering one field group by its id", async () => {
    // Named before it is passed, as `lead` above is: a field config carries keys, `components`
    // among them, that the shape `partKeysOf` reads does not declare.
    const onlyHero = { type: "component", name: "lead", components: ["hero"] };
    const keys = await partKeysOf([onlyHero], { components });
    const another = { id: I2, _componentType: "hero", size: 3 };
    expect(
      leadOf(
        combinedDraft(
          {},
          {
            shared: row({ lead: another }),
            // The language's text, kept by the instance it was written for.
            language: row({ lead: { [I2]: { size: 3 } } }),
          },
          { keys, live: { lead: [hero("Hola")] } }
        )
      )
    ).toEqual(another);
  });

  it("reads every instance as before for a reader with no live document to hand", async () => {
    const keys = await keysOf();
    const another = { id: I2, _componentType: "hero", size: 3 };
    expect(
      leadOf(
        combinedDraft(
          {},
          { shared: row({ lead: another }) },
          { keys, live: {} }
        )
      )
    ).toEqual({ ...another, title: null });
  });

  it("changes neither part where a save sends the instance the list holds", async () => {
    const changed = async (after: unknown) =>
      partsWritten({
        locale: "es",
        touched: new Set(["lead"]),
        keys: await keysOf(),
        values: { before: { lead: [hero("Hola")] }, after: { lead: after } },
      });
    expect(await changed(hero("Hola"))).toEqual({ locales: [], shared: false });
    // The controls: its text is the language's, its size and its going are everyone's.
    expect(await changed(hero("Hola 2"))).toEqual({
      locales: ["es"],
      shared: false,
    });
    expect(await changed(hero("Hola", 2))).toEqual({
      locales: [],
      shared: true,
    });
    expect((await changed(null)).shared).toBe(true);
  });

  it("holds a restored list as the shared part without its text, and the text as the language's", async () => {
    const written = new Map<string | null, Record<string, unknown>>();
    const repo = {
      upsertWorkingDraft: (draft: {
        locale: string | null;
        snapshot: Record<string, unknown>;
      }) => {
        written.set(draft.locale, draft.snapshot);
        return Promise.resolve();
      },
    } as unknown as VersionsRepository;
    await storePartDrafts(repo, {
      ref: { scopeKind: "single", scopeSlug: "site", entryId: "1" },
      locale: "es",
      document: { title: "Uno", lead: [hero("Hola 2", 2)] },
      before: { title: "Uno", lead: [hero("Hola")] },
      touched: new Set(["title", "lead"]),
      keys: await keysOf(),
      existing: {},
    });
    expect(leadOf(written.get(null)!)).toEqual({ ...structure, size: 2 });
    // The text kept by the instance it was written for, naming its field group.
    expect(written.get("es")).toEqual({
      title: "Uno",
      lead: { [I1]: { _componentType: "hero", title: "Hola 2" } },
    });
  });
});

describe("heldDraftAsText", () => {
  const X = "1f0c2b5e-0000-4000-8000-0000000000aa";
  const Y = "1f0c2b5e-0000-4000-8000-0000000000bb";
  const keys: PartKeys = {
    language: new Set(["title"]),
    shared: new Set(),
    structured: new Map([
      [
        "block",
        {
          kind: "group" as const,
          texts: ["words"],
          inner: {},
          fieldGroup: true as const,
        },
      ],
    ]),
  };

  it("puts a group's text back by field name, for the instance the shared draft holds", () => {
    const language = {
      title: "eins",
      block: { [X]: { words: "X de" }, [Y]: { words: "Y de" } },
    };
    expect(
      heldDraftAsText(
        language,
        keys,
        { block: { id: Y, words: null } },
        { block: { id: X } }
      )
    ).toEqual({ title: "eins", block: { words: "Y de" } });
  });

  // Broken by guessing the instance from the held text: text held for X is never laid on Y.
  it("lays it on the live instance where no shared draft holds the field, and on nothing else", () => {
    const held = { block: { [X]: { words: "X de" } } };
    expect(heldDraftAsText(held, keys, {}, { block: { id: X } })).toEqual({
      block: { words: "X de" },
    });
    expect(heldDraftAsText(held, keys, {}, { block: { id: Y } })).toEqual({
      block: {},
    });
    // A field the shared draft cleared holds no instance: the text is laid on none.
    expect(
      heldDraftAsText(held, keys, { block: null }, { block: { id: X } })
    ).toEqual({ block: {} });
  });

  it("puts back a group's text inside a group with no id, by the live structure", () => {
    const nested: PartKeys = {
      language: new Set(),
      shared: new Set(),
      structured: new Map([
        [
          "layout",
          {
            kind: "group" as const,
            texts: [],
            inner: {
              hero: {
                kind: "group",
                texts: ["title"],
                inner: {},
                fieldGroup: true,
              },
            },
          },
        ],
      ]),
    };
    expect(
      heldDraftAsText(
        { layout: { hero: { [X]: { title: "Unsaved" } } } },
        nested,
        {},
        { layout: { hero: { id: X, title: "Live" } } }
      )
    ).toEqual({ layout: { hero: { title: "Unsaved" } } });
  });

  it("leaves a text held before it was kept by instance as it is", () => {
    const legacy = { block: { words: "old de" } };
    expect(heldDraftAsText(legacy, keys, { block: { id: Y } }, {})).toEqual(
      legacy
    );
  });
});
