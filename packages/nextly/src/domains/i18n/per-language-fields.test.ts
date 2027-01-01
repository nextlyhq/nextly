/**
 * Whether content reaches a localized field group, at any depth, and how often
 * each group's definition is read to answer it; and whether a collection or
 * Single keeps any of its content per language, in both storage layouts.
 */
import { describe, expect, it } from "vitest";

import {
  hasOneLanguage,
  keepsContentPerLanguage,
  keepsContentPerLanguageIn,
  keepsStatusPerLanguageIn,
  reachesLocalizedFieldGroup,
  reachesLocalizedFieldGroupIn,
  type FieldGroupDefinition,
} from "./per-language-fields";
import {
  _resetPerLanguageStorage,
  publishesPerLanguage,
  setPerLanguageStorage,
} from "./per-language-storage";
import {
  localizedFieldRefs,
  type CompanionFieldLike,
} from "./runtime/companion-schema-build";

const group = (component: string) => ({
  type: "component",
  name: component,
  component,
});

/** Definitions by slug: `outer` holds `inner`, which is localized. */
const DEFINITIONS = new Map<string, FieldGroupDefinition>([
  ["outer", { fields: [group("inner")] }],
  ["inner", { localized: true, fields: [{ type: "text", name: "note" }] }],
  ["plain", { fields: [{ type: "text", name: "note" }] }],
  ["itself", { fields: [group("itself")] }],
  // A group with no name only lays fields out: `inner` is placed directly in `laidout`.
  ["laidout", { fields: [{ type: "group", fields: [group("inner")] }] }],
]);

const known = (slug: string) => DEFINITIONS.get(slug) ?? null;

describe("reachesLocalizedFieldGroupIn", () => {
  it("finds a localized group inside a group that is not", () => {
    expect(reachesLocalizedFieldGroupIn([group("outer")], known)).toBe(true);
  });

  it("finds a localized group placed inside a group with no name", () => {
    expect(reachesLocalizedFieldGroupIn([group("laidout")], known)).toBe(true);
    expect(
      reachesLocalizedFieldGroupIn(
        [{ type: "group", fields: [group("inner")] }],
        known
      )
    ).toBe(true);
  });

  it("answers no for groups that are not localized at any depth", () => {
    expect(reachesLocalizedFieldGroupIn([group("plain")], known)).toBe(false);
  });

  it("ends the walk at a group that holds itself", () => {
    expect(reachesLocalizedFieldGroupIn([group("itself")], known)).toBe(false);
  });

  it("passes over a group that is not defined", () => {
    expect(reachesLocalizedFieldGroupIn([group("missing")], known)).toBe(false);
  });

  it("names the first group it has not read yet", () => {
    expect(
      reachesLocalizedFieldGroupIn([group("outer")], () => undefined)
    ).toEqual({ unread: "outer" });
  });
});

describe("reachesLocalizedFieldGroup", () => {
  it("reads each group it reaches once", async () => {
    const reads: string[] = [];
    const reaches = await reachesLocalizedFieldGroup(
      [group("plain"), group("plain"), group("outer")],
      slug => {
        reads.push(slug);
        return Promise.resolve(known(slug));
      }
    );
    expect(reaches).toBe(true);
    expect(reads).toEqual(["plain", "outer", "inner"]);
  });
});

describe("hasOneLanguage", () => {
  const listOf = (...codes: string[]) => ({
    defaultLocale: codes[0] ?? "en",
    fallback: true,
    locales: codes.map(code => ({
      code,
      label: code,
      rtl: false,
      fallbackLocale: [],
    })),
  });

  it("answers yes for a list of one, and no for more or for a list that is not known", () => {
    expect(hasOneLanguage(listOf("en"))).toBe(true);
    expect(hasOneLanguage(listOf("en", "fr"))).toBe(false);
    expect(hasOneLanguage(listOf("en", "fr", "de"))).toBe(false);
    expect(hasOneLanguage(undefined)).toBe(false);
    expect(hasOneLanguage({ ...listOf("en"), locales: [] })).toBe(false);
  });
});

