/**
 * What a save is said to have changed.
 *
 * - a field counts where its content differs, at any depth: a row added, moved or taken out, an item
 *   of a field group that is another kind now, a key of a JSON value;
 * - what the site keeps beside a field doesn't: the ID of a row, the time an instance was saved, the
 *   order of a JSON value's keys, an empty value that is told in another way;
 * - what a hook changed counts, though nobody sent it;
 * - a look that is gone and a block that was removed are told with their field, and stored words
 *   never reach the terminal as anything but text.
 */
import { describe, expect, it } from "vitest";

import type { ChangedText } from "../../../../domains/schema/describe/given-texts";
import type { SensitiveFieldSource } from "../../../../domains/webhooks/sensitive-fields";
import {
  changedFields,
  changeLines,
  lostFormatting,
  removedBlocks,
} from "../saved-changes";

const FIELDS: SensitiveFieldSource[] = [
  { name: "title", type: "text" },
  { name: "body", type: "richText" },
  { name: "raw", type: "json" },
  { type: "group", fields: [{ name: "byline", type: "text" }] },
  {
    name: "seo",
    type: "group",
    fields: [{ name: "intro", type: "text" }],
  },
  {
    name: "rows",
    type: "repeater",
    fields: [{ name: "word", type: "text" }],
  },
  {
    name: "zone",
    type: "fieldGroup",
    fields: [
      {
        name: "#card",
        type: "group",
        fields: [{ name: "note", type: "text" }],
      },
      {
        name: "#quote",
        type: "group",
        fields: [{ name: "note", type: "text" }],
      },
    ],
  },
];

const ENTRY = {
  id: "1",
  _rev: "1",
  updatedAt: "2026-12-30T00:00:00.000Z",
  title: "Spring",
  body: { root: { type: "root", children: [] } },
  raw: { a: 1, b: [1, 2] },
  byline: "Ed",
  seo: { intro: "Hot" },
  rows: [
    { id: "r1", word: "one" },
    { id: "r2", word: "two" },
  ],
  zone: [
    { id: "z1", _componentType: "card", note: "n", updatedAt: "yesterday" },
  ],
};
const [ROW1, ROW2] = ENTRY.rows;
const [CARD] = ENTRY.zone;

describe("the fields a save changed", () => {
  it.each<[string, object, string[]]>([
    ["a text", { title: "Summer" }, ["title"]],
    ["a text that is emptied", { title: null }, ["title"]],
    ["a part of a group", { seo: { intro: "Cold" } }, ["seo"]],
    ["a field of a group with no name", { byline: "Ada" }, ["byline"]],
    ["a value inside JSON", { raw: { a: 1, b: [2, 1] } }, ["raw"]],
    ["a word in a row", { rows: [ROW1, { ...ROW2, word: "2" }] }, ["rows"]],
    ["a row taken out", { rows: [ROW1] }, ["rows"]],
    ["two rows in another order", { rows: [ROW2, ROW1] }, ["rows"]],
    [
      "an item of another field group with the same words",
      { zone: [{ ...CARD, _componentType: "quote" }] },
      ["zone"],
    ],
    [
      "several, in the order they are declared",
      { rows: [], title: "Summer", byline: "Ada" },
      ["title", "byline", "rows"],
    ],
  ])("name %s", (_what, change, names) => {
    expect(changedFields(FIELDS, ENTRY, { ...ENTRY, ...change })).toEqual(
      names
    );
  });

  it.each<[string, object]>([
    ["the entry's revision and time", { _rev: "2", updatedAt: "now" }],
    ["new IDs of the same rows", { rows: [{ ...ROW1, id: "x" }, ROW2] }],
    ["the time an item was saved", { zone: [{ ...CARD, updatedAt: "now" }] }],
    ["the order of a JSON value's keys", { raw: { b: [1, 2], a: 1 } }],
    ["a name that is no field", { extra: "x" }],
  ])("leave out %s", (_what, change) => {
    expect(changedFields(FIELDS, ENTRY, { ...ENTRY, ...change })).toEqual([]);
  });

  it("takes an empty text for no value, as a field left empty is kept as either", () => {
    expect(
      changedFields(FIELDS, {}, { title: "", seo: { intro: "" } })
    ).toEqual(["seo"]);
    expect(changedFields(FIELDS, { title: null }, { title: "" })).toEqual([]);
    expect(changedFields(FIELDS, { title: "Spring" }, { title: "" })).toEqual([
      "title",
    ]);
  });

  it("take an empty value for none, however it is told", () => {
    const { title: _title, ...untitled } = ENTRY;
    expect(
      changedFields(FIELDS, untitled, { ...untitled, title: null })
    ).toEqual([]);
  });

  it("are all that holds something in a new entry", () => {
    expect(changedFields(FIELDS, {}, { id: "1", title: "Spring" })).toEqual([
      "title",
    ]);
  });
});

const TEXTS: (Pick<ChangedText, "field"> & {
  change: Pick<ChangedText["change"], "lost" | "removed">;
})[] = [
  {
    field: "body",
    change: {
      lost: [
        { formatting: "text colour", count: 1, words: "see us", line: 5 },
        { formatting: "alignment", count: 2 },
        { formatting: "font", count: 1 },
      ],
      removed: [{ number: 1, kind: "video", words: "Launch film" }],
    },
  },
  {
    field: "seo.intro",
    change: {
      lost: [],
      removed: [{ number: 1, kind: "gallery", words: "" }],
    },
  },
];

describe("what a save changed, as a person reads it", () => {
  it("names the fields, the blocks removed and the looks that are gone, each with its field", () => {
    expect(
      changeLines({
        changed: ["title", "body"],
        lost: lostFormatting(TEXTS),
        removed: removedBlocks(TEXTS),
      })
    ).toEqual([
      "Changed: title, body.",
      "Removed:",
      '  body: block 1 (video, "Launch film")',
      "  seo.intro: block 1 (gallery)",
      "Formatting that is gone:",
      '  body: text colour on "see us" (line 5)',
      "  body: alignment, in 2 places",
      "  body: font",
    ]);
  });

  it("says so where nothing changed", () => {
    expect(changeLines({ changed: [], lost: [], removed: [] })).toEqual([
      "Nothing changed: the entry says this already.",
    ]);
  });

  it("names ten of a kind and counts the rest", () => {
    const lost = Array.from({ length: 12 }, (_, at) => ({
      field: "body",
      formatting: "font",
      count: 1,
      words: `w${at}`,
      line: at,
    }));
    const lines = changeLines({ changed: ["body"], lost, removed: [] });
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe("  and 2 more");
  });

  it("prints stored words as text", () => {
    const words = "a\u001b[2J\r\nid: forged";
    const lines = changeLines({
      changed: ["body"],
      lost: [{ field: "body", formatting: "font", count: 1, words }],
      removed: [{ field: "body", number: 1, kind: "x\u0007", words }],
    });
    expect(lines).toHaveLength(5);
    expect(lines.join("")).not.toMatch(/\p{Cc}/u);
  });
});
