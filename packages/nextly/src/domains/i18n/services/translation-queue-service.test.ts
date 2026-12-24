import { describe, expect, it } from "vitest";

import type { TranslationUnit } from "../pipeline/document-units";
import { unitProvenancePath, type UnitAddress } from "../pipeline/unit-address";

import {
  byQueueOrder,
  classifyQueueFields,
  decodeQueueCursor,
  defaultTextOf,
  draftedUnitRecord,
  encodeQueueCursor,
  fieldsHeldToUnits,
  hasNestedTexts,
  queueUnitsOf,
  queueUnitState,
  readableInRead,
  standsAfter,
  unitLabel,
  type QueueCursor,
} from "./translation-queue-service";

describe("the queue cursor", () => {
  it("travels round the wire as itself", () => {
    const cursor: QueueCursor = {
      v: 1,
      collections: {
        pages: ["2026-12-06T10:00:00.000Z", "doc-1"],
        notes: null,
      },
      singlesDone: ["banner"],
    };
    expect(decodeQueueCursor(encodeQueueCursor(cursor))).toEqual(cursor);
  });

  it("reads nothing as the first page, and junk as nothing", () => {
    expect(decodeQueueCursor(null)).toBeNull();
    expect(decodeQueueCursor(undefined)).toBeNull();
    expect(decodeQueueCursor("")).toBeNull();
    expect(decodeQueueCursor("not base64 at all!!!")).toBeNull();
    expect(
      decodeQueueCursor(encodeQueueCursor({ unexpected: true } as never))
    ).toBeNull();
    // A cursor of another version is one nothing can read.
    expect(
      decodeQueueCursor(
        encodeQueueCursor({
          v: 2,
          collections: {},
          singlesDone: [],
        } as never)
      )
    ).toBeNull();
  });

  it("keeps the positions it can read and drops the one it cannot", () => {
    const good = encodeQueueCursor({
      v: 1,
      collections: { pages: ["2026-12-06T10:00:00.000Z", "a"] },
      singlesDone: [],
    });
    const mixed = Buffer.from(
      JSON.stringify({
        v: 1,
        collections: {
          pages: ["2026-12-06T10:00:00.000Z", "a"],
          notes: "junk",
        },
        singlesDone: ["banner", 7],
      })
    ).toString("base64url");
    expect(decodeQueueCursor(mixed)).toEqual({
      v: 1,
      collections: { pages: ["2026-12-06T10:00:00.000Z", "a"] },
      singlesDone: ["banner"],
    });
    expect(decodeQueueCursor(good)?.collections.pages).toEqual([
      "2026-12-06T10:00:00.000Z",
      "a",
    ]);
  });
});

