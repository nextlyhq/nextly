/**
 * A list of plain values in a field group is read as the list it was typed as, whatever form an
 * earlier save left in its column.
 *
 * What separates a reading that does from a plausible wrong one: an item of a text list or of chips
 * stays the text it is, where parsing it would make a number or a yes of it; and `{a}` is a list on
 * PostgreSQL alone.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import {
  getComponentRowColumnDescriptor,
  type SupportedDialect,
} from "../../../schema/services/field-column-descriptor";
import { asListOfValues, storedJsonValue } from "../field-group-utils";

const asField = (field: object) =>
  ({ name: "v", ...field }) as unknown as FieldConfig;
const CHIPS = asField({ type: "chips" });
const TEXTS = asField({ type: "text", hasMany: true });
const NUMBERS = asField({ type: "number", hasMany: true });
const DIALECTS: SupportedDialect[] = ["sqlite", "postgresql", "mysql"];

/** Texts a wrong reading splits, parses or drops. */
const TYPED = [
  "x",
  "5",
  "007",
  "true",
  "null",
  "1e3",
  "[x]",
  "{x}",
  "a,b",
  'say "a"',
  "a\\b",
  "a\nb",
  " a ",
  "NULL",
];
/** A list as PostgreSQL's driver writes it into a text column. */
const literal = (items: string[]) =>
  `{${items
    .map(item => `"${item.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)
    .join(",")}}`;

describe.each(DIALECTS)("a stored list of values (%s)", dialect => {
  it.each([CHIPS, TEXTS])("is the JSON list it is written as", field => {
    expect(asListOfValues(field, JSON.stringify(TYPED), dialect)).toEqual(
      TYPED
    );
    expect(asListOfValues(field, TYPED, dialect)).toEqual(TYPED);
    expect(asListOfValues(field, "[]", dialect)).toEqual([]);
    expect(asListOfValues(NUMBERS, "[2,3.5]", dialect)).toEqual([2, 3.5]);
  });

  it("holds no item where the column holds none", () => {
    for (const field of [CHIPS, TEXTS, NUMBERS]) {
      expect(asListOfValues(field, null, dialect)).toBeNull();
      expect(asListOfValues(field, "", dialect)).toBe("");
      // As a save writes the empty text.
      expect(asListOfValues(field, '""', dialect)).toBe("");
    }
  });

  it("leaves every other field as it reads", () => {
    const text = asField({ type: "text" });
    expect(asListOfValues(text, "x", dialect)).toBe("x");
    const json = asField({ type: "json" });
    expect(storedJsonValue(json, '{"a":1}', dialect)).toEqual({ a: 1 });
    expect(storedJsonValue(json, "null", dialect)).toBeNull();
    expect(storedJsonValue(json, "no JSON", dialect)).toBe("no JSON");
    const select = asField({ type: "select", hasMany: true });
    expect(storedJsonValue(select, '["a","b"]', dialect)).toEqual(["a", "b"]);
  });
});

describe("a list an earlier save left in PostgreSQL's array form", () => {
  it("is each text as it was typed", () => {
    expect(asListOfValues(TEXTS, literal(TYPED), "postgresql")).toEqual(TYPED);
    for (const item of TYPED) {
      expect(asListOfValues(TEXTS, literal([item]), "postgresql")).toEqual([
        item,
      ]);
    }
    expect(asListOfValues(TEXTS, literal([""]), "postgresql")).toEqual([""]);
    expect(asListOfValues(TEXTS, "{}", "postgresql")).toEqual([]);
  });

  it("is the one text it was typed as where it only looks like that form", () => {
    for (const item of [
      '{"a":1}',
      "{a: b}",
      '{"a", "b"}',
      '{"a","b" }',
      '{"a",b}',
      '{"\\a"}',
      "{}x",
      '{"a" "b"}',
      '{"a"b}',
      '{"a',
      '{"a}',
      "{a b}",
      "{hello world}",
      "{a,}",
      "{,}",
      "{{a}}",
      "{a\\}",
      " {a}",
      "{a}\n",
    ]) {
      expect(asListOfValues(TEXTS, item, "postgresql"), item).toEqual([item]);
    }
  });

  it("is read in either form it is written in, by the driver or by PostgreSQL", () => {
    const items = ["a", "a,b", 'say "a"', "a\\b", "NULL", "", "{x}", "a b"];
    expect(asListOfValues(TEXTS, literal(items), "postgresql")).toEqual(items);
    const itself = '{a,"a,b","say \\"a\\"","a\\\\b","NULL","","{x}","a b"}';
    expect(asListOfValues(TEXTS, itself, "postgresql")).toEqual(items);
    // PostgreSQL quotes for its own six spaces alone.
    for (const [stored, typed] of [
      ["{a\u00a0b,c}", ["a\u00a0b", "c"]],
      ['{"a\u3000b"}', ["a\u3000b"]],
      ['{"a\tb",c}', ["a\tb", "c"]],
    ] as const) {
      expect(asListOfValues(TEXTS, stored, "postgresql")).toEqual(typed);
    }
    expect(asListOfValues(TEXTS, '{"a",NULL}', "postgresql")).toEqual([
      "a",
      "NULL",
    ]);
  });

  it("is empty where a JSON column holds an empty object", () => {
    expect(asListOfValues(CHIPS, {}, "postgresql")).toEqual([]);
    expect(asListOfValues(NUMBERS, {}, "postgresql")).toEqual([]);
  });
});

describe.each(["sqlite", "mysql"] as const)(
  "a list of one an earlier save left as its item (%s)",
  dialect => {
    it("is that one text, kept as a text", () => {
      for (const item of TYPED) {
        expect(asListOfValues(CHIPS, item, dialect)).toEqual([item]);
        expect(asListOfValues(TEXTS, item, dialect)).toEqual([item]);
      }
      // MySQL's JSON column gives the item parsed.
      expect(asListOfValues(CHIPS, 5, dialect)).toEqual(["5"]);
      expect(asListOfValues(CHIPS, true, dialect)).toEqual(["true"]);
    });
  }
);

describe.each(DIALECTS)(
  "a text field set to hold several values (%s)",
  dialect => {
    it("keeps its column, whose one text reads as a list of one", () => {
      const column = (hasMany: boolean) =>
        getComponentRowColumnDescriptor(
          { name: "v", type: "text", hasMany } as unknown as FieldDefinition,
          dialect,
          "fieldGroup"
        );
      expect(column(true)).toEqual(column(false));
      for (const item of ["hello", "5", "true", "[x]", "a, b", '{"a"']) {
        expect(asListOfValues(TEXTS, item, dialect)).toEqual([item]);
      }
    });
  }
);

describe("one number standing where a list belongs", () => {
  it("is a list of it on SQLite, whose column takes the list back", () => {
    expect(asListOfValues(NUMBERS, "7.0", "sqlite")).toEqual([7]);
    expect(asListOfValues(NUMBERS, 5, "sqlite")).toEqual([5]);
    expect(asListOfValues(NUMBERS, "seven", "sqlite")).toBe("seven");
  });

  it("stays that number elsewhere, where it stands in a scalar column", () => {
    expect(asListOfValues(NUMBERS, 5, "postgresql")).toBe(5);
    expect(asListOfValues(NUMBERS, 5, "mysql")).toBe(5);
  });
});
