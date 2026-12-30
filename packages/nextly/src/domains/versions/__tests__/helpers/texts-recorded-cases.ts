/**
 * Values a version that records no language can hold for a group or a repeater, and whether the
 * version holds that field's texts. One table for the restore on the server
 * (`restore-snapshot.test.ts`) and for the admin's "Restore…" list
 * (`restore-plan.without-texts.test.ts`), so both answer each value alike.
 *
 * A text's key is what counts, whatever its value and whatever the id of its row: a text set empty
 * is held. A group or a repeater inside that is missing or null names none of its texts. Where a
 * value has no place for a text, a repeater without rows among them, nothing is missing.
 */
const words = { name: "words", type: "text" };
const size = { name: "size", type: "number" };

/** The fields the values are for, as a schema declares them. */
export const TEXTS_RECORDED_FIELDS = [
  {
    name: "box",
    type: "group",
    fields: [words, size, { name: "deep", type: "group", fields: [words] }],
  },
  { name: "lines", type: "repeater", fields: [words, size] },
  // A group and a repeater with no text of their own.
  {
    name: "section",
    type: "group",
    fields: [size, { name: "cards", type: "repeater", fields: [words, size] }],
  },
  {
    name: "blocks",
    type: "repeater",
    fields: [size, { name: "cards", type: "repeater", fields: [words, size] }],
  },
  // Three containers inside: one group and one repeater with texts, one group of numbers alone.
  {
    name: "frame",
    type: "group",
    fields: [
      size,
      { name: "deep", type: "group", fields: [words] },
      { name: "cards", type: "repeater", fields: [words, size] },
      { name: "sums", type: "group", fields: [size] },
    ],
  },
  // The one group inside with texts keeps them the same in every language.
  {
    name: "sheet",
    type: "group",
    fields: [
      size,
      { name: "sums", type: "group", fields: [size] },
      { name: "codes", type: "group", localized: false, fields: [words] },
    ],
  },
  // A virtual text is stored in no language, marked either way, and so is a virtual group's.
  {
    name: "derived",
    type: "group",
    fields: [size, { ...words, virtual: true }],
  },
  {
    name: "derivedRows",
    type: "repeater",
    fields: [size, { ...words, options: { virtual: true } }],
  },
  {
    name: "derivedGroup",
    type: "group",
    fields: [
      size,
      { name: "deep", type: "group", virtual: true, fields: [words] },
    ],
  },
  // A virtual text beside one that is stored.
  {
    name: "partlyDerived",
    type: "group",
    fields: [size, words, { name: "label", type: "text", virtual: true }],
  },
  { name: "numbers", type: "group", fields: [size] },
  { name: "codes", type: "group", fields: [{ ...words, localized: false }] },
];

type Case = { name: string; value: unknown };

/** The version holds none of the field's texts. */
export const WITHOUT_TEXTS: Case[] = [
  { name: "box", value: {} },
  { name: "box", value: { size: 1 } },
  { name: "box", value: { size: 1, deep: {} } },
  { name: "lines", value: [{ id: "a", size: 1 }] },
  { name: "lines", value: [{ size: 1 }] },
  { name: "lines", value: [{ id: "a", size: 1 }, { size: 2 }] },
  { name: "section", value: { size: 1, cards: [{ id: "a", size: 1 }] } },
  { name: "section", value: { size: 1, cards: [{ size: 1 }] } },
  { name: "blocks", value: [{ id: "a", cards: [{ id: "b" }] }] },
  { name: "blocks", value: [{ cards: [] }, { cards: [{ size: 1 }] }] },
  { name: "partlyDerived", value: { size: 1 } },
  // A group or a repeater inside that is null or missing.
  { name: "box", value: { size: 1, deep: null } },
  { name: "section", value: { size: 1 } },
  { name: "section", value: { size: 1, cards: null } },
  { name: "blocks", value: [{ id: "a", size: 1 }] },
  { name: "blocks", value: [{ size: 1, cards: null }] },
  { name: "frame", value: { size: 1, cards: [], sums: { size: 1 } } },
  { name: "frame", value: { size: 1, deep: null, cards: [] } },
  // Recorded as the JSON text a column holds, at the top and inside.
  { name: "section", value: '{"size":1}' },
  { name: "section", value: '{"size":1,"cards":null}' },
  { name: "box", value: '{"size":1,"deep":{}}' },
  { name: "box", value: '{"size":1,"deep":"{}"}' },
  { name: "box", value: { size: 1, deep: "{}" } },
  { name: "lines", value: '[{"size":1}]' },
];

/** The version holds what the field holds. */
export const WITH_TEXTS: Case[] = [
  { name: "box", value: { words: "then", size: 1 } },
  { name: "box", value: { words: null, size: 1, deep: {} } },
  { name: "box", value: { words: "" } },
  { name: "box", value: { size: 1, deep: { words: "then" } } },
  { name: "lines", value: [{ id: "a", words: "then", size: 1 }] },
  { name: "lines", value: [{ words: "then", size: 1 }] },
  { name: "lines", value: [{ words: null }, { words: null }] },
  { name: "lines", value: [{ id: "", words: "then" }] },
  { name: "lines", value: [{ id: "a", size: 1 }, { words: "then" }] },
  { name: "section", value: { size: 1, cards: [{ words: "then" }] } },
  { name: "section", value: { size: 1, cards: [{ words: null }] } },
  { name: "blocks", value: [{ size: 1, cards: [{ words: "then" }] }] },
  // One text is named, beside a group or a repeater inside that is missing or null.
  { name: "box", value: { words: "then", size: 1, deep: null } },
  { name: "frame", value: { size: 1, deep: { words: "then" } } },
  { name: "frame", value: { deep: null, cards: [{ words: null }] } },
  { name: "partlyDerived", value: { words: "then", size: 1 } },
  // No place for a text.
  { name: "lines", value: [] },
  { name: "section", value: { size: 1, cards: [] } },
  { name: "blocks", value: [{ id: "a", size: 1, cards: [] }] },
  { name: "blocks", value: [{ size: 1, cards: [] }] },
  // A group inside that is missing or null, and has no translated text to name.
  { name: "sheet", value: { size: 1 } },
  { name: "sheet", value: { size: 1, sums: null, codes: null } },
  { name: "derived", value: { size: 1 } },
  { name: "derivedRows", value: [{ id: "a", size: 1 }] },
  { name: "derivedGroup", value: { size: 1 } },
  { name: "numbers", value: { size: 1 } },
  { name: "codes", value: { words: "then" } },
  { name: "codes", value: {} },
  // Recorded as the JSON text a column holds, at the top and inside.
  { name: "box", value: '{"words":"then","size":1}' },
  { name: "box", value: '{"words":null,"size":1}' },
  { name: "box", value: { size: 1, deep: '{"words":"then"}' } },
  { name: "lines", value: '[{"words":"then","size":1}]' },
  { name: "lines", value: "[]" },
  { name: "section", value: '{"size":1,"cards":[]}' },
  { name: "numbers", value: '{"size":1}' },
];