describe("the queue's order", () => {
  const at = (updatedAt: string, id: string) => ({ updatedAt, id });

  it("orders by the instant, most recent first", () => {
    expect(
      byQueueOrder(
        at("2026-12-06T10:00:00.000Z", "a"),
        at("2026-12-05T10:00:00.000Z", "b")
      )
    ).toBeLessThan(0);
    expect(
      byQueueOrder(
        at("2026-12-05T10:00:00.000Z", "b"),
        at("2026-12-06T10:00:00.000Z", "a")
      )
    ).toBeGreaterThan(0);
    // One moment, different ids: the id decides, ascending.
    expect(
      byQueueOrder(
        at("2026-12-06T10:00:00.000Z", "a"),
        at("2026-12-06T10:00:00.000Z", "z")
      )
    ).toBeLessThan(0);
  });

  it("breaks a tie by the id, ascending", () => {
    expect(
      byQueueOrder(
        at("2026-12-06T10:00:00.000Z", "a"),
        at("2026-12-06T10:00:00.000Z", "b")
      )
    ).toBeLessThan(0);
    expect(
      byQueueOrder(
        at("2026-12-06T10:00:00.000Z", "b"),
        at("2026-12-06T10:00:00.000Z", "a")
      )
    ).toBeGreaterThan(0);
  });

  it("sorts an unparseable stamp last, as the worklist's order does", () => {
    expect(
      byQueueOrder(at("not a date", "a"), at("2026-12-06T10:00:00.000Z", "b"))
    ).toBeGreaterThan(0);
    expect(
      byQueueOrder(at("2026-12-06T10:00:00.000Z", "b"), at("not a date", "a"))
    ).toBeLessThan(0);
    // Two unparseable stamps are one tie, broken by the id.
    expect(
      byQueueOrder(at("not a date", "b"), at("also not", "a"))
    ).toBeGreaterThan(0);
  });

  it("seeks strictly past a position, further down a most-recent-first list", () => {
    const at = (updatedAt: string, id: string) => ({ updatedAt, id });
    // The list runs newest first, so the rows past a position are its ELDERS:
    // a row the position's document was written after stands after it.
    expect(
      standsAfter(at("2026-12-05T10:00:00.000Z", "z"), [
        "2026-12-06T10:00:00.000Z",
        "a",
      ])
    ).toBe(true);
    // The same instant, greater id: the tie-break's later side.
    expect(
      standsAfter(at("2026-12-06T10:00:00.000Z", "b"), [
        "2026-12-06T10:00:00.000Z",
        "a",
      ])
    ).toBe(true);
    // A row the position stands after -- newer, or the position itself -- is
    // not past it: a seek cannot serve the same row twice.
    expect(
      standsAfter(at("2026-12-06T10:00:00.000Z", "a"), [
        "2026-12-06T10:00:00.000Z",
        "a",
      ])
    ).toBe(false);
    expect(
      standsAfter(at("2026-12-07T10:00:00.000Z", "a"), [
        "2026-12-06T10:00:00.000Z",
        "a",
      ])
    ).toBe(false);
  });
});

