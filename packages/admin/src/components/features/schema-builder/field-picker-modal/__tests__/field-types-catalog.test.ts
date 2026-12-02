// Why: lock the catalog contract so future drift (missing icon, wrong
// category, regressing on parity with the legacy palette) is caught in
// tests.
// - PR C restored toggle from the legacy palette; later removed since it
//   has no backend schema support (use checkbox instead).
// - PR C also drops the speculative `blocks` entry that has no editor.
import { describe, expect, it } from "vitest";

import { FIELD_TYPES_CATALOG } from "../field-types-catalog";

describe("FIELD_TYPES_CATALOG", () => {
  it("every entry carries an icon (Lucide name)", () => {
    for (const entry of FIELD_TYPES_CATALOG) {
      expect(entry.icon, `${entry.type} missing icon`).toBeTruthy();
      expect(typeof entry.icon).toBe("string");
    }
  });

  it("entries have unique types", () => {
    const types = FIELD_TYPES_CATALOG.map(t => t.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it("at least one entry per category", () => {
    const cats = new Set(FIELD_TYPES_CATALOG.map(t => t.category));
    expect(cats.has("Basic")).toBe(true);
    expect(cats.has("Advanced")).toBe(true);
    expect(cats.has("Media")).toBe(true);
    expect(cats.has("Relational")).toBe(true);
    expect(cats.has("Structured")).toBe(true);
  });

  // The agreed Add field picker's list: each type's name and its one line,
  // in the words a person uses. Copied from the board, not from the catalog,
  // so a catalog edit that drifts from it fails here.
  const BOARD: ReadonlyArray<
    readonly [type: string, name: string, line: string]
  > = [
    ["text", "Text", "One line, like a name or a title"],
    ["richText", "Rich text", "Headings, links and lists"],
    ["upload", "Image or file", "From the media library"],
    [
      "relationship",
      "Link to entries",
      "Entries of another collection, like an author",
    ],
    ["select", "Dropdown", "Pick one from a list you set"],
    ["date", "Date", "A day, with or without a time"],
    ["textarea", "Long text", "A few lines of plain text"],
    ["email", "Email", "An address, checked as you type"],
    ["number", "Number", "Whole or decimal, with limits"],
    ["checkbox", "Yes or no", "A single switch"],
    ["radio", "Radio buttons", "Pick one, every option in view"],
    ["chips", "Tags", "A list of short words"],
    ["repeater", "Repeating rows", "A list of rows, each with its own fields"],
    ["group", "Group", "Fields kept together under a heading"],
    ["component", "Field group", "A saved set of fields you reuse"],
    ["json", "JSON", "Any value, stored as is"],
    ["code", "Code", "Code with highlighting"],
  ];

  it.each(BOARD)(
    "names and describes %s as the agreed picker does",
    (type, name, line) => {
      const entry = FIELD_TYPES_CATALOG.find(t => t.type === type);
      expect(entry, `${type} is in the catalog`).toBeDefined();
      expect(entry?.label).toBe(name);
      expect(entry?.hint).toBe(line);
    }
  );

  it("uses no developer words in a name or line", () => {
    for (const entry of FIELD_TYPES_CATALOG) {
      expect(`${entry.label} ${entry.hint}`).not.toMatch(
        /lexical|boolean|raw json|single-line input|free-form list of strings/i
      );
    }
  });
});