describe("keepsContentPerLanguageIn", () => {
  const price = { type: "number", name: "price" };
  /** A group with no name, which only lays out what it holds. */
  const laidOut = (...fields: { type: string; name?: string }[]) => ({
    type: "group",
    fields,
  });
  const layouts = [
    ["as declared", () => setPerLanguageStorage(false)],
    ["per-language storage", () => _resetPerLanguageStorage()],
  ] as const;

  it.each(layouts)(
    "keeps a translated document's content per language (%s)",
    (_, use) => {
      use();
      expect(
        keepsContentPerLanguageIn({ localized: true, fields: [price] }, known)
      ).toBe(true);
    }
  );

  it.each(layouts)(
    "keeps content per language where a localized field group is reached, at the top or in a group with no name (%s)",
    (_, use) => {
      use();
      for (const fields of [
        [price, group("inner")],
        [price, laidOut(group("inner"))],
        [price, group("outer")],
      ]) {
        expect(keepsContentPerLanguageIn({ fields }, known)).toBe(true);
      }
    }
  );

  it.each(layouts)(
    "keeps nothing per language where every value is shared (%s)",
    (_, use) => {
      use();
      expect(keepsContentPerLanguageIn({ fields: [price] }, known)).toBe(false);
    }
  );

  it("as declared, a field group that is not localized keeps nothing per language", () => {
    setPerLanguageStorage(false);
    expect(
      keepsContentPerLanguageIn({ fields: [price, group("plain")] }, known)
    ).toBe(false);
    expect(
      keepsContentPerLanguageIn(
        { fields: [price, laidOut({ type: "text", name: "note" })] },
        known
      )
    ).toBe(false);
  });

  it("under per-language storage, any field group or translatable value counts, in a group with no name too", () => {
    _resetPerLanguageStorage();
    for (const fields of [
      [price, group("plain")],
      [price, laidOut(group("plain"))],
      [price, laidOut({ type: "text", name: "note" })],
    ]) {
      expect(keepsContentPerLanguageIn({ fields }, known)).toBe(true);
    }
  });

  it("names a field group not read yet", () => {
    setPerLanguageStorage(false);
    expect(
      keepsContentPerLanguageIn(
        { fields: [price, group("outer")] },
        () => undefined
      )
    ).toEqual({ unread: "outer" });
  });

  it("reads each field group it reaches once", async () => {
    setPerLanguageStorage(false);
    const reads: string[] = [];
    const keeps = await keepsContentPerLanguage(
      { fields: [price, group("plain"), group("outer")] },
      slug => {
        reads.push(slug);
        return Promise.resolve(known(slug));
      }
    );
    expect(keeps).toBe(true);
    expect(reads).toEqual(["plain", "outer", "inner"]);
  });
});

describe("keepsStatusPerLanguageIn", () => {
  const headline = { type: "text", name: "headline", localized: true };
  const price = { type: "number", name: "price" };
  /** A group with no name, which only lays out what it holds, as the Schema Builder saves it. */
  const laidOut = (...fields: { type: string; name?: string }[]) => ({
    type: "group",
    fields,
  });
  const shapes: { name: string; fields: { type: string; name?: string }[] }[] =
    [
      { name: "a translatable field at the top", fields: [price, headline] },
      {
        name: "every translatable field in a group with no name",
        fields: [price, laidOut(headline)],
      },
      {
        name: "a localized field group in a group with no name",
        fields: [price, laidOut(group("inner"))],
      },
      {
        name: "a localized field group at the top",
        fields: [price, group("inner")],
      },
    ];
  const layouts = [
    ["kept-whole only", () => setPerLanguageStorage(false)],
    ["production-reachable", () => _resetPerLanguageStorage()],
  ] as const;

  // The status of each language lives in the translations table the runtime builds: from the
  // fields a row holds, a group with no name's among them (`localizedFieldRefs`). The decision about who may move a
  // language's own status reads the same.
  it.each(
    layouts.flatMap(([reach, use]) =>
      shapes.map(shape => ({ reach, use, shape }))
    )
  )(
    "[$reach] agrees with the translations table the runtime builds: $shape.name",
    ({ use, shape }) => {
      use();
      const entity = { localized: true, status: true, fields: shape.fields };
      const runtimeBuildsOne =
        publishesPerLanguage(entity) &&
        localizedFieldRefs(shape.fields as CompanionFieldLike[]).length > 0;
      expect(keepsStatusPerLanguageIn(entity)).toBe(runtimeBuildsOne);
    }
  );

  it.each(layouts)(
    "[%s] a translatable field laid out in a group with no name keeps a status of its own in a language, as one beside it does",
    (_, use) => {
      use();
      expect(
        keepsStatusPerLanguageIn({
          localized: true,
          status: true,
          fields: [price, laidOut(headline)],
        })
      ).toBe(true);
      expect(
        keepsStatusPerLanguageIn({
          localized: true,
          status: true,
          fields: [price, headline],
        })
      ).toBe(true);
    }
  );

  it.each(layouts)(
    "[%s] a localized field group in a group with no name still keeps content per language",
    (_, use) => {
      use();
      expect(
        keepsContentPerLanguageIn(
          { fields: [price, laidOut(group("inner"))] },
          known
        )
      ).toBe(true);
    }
  );
});
