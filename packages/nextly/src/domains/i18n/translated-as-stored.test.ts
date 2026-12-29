/**
 * Which of a localized document's fields its storage keeps per language (`translatedAsStored`):
 * the fields its translations table holds, less a relation kept in a junction, which every
 * language shares whatever it declares. Read off the declaration (`translationColumnsOf`), it
 * lists what the translations table is built from (`localizedFieldRefs`), so the two never drift.
 */
import { describe, expect, it } from "vitest";

import {
  type CompanionFieldLike,
  localizedFieldRefs,
} from "./runtime/companion-schema-build";
import {
  translatedAsStored,
  translationColumnsOf,
} from "./translated-as-stored";

// As a stored definition holds them, a group with no name among them, which the type leaves out.
const FIELDS = [
  { name: "title", type: "text" },
  { name: "code", type: "text", localized: false },
  { name: "rank", type: "number" },
  // Layout only: its fields are the row's own, and the translations table holds its text's.
  {
    type: "group",
    label: "Display",
    fields: [
      { name: "subtitle", type: "text" },
      { name: "flag", type: "checkbox" },
    ],
  },
  // One structure in every language, with text inside.
  {
    name: "banner",
    type: "group",
    fields: [
      { name: "caption", type: "text" },
      { name: "tone", type: "text", localized: false },
    ],
  },
  // Links in one junction every language shares, even marked translated.
  {
    name: "topics",
    type: "relationship",
    localized: true,
    options: { relationType: "manyToMany", target: "topics" },
  },
  { name: "secret", type: "password" },
] as unknown as CompanionFieldLike[];

describe("translatedAsStored", () => {
  it("names the fields the translations table holds, less a relation kept in a junction", () => {
    const stored = translatedAsStored(translationColumnsOf(FIELDS), FIELDS);

    expect([...stored.names].sort()).toEqual(["banner", "subtitle", "title"]);
    // A container keeping translations inside holds shared structure too: never translated whole.
    expect([...stored.whole].sort()).toEqual(["subtitle", "title"]);
  });

  it("reads a companion's own list the same way, its junction relation left out", () => {
    const stored = translatedAsStored(localizedFieldRefs(FIELDS), FIELDS);

    expect([...stored.names].sort()).toEqual(["banner", "subtitle", "title"]);
    expect([...stored.whole].sort()).toEqual(["subtitle", "title"]);
  });

  it("names none where the document keeps no translations table", () => {
    const stored = translatedAsStored(null, FIELDS);

    expect(stored.names.size).toBe(0);
    expect(stored.whole.size).toBe(0);
  });
});

describe("translationColumnsOf", () => {
  it("lists what the translations table is built from, each container keeping text inside marked", () => {
    expect(translationColumnsOf(FIELDS)).toEqual(
      localizedFieldRefs(FIELDS).map(ref =>
        ref.sharedStructure === undefined
          ? { name: ref.name }
          : { name: ref.name, sharedStructure: true }
      )
    );
  });
});
