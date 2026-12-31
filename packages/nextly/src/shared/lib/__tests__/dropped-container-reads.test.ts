/**
 * How many stored reads a write's drops are judged by: exactly one for a
 * write whose containers hold no judging field kept per language, and one
 * per site language where a container shared by every language holds one,
 * since dropping its row takes that field's value in each. Bounded by the
 * site's languages, never by the rows a write sends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearFieldTypes,
  registerFieldType,
} from "../../../domains/schema/field-types/field-type-registry";
import type { PluginStoredValue } from "../../../plugins/contributions";
import type { StoredContainers } from "../dropped-container-fields";
import {
  validateDroppedFields,
  validateEntryData,
  type JudgedEntryWrite,
} from "../entry-validation";

const languages = vi.hoisted(() => ({
  order: ["en", "de", "fr"],
  // Removed in Settings and kept, inactive, with their content.
  retained: [] as string[],
}));
vi.mock("../../../domains/i18n/configured-locales", async importOriginal => ({
  ...(await importOriginal<object>()),
  appLanguageOrder: () => languages.order,
  appStoredLanguageOrder: () => [...languages.order, ...languages.retained],
}));

const held = (value: unknown): PluginStoredValue => ({ kind: "value", value });

/** A write whose stored containers read as `answer` gives for each language. */
function writeReading(
  answer: (locale: string | undefined) => StoredContainers
) {
  const reads: (string | undefined)[] = [];
  const write: JudgedEntryWrite = {
    kind: "collection",
    slug: "stories",
    id: "s1",
    defaultLocale: "en",
    inTransaction: true,
    caller: { kind: "user", can: () => Promise.resolve(false) },
    readStored: async () => ({ kind: "absent" }),
    readStoredOf: async () => new Map(),
    readStoredContainers: (_fields, locale) => {
      reads.push(locale);
      return Promise.resolve(answer(locale));
    },
  };
  return { write, reads };
}

const sections = (body: Record<string, unknown>, localized = false) => [
  {
    name: "sections",
    type: "repeater",
    ...(localized ? { localized: true } : {}),
    fields: [{ name: "body", type: "page", ...body }],
  },
];

beforeEach(() => {
  languages.order = ["en", "de", "fr"];
  languages.retained = [];
  registerFieldType({
    type: "page",
    storage: "json",
    component: "@acme/page/admin#Page",
    validateEmpty: true,
    validate: (_value, args) =>
      args.dropped === undefined
        ? true
        : args.dropped.readable
          ? `dropped ${JSON.stringify(args.dropped.stored)}`
          : "unreadable",
  });
});

afterEach(() => {
  clearFieldTypes();
});

describe("the stored reads a write's drops are judged by", () => {
  it("is exactly one for a container holding no field kept per language", async () => {
    const { write, reads } = writeReading(
      () => new Map([["sections", held([{ id: "r1", body: "en" }])]])
    );
    const issues = await validateEntryData({ sections: [] }, sections({}), {
      mode: "update",
      write,
    });
    expect(reads).toEqual([undefined]);
    expect(issues.map(issue => issue.message)).toEqual(['dropped "en".']);
  });

  it("is one per site language where a shared container holds a field kept per language", async () => {
    const { write, reads } = writeReading(
      locale =>
        new Map([
          // The field is filled in German alone.
          [
            "sections",
            held([{ id: "r1", body: locale === "de" ? "de" : null }]),
          ],
        ])
    );
    const issues = await validateEntryData(
      { sections: [] },
      sections({ localized: true }),
      { mode: "update", write }
    );
    expect(reads).toEqual([undefined, "de", "fr"]);
    expect(issues.map(issue => issue.message)).toEqual(['dropped "de".']);
  });

  it("is one where the container itself is kept per language, dropped in the write's language alone", async () => {
    const { write, reads } = writeReading(
      () => new Map([["sections", held([{ id: "r1", body: "en" }])]])
    );
    const issues = await validateEntryData(
      { sections: [] },
      sections({ localized: true }, true),
      { mode: "update", write }
    );
    expect(reads).toEqual([undefined]);
    expect(issues.map(issue => issue.message)).toEqual(['dropped "en".']);
  });

  it("is one per site language for a shared repeater inside an unnamed group", async () => {
    // An unnamed group stores what it holds at the level it sits in, so the
    // repeater is one the write sends, decided as the drop walk reads it.
    const { write, reads } = writeReading(
      locale =>
        new Map([
          [
            "sections",
            held([{ id: "r1", body: locale === "de" ? "de" : null }]),
          ],
        ])
    );
    const issues = await validateEntryData(
      { sections: [] },
      [{ type: "group", fields: sections({ localized: true }) }] as never,
      { mode: "update", write }
    );
    expect(reads).toEqual([undefined, "de", "fr"]);
    expect(issues.map(issue => issue.message)).toEqual(['dropped "de".']);
  });

  it("is one per stored language, one removed in Settings and kept inactive included", async () => {
    // Removing a shared row prunes every stored translation of it, an
    // inactive language's too: its locked value is judged with the others.
    languages.order = ["en", "de"];
    languages.retained = ["fr"];
    const { write, reads } = writeReading(
      locale =>
        new Map([
          [
            "sections",
            held([{ id: "r1", body: locale === "fr" ? "locked" : null }]),
          ],
        ])
    );
    const issues = await validateEntryData(
      { sections: [] },
      sections({ localized: true }),
      { mode: "update", write }
    );
    expect(reads).toEqual([undefined, "de", "fr"]);
    expect(issues.map(issue => issue.message)).toEqual(['dropped "locked".']);
  });

  it("refuses a language whose stored containers can't be read", async () => {
    const { write, reads } = writeReading(locale =>
      locale === "fr"
        ? "unreadable"
        : new Map([["sections", held([{ id: "r1", body: null }])]])
    );
    const issues = await validateEntryData(
      { sections: [] },
      sections({ localized: true }),
      { mode: "update", write }
    );
    expect(reads).toHaveLength(3);
    expect(issues.map(issue => issue.message)).toEqual(["unreadable."]);
  });
});

describe("the data a dropped field's validator is handed", () => {
  const seen: unknown[] = [];
  beforeEach(() => {
    seen.length = 0;
    registerFieldType({
      type: "watcher",
      storage: "json",
      component: "@acme/watcher/admin#Watcher",
      validateEmpty: true,
      validate: (_value, args) => {
        seen.push(args.data);
        return true;
      },
    });
  });

  const body = {
    field: { name: "body", type: "watcher" },
    path: "slides[0].body",
    origin: "slides[0].body",
    structural: true,
    dropped: { readable: true as const, stored: "held" },
  };

  it("is the write's own payload, as every other validator's is, the host's status included", async () => {
    const { write } = writeReading(() => new Map());
    await validateDroppedFields(
      [body],
      {
        mode: "update",
        write: { ...write, inFieldGroup: true, payload: { status: "draft" } },
      },
      { title: "the instance's own" }
    );
    expect(seen).toEqual([{ status: "draft" }]);
  });

  it("is the data judged where the write has no payload of its own", async () => {
    const { write } = writeReading(() => new Map());
    await validateDroppedFields(
      [body],
      { mode: "update", write },
      {
        title: "the entry's",
      }
    );
    expect(seen).toEqual([{ title: "the entry's" }]);
  });
});