describe("the queue's field classification", () => {
  const base = {
    locale: "de",
    defaultLocale: "en",
    provenance: undefined,
    drafted: undefined,
    documentOutOfDate: false,
    labelOf: (name: string) => name,
  };

  /**
   * The classification as the endpoint asks it: each field judged by the
   * languages the read kept on it.
   */
  const classify = (
    args: Omit<Parameters<typeof classifyQueueFields>[0], "mayRead">
  ) =>
    classifyQueueFields({
      ...args,
      mayRead: readableInRead(args.perLanguage),
    });

  it("takes the read's verdict off the languages each field kept", () => {
    const mayRead = readableInRead({
      title: { en: "Hello", de: null },
      secret: { en: "Hidden" },
    });
    // A language nobody wrote is kept as null: readable, holding no value.
    expect(mayRead("title", "de")).toBe(true);
    // A language the read removed from a field is withheld there.
    expect(mayRead("secret", "de")).toBe(false);
    expect(mayRead("secret", "en")).toBe(true);
    // A field the read did not keep is readable in no language.
    expect(mayRead("internal", "en")).toBe(false);
  });

  it("lists no field the read withheld the language worked on from, though no field holds it", () => {
    // One translatable field, its read rule refusing German: German is gone
    // from every field because the read withheld it, not because nobody
    // wrote it.
    const args = {
      ...base,
      perLanguage: { body: { en: "Hello" } },
      provenance: {
        body: { origin: "person", sourceLocale: "en", outOfDate: true },
      },
      documentOutOfDate: true,
    };
    const refusesGerman = (_name: string, code: string) => code !== "de";
    for (const work of ["missing", "outOfDate", "all"] as const) {
      expect(
        classifyQueueFields({ ...args, work, mayRead: refusesGerman })
      ).toEqual([]);
    }
    // The same values with German admitted: the field is missing work.
    expect(
      classifyQueueFields({ ...args, work: "missing", mayRead: () => true })
    ).toEqual([{ name: "body", label: "body", state: "missing" }]);
  });

  it("lists no field the read withheld the default language from, though no field holds it", () => {
    const args = {
      ...base,
      work: "outOfDate" as const,
      documentOutOfDate: true,
      perLanguage: { body: { de: "Alt" } },
      provenance: {
        body: { origin: "person", sourceLocale: "en", outOfDate: true },
      },
    };
    expect(
      classifyQueueFields({
        ...args,
        mayRead: (_name: string, code: string) => code !== "en",
      })
    ).toEqual([]);
    // English admitted: the field is out of date.
    expect(
      classifyQueueFields({ ...args, mayRead: () => true }).map(f => f.state)
    ).toEqual(["outOfDate"]);
  });

  it("reads a missing field off the two languages' values", () => {
    const fields = classify({
      ...base,
      work: "missing",
      perLanguage: {
        title: { en: "Hello", de: "" },
        summary: { en: "A summary", de: "Zusammenfassung" },
      },
    });
    expect(fields).toEqual([
      { name: "title", label: "title", state: "missing" },
    ]);
  });

  it("tells a language nobody wrote from a field a rule refused", () => {
    const fields = classify({
      ...base,
      work: "missing",
      // The title holds a blank German value: nobody wrote it, and it is
      // missing work. `secret` holds no German key: the read refused it
      // there, and the queue names no field its caller cannot see.
      perLanguage: {
        title: { en: "Hello", de: "" },
        secret: { en: "Hidden" },
        summary: { en: "A summary", de: "Zusammenfassung" },
      },
    });
    expect(fields).toEqual([
      { name: "title", label: "title", state: "missing" },
    ]);
  });

  it("tells an out-of-date field by its record, and a legacy one by the document", () => {
    const recorded = classify({
      ...base,
      work: "outOfDate",
      documentOutOfDate: true,
      perLanguage: {
        title: { en: "New", de: "Alt" },
        legacy: { en: "New", de: "Alt" },
        settled: { en: "New", de: "Alt" },
      },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: true },
        legacy: undefined,
        settled: { origin: "person", sourceLocale: "en", outOfDate: false },
      } as never,
    });
    expect(recorded.map(f => [f.name, f.state])).toEqual([
      ["title", "outOfDate"],
      ["legacy", "mayBeOutOfDate"],
    ]);
    expect(recorded[0]).toMatchObject({ origin: "person", sourceLocale: "en" });
  });

  it("tells a value of unknown origin whose source moved as maybe out of date, whatever the document says", () => {
    const fields = classify({
      ...base,
      work: "outOfDate",
      // Another field of the language was saved since: the language-level
      // answer no longer says the document is behind.
      documentOutOfDate: false,
      perLanguage: {
        title: { en: "New", de: "Neu" },
        summary: { en: "New", de: "Alt" },
      },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: false },
        summary: { origin: "unknown", sourceLocale: "en", outOfDate: true },
      },
    });
    expect(fields).toEqual([
      {
        name: "summary",
        label: "summary",
        state: "mayBeOutOfDate",
        origin: "unknown",
        sourceLocale: "en",
      },
    ]);
  });

  it("leaves a drafted field out of missing, and judges it by its draft", () => {
    const perLanguage = { title: { en: "Hello", de: "" } };
    expect(
      classify({
        ...base,
        work: "missing",
        perLanguage,
        drafted: { title: { origin: "person", sourceLocale: "en" } },
      })
    ).toEqual([]);
    expect(
      classify({
        ...base,
        work: "outOfDate",
        documentOutOfDate: true,
        perLanguage,
        drafted: {
          title: { origin: "person", sourceLocale: "en", outOfDate: true },
        },
      }).map(f => f.state)
    ).toEqual(["outOfDate"]);
  });

  it("answers each work with its own fields, and all with their union", () => {
    const args = {
      ...base,
      documentOutOfDate: true,
      perLanguage: {
        missing: { en: "A", de: "" },
        told: { en: "B", de: "B (de)" },
      },
      provenance: {
        told: { origin: "person", sourceLocale: "en", outOfDate: true },
      } as never,
    };
    expect(classify({ ...args, work: "missing" }).map(f => f.name)).toEqual([
      "missing",
    ]);
    expect(classify({ ...args, work: "outOfDate" }).map(f => f.name)).toEqual([
      "told",
    ]);
    expect(classify({ ...args, work: "all" }).map(f => f.name)).toEqual([
      "missing",
      "told",
    ]);
  });

  it("lists no out-of-date field whose source a rule withholds", () => {
    // The read withheld English from `title` and `legacy`. A record does
    // not make a field the caller's to see.
    const withheld = {
      ...base,
      documentOutOfDate: true,
      perLanguage: {
        title: { de: "Alt" },
        legacy: { de: "Alt" },
        summary: { en: "A summary", de: "Zusammenfassung" },
      },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: true },
        summary: { origin: "person", sourceLocale: "en", outOfDate: false },
      },
    };
    for (const work of ["outOfDate", "all"] as const) {
      expect(classify({ ...withheld, work })).toEqual([]);
    }

    // The same fields with their source readable are listed.
    const readable = {
      ...withheld,
      perLanguage: {
        ...withheld.perLanguage,
        title: { en: "New", de: "Alt" },
        legacy: { en: "New", de: "Alt" },
      },
    };
    for (const work of ["outOfDate", "all"] as const) {
      expect(
        classify({ ...readable, work }).map(f => [f.name, f.state])
      ).toEqual([
        ["title", "outOfDate"],
        ["legacy", "mayBeOutOfDate"],
      ]);
    }
  });

  it("lists no out-of-date field a rule withholds in the language worked on", () => {
    const fields = classify({
      ...base,
      work: "all",
      perLanguage: {
        title: { en: "New" },
        summary: { en: "A summary", de: "Zusammenfassung" },
      },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: true },
      },
    });
    expect(fields).toEqual([]);
  });

  it("holds a value made from another language to that language's reading", () => {
    const madeFromFrench = {
      ...base,
      work: "outOfDate" as const,
      provenance: {
        title: { origin: "person", sourceLocale: "fr", outOfDate: true },
      },
    };
    // The read withheld French from `title`.
    expect(
      classify({
        ...madeFromFrench,
        perLanguage: {
          title: { en: "New", de: "Alt" },
          summary: { en: "A summary", de: "Zusammenfassung", fr: "Un résumé" },
        },
      })
    ).toEqual([]);
    expect(
      classify({
        ...madeFromFrench,
        perLanguage: {
          title: { en: "New", de: "Alt", fr: "Nouveau" },
          summary: { en: "A summary", de: "Zusammenfassung", fr: "Un résumé" },
        },
      }).map(f => f.name)
    ).toEqual(["title"]);
  });

  it("still lists a field whose default language nobody wrote", () => {
    // Nobody wrote English: the read keeps it as null, which withholds
    // nothing.
    const fields = classify({
      ...base,
      work: "outOfDate",
      perLanguage: { title: { en: null, de: "Alt" } },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: true },
      },
    });
    expect(fields.map(f => f.state)).toEqual(["outOfDate"]);
  });

  it("labels a field as its schema does", () => {
    const fields = classify({
      ...base,
      work: "missing",
      perLanguage: { metaTitle: { en: "A", de: "" } },
      labelOf: name => (name === "metaTitle" ? "Meta title" : name),
    });
    expect(fields[0].label).toBe("Meta title");
  });
});

