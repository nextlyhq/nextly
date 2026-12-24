/**
 * Which of a localized document's fields every language shares, and how each
 * is compared: a junction as a set of ids, and a translated component through
 * its instances and the sub-fields it marks shared.
 */
import { describe, expect, it, vi } from "vitest";

import type { FieldConfig } from "../../../collections/fields/types";
import { differingFields } from "../../versions/shared-publish-base";

import { sharedComparison } from "./live-shared-single";

function fields(...defs: Record<string, unknown>[]): FieldConfig[] {
  return defs as unknown as FieldConfig[];
}

const componentFields = new Map<string, FieldConfig[]>([
  // Translated: its words are per language, its code shared.
  [
    "banner",
    fields(
      { name: "words", type: "text" },
      { name: "code", type: "text", localized: false }
    ),
  ],
  // Translated, with nothing shared.
  ["note", fields({ name: "body", type: "text" })],
  // Not translated: every sub-field is shared.
  ["hero", fields({ name: "heading", type: "text" })],
]);
const translatedComponents = new Set(["banner", "note"]);

function compare(
  document: Record<string, unknown>,
  isComponentLocalized = (slug: string) =>
    Promise.resolve(translatedComponents.has(slug))
) {
  return sharedComparison({
    fields: fields(
      { name: "title", type: "text" },
      { name: "banner", type: "component", component: "banner" },
      { name: "footer", type: "component", component: "banner" },
      { name: "note", type: "component", component: "note" },
      { name: "hero", type: "component", component: "hero" },
      { name: "blocks", type: "component", components: ["hero", "banner"] },
      { name: "tags", type: "relationship" }
    ),
    translated: new Set(["title"]),
    document,
    componentFields,
    isComponentLocalized,
    unordered: ["tags"],
  });
}

const document = {
  title: "x",
  banner: { words: "w", code: "c", _componentType: "banner" },
  footer: { words: "w", code: "c", _componentType: "banner" },
  note: { body: "b", _componentType: "note" },
  hero: { heading: "h", _componentType: "hero" },
  // A dynamic zone; its second row's type is stored under the migrated
  // spelling.
  blocks: [
    { heading: "h", _componentType: "hero" },
    { words: "w", code: "c", _fieldGroupType: "banner" },
  ],
  tags: ["a", "b"],
};

