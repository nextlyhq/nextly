import { describe, expect, it } from "vitest";

import {
  byQueueOrder,
  classifyQueueFields,
  decodeQueueCursor,
  encodeQueueCursor,
  standsAfter,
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

  it("reads a missing field off the two languages' values", () => {
    const fields = classifyQueueFields({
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
    const fields = classifyQueueFields({
      ...base,
      work: "missing",
      // German holds no value anywhere -- no key of it on any field -- so
      // the title is missing work. `secret` has no German key EITHER, but
      // German stands beside it on the title: secret's read refused it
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
    const recorded = classifyQueueFields({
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

  it("leaves a drafted field out of missing, and judges it by its draft", () => {
    const perLanguage = { title: { en: "Hello", de: "" } };
    expect(
      classifyQueueFields({
        ...base,
        work: "missing",
        perLanguage,
        drafted: { title: { origin: "person", sourceLocale: "en" } },
      })
    ).toEqual([]);
    expect(
      classifyQueueFields({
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
    expect(
      classifyQueueFields({ ...args, work: "missing" }).map(f => f.name)
    ).toEqual(["missing"]);
    expect(
      classifyQueueFields({ ...args, work: "outOfDate" }).map(f => f.name)
    ).toEqual(["told"]);
    expect(
      classifyQueueFields({ ...args, work: "all" }).map(f => f.name)
    ).toEqual(["missing", "told"]);
  });

  it("lists no out-of-date field whose source a rule withholds", () => {
    // English stands beside `summary`, so its absence from `title` and
    // `legacy` is a read rule refusing them there, not a language nobody
    // wrote. A record does not make a field the caller's to see.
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
      expect(classifyQueueFields({ ...withheld, work })).toEqual([]);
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
        classifyQueueFields({ ...readable, work }).map(f => [f.name, f.state])
      ).toEqual([
        ["title", "outOfDate"],
        ["legacy", "mayBeOutOfDate"],
      ]);
    }
  });

  it("lists no out-of-date field a rule withholds in the language worked on", () => {
    const fields = classifyQueueFields({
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
    // French stands beside `summary` but not `title`: withheld there.
    expect(
      classifyQueueFields({
        ...madeFromFrench,
        perLanguage: {
          title: { en: "New", de: "Alt" },
          summary: { en: "A summary", de: "Zusammenfassung", fr: "Un résumé" },
        },
      })
    ).toEqual([]);
    expect(
      classifyQueueFields({
        ...madeFromFrench,
        perLanguage: {
          title: { en: "New", de: "Alt", fr: "Nouveau" },
          summary: { en: "A summary", de: "Zusammenfassung", fr: "Un résumé" },
        },
      }).map(f => f.name)
    ).toEqual(["title"]);
  });

  it("still lists a field whose default language nobody wrote", () => {
    // No field carries English, so its absence withholds nothing.
    const fields = classifyQueueFields({
      ...base,
      work: "outOfDate",
      perLanguage: { title: { de: "Alt" } },
      provenance: {
        title: { origin: "person", sourceLocale: "en", outOfDate: true },
      },
    });
    expect(fields.map(f => f.state)).toEqual(["outOfDate"]);
  });

  it("labels a field as its schema does", () => {
    const fields = classifyQueueFields({
      ...base,
      work: "missing",
      perLanguage: { metaTitle: { en: "A", de: "" } },
      labelOf: name => (name === "metaTitle" ? "Meta title" : name),
    });
    expect(fields[0].label).toBe("Meta title");
  });
});