describe("a translation unit's state in the queue", () => {
  it("is missing where it holds nothing and the default language holds text", () => {
    expect(queueUnitState({ value: "" }, "Hello", "missing")).toBe("missing");
    expect(queueUnitState({ value: null }, "Hello", "all")).toBe("missing");
  });

  it("is no work where the default language holds nothing either", () => {
    expect(queueUnitState({ value: "" }, "", "all")).toBeNull();
    expect(queueUnitState({ value: undefined }, undefined, "all")).toBeNull();
  });

  it("is out of date where its record says so, whatever it holds", () => {
    expect(
      queueUnitState({ value: "Hallo", outOfDate: true }, "Hello", "outOfDate")
    ).toBe("outOfDate");
  });

  it("is kept only under the work asked for", () => {
    expect(queueUnitState({ value: "" }, "Hello", "outOfDate")).toBeNull();
    expect(
      queueUnitState({ value: "x", outOfDate: true }, "Hello", "missing")
    ).toBeNull();
  });

  it("is not missing where a draft stands in for its field", () => {
    expect(queueUnitState({ value: "" }, "Hello", "all", true)).toBeNull();
  });
});

describe("a unit's default-language text", () => {
  const address: UnitAddress = [{ field: "seo" }, { field: "description" }];

  it("is read at the unit's place in the default language's value", () => {
    expect(
      defaultTextOf(
        { seo: { en: { description: "How", headline: "H" }, de: {} } },
        "en",
        address
      )
    ).toBe("How");
  });

  it("is nothing where the read left the default language out", () => {
    expect(defaultTextOf({ seo: { de: {} } }, "en", address)).toBeUndefined();
  });

  it("is nothing where the read withheld the text inside the value", () => {
    // The group is there and the text is not: the read left it out.
    expect(
      defaultTextOf({ seo: { en: { headline: "H" } } }, "en", address)
    ).toBeUndefined();
  });
});