describe("sharedComparison", () => {
  it("shares the components and relations every language holds, translated components included", async () => {
    const { shared, byHand } = await compare(document);
    expect(shared.sort()).toEqual([
      "banner",
      "blocks",
      "footer",
      "hero",
      "note",
      "tags",
    ]);
    // The translated components' shared parts are left to the editor.
    expect([...byHand].sort()).toEqual(["banner", "blocks", "footer", "note"]);
  });

  it("compares a translated component with nothing shared by its instances", async () => {
    const { shared, views } = await compare(document);
    const otherWords = { ...document, note: { body: "otro" } };
    const anotherInstance = {
      ...document,
      note: [
        { body: "b", _componentType: "note" },
        { body: "b2", _componentType: "note" },
      ],
    };
    expect(differingFields(shared, document, otherWords, views)).toEqual([]);
    expect(differingFields(shared, document, anotherInstance, views)).toEqual([
      "note",
    ]);
  });

  it("reads a dynamic-zone row's type under either spelling", async () => {
    const { shared, views } = await compare(document);
    const newerCode = {
      ...document,
      blocks: [
        { heading: "h", _componentType: "hero" },
        { words: "w", code: "c2", _fieldGroupType: "banner" },
      ],
    };
    const otherWords = {
      ...document,
      blocks: [
        { heading: "h", _componentType: "hero" },
        { words: "otra", code: "c", _componentType: "banner" },
      ],
    };
    expect(differingFields(shared, document, newerCode, views)).toEqual([
      "blocks",
    ]);
    expect(differingFields(shared, document, otherWords, views)).toEqual([]);
  });

  it("compares a translated component by its shared sub-fields alone", async () => {
    const { shared, views } = await compare(document);
    const otherLanguage = {
      ...document,
      banner: { words: "otra", code: "c", _componentType: "banner" },
    };
    const newerCode = {
      ...document,
      banner: { words: "w", code: "c2", _componentType: "banner" },
    };
    expect(differingFields(shared, document, otherLanguage, views)).toEqual([]);
    expect(differingFields(shared, document, newerCode, views)).toEqual([
      "banner",
    ]);
  });

  it("compares a junction's ids as a set", async () => {
    const { shared, views } = await compare(document);
    const reordered = { ...document, tags: ["b", "a"] };
    const changed = { ...document, tags: ["a", "c"] };
    expect(differingFields(shared, document, reordered, views)).toEqual([]);
    expect(differingFields(shared, document, changed, views)).toEqual(["tags"]);
  });

  it("asks once per distinct component whether it is translated", async () => {
    const asked = vi.fn((slug: string) =>
      Promise.resolve(translatedComponents.has(slug))
    );
    await compare(document, asked);
    // banner is referenced by two fields and asked once.
    expect(asked.mock.calls.map(([slug]) => slug).sort()).toEqual([
      "banner",
      "hero",
      "note",
    ]);
  });

  // An untranslated component holding a translated one directly is kept per language for that one's
  // sake: what it holds in one language is not another's to compare, its shared parts are.
  it("compares a translated component placed in an untranslated one by its shared parts", async () => {
    const withCard = new Map(componentFields);
    withCard.set(
      "card",
      fields(
        { name: "tone", type: "text" },
        { name: "badge", type: "component", component: "banner" }
      )
    );
    const panel = (words: string, code: string, tone: string) => ({
      tone,
      badge: { words, code, _componentType: "banner" },
      _componentType: "card",
    });
    const base = { panel: panel("w", "c", "warm") };
    const { shared, views } = await sharedComparison({
      fields: fields({ name: "panel", type: "component", component: "card" }),
      translated: new Set(),
      document: base,
      componentFields: withCard,
      isComponentLocalized: slug =>
        Promise.resolve(translatedComponents.has(slug)),
    });

    expect(
      differingFields(
        shared,
        base,
        { panel: panel("otra", "c", "warm") },
        views
      )
    ).toEqual([]);
    expect(
      differingFields(shared, base, { panel: panel("w", "c2", "warm") }, views)
    ).toEqual(["panel"]);
    expect(
      differingFields(shared, base, { panel: panel("w", "c", "cool") }, views)
    ).toEqual(["panel"]);
  });

  // A sub-field laid out in a group with no name is stored on the instance's shared row, as the
  // component's translations table holds none of its fields, whatever it declares.
  it("compares a translated component's text laid out in a group with no name as shared", async () => {
    const withLaid = new Map(componentFields);
    withLaid.set(
      "laidnote",
      fields(
        { name: "body", type: "text" },
        { type: "group", fields: [{ name: "caption", type: "text" }] }
      )
    );
    const note = (body: string, caption: string) => ({
      body,
      caption,
      _componentType: "laidnote",
    });
    const base = { note: note("b", "c") };
    const { shared, views } = await sharedComparison({
      fields: fields({
        name: "note",
        type: "component",
        component: "laidnote",
      }),
      translated: new Set(),
      document: base,
      componentFields: withLaid,
      isComponentLocalized: () => Promise.resolve(true),
    });

    expect(
      differingFields(shared, base, { note: note("otra", "c") }, views)
    ).toEqual([]);
    expect(
      differingFields(shared, base, { note: note("b", "c2") }, views)
    ).toEqual(["note"]);
  });

  // A group with no name only lays fields out: the translated component in it is placed directly.
  it("compares a translated component inside a group with no name by its shared parts", async () => {
    const withCard = new Map(componentFields);
    withCard.set(
      "laidcard",
      fields(
        { name: "tone", type: "text" },
        {
          type: "group",
          fields: [{ name: "badge", type: "component", component: "banner" }],
        }
      )
    );
    const panel = (words: string, code: string) => ({
      tone: "warm",
      badge: { words, code, _componentType: "banner" },
      _componentType: "laidcard",
    });
    const base = { panel: panel("w", "c") };
    const { shared, views } = await sharedComparison({
      fields: fields({
        name: "panel",
        type: "component",
        component: "laidcard",
      }),
      translated: new Set(),
      document: base,
      componentFields: withCard,
      isComponentLocalized: slug =>
        Promise.resolve(translatedComponents.has(slug)),
    });

    expect(
      differingFields(shared, base, { panel: panel("otra", "c") }, views)
    ).toEqual([]);
    expect(
      differingFields(shared, base, { panel: panel("w", "c2") }, views)
    ).toEqual(["panel"]);
  });
});