describe("a unit's label", () => {
  const fields = [
    {
      name: "seo",
      label: "SEO",
      type: "group",
      fields: [{ name: "description", label: "Description" }],
    },
    { name: "steps", type: "repeater", fields: [{ name: "label" }] },
  ];

  it("joins the labels on the way down", () => {
    expect(
      unitLabel(fields, [{ field: "seo" }, { field: "description" }])
    ).toBe("SEO › Description");
  });

  it("passes over a row and shows a field with no label by its name", () => {
    expect(
      unitLabel(fields, [{ field: "steps" }, { row: "r1" }, { field: "label" }])
    ).toBe("steps › label");
  });
});

describe("whether a kind's texts nest", () => {
  it("is so for a group, a repeater, a component or a blocks field", () => {
    for (const type of ["group", "repeater", "component", "json"]) {
      expect(hasNestedTexts([{ name: "x", type }])).toBe(true);
    }
  });

  it("is not so for top-level texts alone", () => {
    expect(
      hasNestedTexts([
        { name: "title", type: "text" },
        { name: "body", type: "richText" },
      ])
    ).toBe(false);
    expect(hasNestedTexts(undefined)).toBe(false);
  });
});

describe("the queue's fields held to their units", () => {
  const schema = [
    { name: "title", type: "text" },
    { name: "steps", type: "repeater", fields: [{ name: "label" }] },
  ];

  it("keeps a top-level text's field as the per-field classification answered it", () => {
    const title = {
      name: "title",
      label: "Title",
      state: "mayBeOutOfDate" as const,
    };
    expect(fieldsHeldToUnits([title], schema, new Map(), new Set())).toEqual([
      title,
    ]);
  });

  it("keeps a nested field only maybe out of date, which no record names a text for", () => {
    const steps = {
      name: "steps",
      label: "Steps",
      state: "mayBeOutOfDate" as const,
    };
    expect(
      fieldsHeldToUnits([steps], schema, new Map(), new Set(["steps"]))
    ).toEqual([steps]);
  });

  it("drops such a field where it holds no text the caller may read", () => {
    const steps = {
      name: "steps",
      label: "Steps",
      state: "mayBeOutOfDate" as const,
    };
    expect(fieldsHeldToUnits([steps], schema, new Map(), new Set())).toEqual(
      []
    );
  });

  it("drops a nested field whose readable texts hold no work", () => {
    expect(
      fieldsHeldToUnits(
        [
          {
            name: "steps",
            label: "Steps",
            state: "outOfDate",
            origin: "person",
            sourceLocale: "en",
          },
        ],
        schema,
        new Map(),
        new Set()
      )
    ).toEqual([]);
  });

  it("gives a nested field its texts' state, and no record of its own", () => {
    expect(
      fieldsHeldToUnits(
        [
          {
            name: "steps",
            label: "Steps",
            state: "outOfDate",
            origin: "person",
          },
        ],
        schema,
        new Map([["steps", ["outOfDate", "missing"] as const]]),
        new Set(["steps"])
      )
    ).toEqual([{ name: "steps", label: "Steps", state: "missing" }]);
  });
});

describe("a text a held draft stands in for", () => {
  const address: UnitAddress = [{ field: "seo" }, { field: "description" }];
  const schema = [
    {
      name: "seo",
      type: "group",
      fields: [{ name: "description", label: "Description" }],
    },
  ];
  // The live German text, written and current by its own record.
  const unit = (outOfDate: boolean): TranslationUnit => ({
    address,
    key: "seo.description",
    path: "seo.description",
    value: "Wie",
    canEdit: true,
    origin: "person",
    outOfDate,
    suggestion: null,
  });
  const unitsWith = (
    live: TranslationUnit,
    drafted: Parameters<typeof queueUnitsOf>[0]["drafted"]
  ) =>
    queueUnitsOf({
      units: [live],
      work: "all",
      defaultLocale: "en",
      perLanguage: {
        seo: { en: { description: "How" }, de: { description: live.value } },
      },
      fields: schema,
      drafted,
    });
  const textPath = unitProvenancePath(address);

  // A held draft is read for a caller who may update the German, who need not
  // be one who may read the languages it is judged against.
  const unitsReading = (
    perLanguage: Parameters<typeof queueUnitsOf>[0]["perLanguage"],
    drafted: Parameters<typeof queueUnitsOf>[0]["drafted"]
  ) =>
    queueUnitsOf({
      units: [unit(false)],
      work: "outOfDate",
      defaultLocale: "en",
      perLanguage,
      fields: schema,
      drafted,
    }).units;
  const draftFromFrench = {
    seo: {
      texts: {
        [textPath]: { origin: "machine", sourceLocale: "fr", outOfDate: true },
      },
    },
  };

  it("is no work where the caller may not read it in the language the draft was made from", () => {
    expect(
      unitsReading(
        { seo: { en: { description: "How" }, de: { description: "Wie" } } },
        draftFromFrench
      )
    ).toEqual([]);
    // Nor where that language's read keeps the group but withholds the text.
    expect(
      unitsReading(
        {
          seo: {
            en: { description: "How" },
            de: { description: "Wie" },
            fr: {},
          },
        },
        draftFromFrench
      )
    ).toEqual([]);
  });

  it("is out of date where the caller may read it in the default language and the one the draft was made from", () => {
    expect(
      unitsReading(
        {
          seo: {
            en: { description: "How" },
            de: { description: "Wie" },
            fr: { description: "Comment" },
          },
        },
        draftFromFrench
      )
    ).toEqual([
      {
        path: "seo.description",
        label: "seo › Description",
        state: "outOfDate",
        origin: "machine",
      },
    ]);
  });

  it("is no work where the caller may not read it in the default language", () => {
    expect(
      unitsReading(
        { seo: { de: { description: "Wie" } } },
        {
          seo: { texts: { [textPath]: { origin: "person", outOfDate: true } } },
        }
      )
    ).toEqual([]);
  });

  it("holds a text to its field's source language where its own record names none", () => {
    expect(
      unitsReading(
        { seo: { en: { description: "How" }, de: { description: "Wie" } } },
        {
          seo: {
            sourceLocale: "fr",
            texts: { [textPath]: { origin: "person", outOfDate: true } },
          },
        }
      )
    ).toEqual([]);
  });

  it("is out of date where the draft's record of it says so, though the live text is current", () => {
    const { units, byField } = unitsWith(unit(false), {
      seo: { texts: { [textPath]: { origin: "machine", outOfDate: true } } },
    });
    expect(units).toEqual([
      {
        path: "seo.description",
        label: "seo › Description",
        state: "outOfDate",
        origin: "machine",
      },
    ]);
    // So the field the same draft marks out of date keeps its place.
    expect(
      fieldsHeldToUnits(
        [{ name: "seo", label: "seo", state: "outOfDate" }],
        schema,
        byField,
        new Set(["seo"])
      )
    ).toEqual([{ name: "seo", label: "seo", state: "outOfDate" }]);
  });

  it("is no work where the draft's record says it is current, though the live text is not", () => {
    expect(
      unitsWith(unit(true), {
        seo: { texts: { [textPath]: { origin: "person", outOfDate: false } } },
      }).units
    ).toEqual([]);
  });

  it("takes the field's own record where the draft records the field whole", () => {
    expect(
      draftedUnitRecord({ origin: "person", outOfDate: true }, address)
    ).toEqual({ origin: "person", outOfDate: true });
  });

  it("has no answer where the draft records its texts and not this one", () => {
    expect(draftedUnitRecord({ texts: {} }, address)).toEqual({});
    // A draft whose record the caller may not see stands in, and tells nothing.
    expect(unitsWith(unit(true), { seo: {} }).units).toEqual([]);
  });
});
