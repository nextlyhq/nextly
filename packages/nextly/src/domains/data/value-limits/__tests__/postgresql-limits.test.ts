/**
 * PostgreSQL's limits as Nextly writes and reads it: dates only in the years 0100 to 9999 (an
 * expanded year does not parse, and a year under 100 reads back as 1950 to 2049), milliseconds
 * kept, 32-bit integers that
 * refuse a fraction, `numeric(p,s)` that rounds, a bounded `varchar` only for short text, and no
 * NUL character in any text or `jsonb`.
 */
import { describe, expect, it } from "vitest";

import type { TargetColumn } from "../column-limits";
import { checkValue } from "../check-value";

import { error, nested, verdictShape, warning } from "./verdict-shape";

const pg = (column: Omit<TargetColumn, "dialect">): TargetColumn => ({
  dialect: "postgresql",
  ...column,
});

describe("PostgreSQL value limits", () => {
  describe("a date field's timestamp column", () => {
    const column = pg({ kind: "timestamp", dialectType: "timestamp" });

    it.each([
      ["the first instant of year 100", "0100-01-01T00:00:00.000Z", null],
      [
        "the last ms of year 99, which reads back as 1999",
        "0099-12-31T23:59:59.999Z",
        error("date-out-of-range"),
      ],
      [
        "year 1, which reads back as 2001",
        "0001-01-01T00:00:00.000Z",
        error("date-out-of-range"),
      ],
      [
        "the last ms of year 0",
        "0000-12-31T23:59:59.999Z",
        error("date-out-of-range"),
      ],
      ["the last ms of year 9999", "9999-12-31T23:59:59.999Z", null],
      ["year 10000", "+010000-01-01T00:00:00.000Z", error("date-out-of-range")],
      ["a 1965 date", "1965-03-01T00:00:00.000Z", null],
      ["milliseconds", "2024-05-01T10:00:00.123Z", null],
    ])("%s", (_name, value, expected) => {
      expect(verdictShape(column, value)).toEqual(expected);
    });

    it("reads a Date as the instant it names", () => {
      expect(
        verdictShape(column, new Date("0000-06-01T00:00:00.000Z"))
      ).toEqual(error("date-out-of-range"));
      expect(
        verdictShape(column, new Date("2024-05-01T10:00:00.123Z"))
      ).toBeNull();
    });

    it("leaves a value that names no instant to validation", () => {
      expect(verdictShape(column, "not a date")).toBeNull();
      expect(verdictShape(column, 5)).toBeNull();
      expect(verdictShape(column, new Date(Number.NaN))).toBeNull();
    });

    it("names the bound in its message", () => {
      expect(checkValue(column, "0000-12-31T23:59:59.999Z")?.message).toBe(
        "0000-12-31T23:59:59.999Z is before 0100-01-01T00:00:00.000Z, the earliest date a PostgreSQL timestamp column holds."
      );
    });
  });

  describe("whole numbers", () => {
    it.each([
      ["the largest int4", 2_147_483_647, null],
      ["one past it", 2_147_483_648, error("number-out-of-range")],
      ["the smallest int4", -2_147_483_648, null],
      ["one below it", -2_147_483_649, error("number-out-of-range")],
      ["a fraction, which PostgreSQL refuses", 1.5, error("number-not-whole")],
    ])("integer: %s", (_name, value, expected) => {
      expect(verdictShape(pg({ kind: "integer" }), value)).toEqual(expected);
    });

    it("bounds smallint and bigint by their own widths", () => {
      expect(verdictShape(pg({ kind: "smallint" }), 32_767)).toBeNull();
      expect(verdictShape(pg({ kind: "smallint" }), 32_768)).toEqual(
        error("number-out-of-range")
      );
      expect(verdictShape(pg({ kind: "bigint" }), 2 ** 53)).toBeNull();
      // 2^63 - 1 is not a JS number: it rounds to 2^63, one past the column.
      expect(verdictShape(pg({ kind: "bigint" }), 2 ** 63)).toEqual(
        error("number-out-of-range")
      );
    });

    it("names the range in its message", () => {
      expect(checkValue(pg({ kind: "integer" }), 3_000_000_000)?.message).toBe(
        "3000000000 is outside -2147483648 to 2147483647, the whole numbers a PostgreSQL integer column holds."
      );
    });
  });

  describe("an exact decimal, numeric(10,2)", () => {
    const column = pg({
      kind: "decimal",
      dialectType: "numeric",
      precision: 10,
      scale: 2,
    });

    it.each([
      ["eight whole digits and two places", 12_345_678.99, null],
      ["nine whole digits", 123_456_789, error("number-out-of-range")],
      ["a third place, rounded up", 1.005, warning("number-precision", "1.01")],
      ["a third place, rounded down", 1.004, warning("number-precision", "1")],
      [
        "a negative third place, away from zero",
        -1.005,
        warning("number-precision", "-1.01"),
      ],
      [
        "rounding that carries past the whole digits",
        99_999_999.995,
        error("number-out-of-range"),
      ],
      ["its digits as a string", "12.50", null],
      ["an exponent spelling", 1e-7, warning("number-precision", "0")],
      ["one place", 0.1, null],
    ])("%s", (_name, value, expected) => {
      expect(verdictShape(column, value)).toEqual(expected);
    });

    it("reads the declared size from the type when no precision is given", () => {
      const declared = pg({ kind: "decimal", dialectType: "numeric(12, 4)" });
      expect(verdictShape(declared, 12_345_678.1234)).toBeNull();
      expect(verdictShape(declared, 123_456_789.1)).toEqual(
        error("number-out-of-range")
      );
    });

    it("says what is stored in its message", () => {
      expect(checkValue(column, 1.005)?.message).toBe(
        "A PostgreSQL numeric(10,2) column keeps 2 decimal places: 1.005 is stored as 1.01."
      );
      expect(checkValue(column, 99_999_999.995)?.message).toBe(
        "99999999.995 needs 9 digits before the decimal point, once rounded to 2 decimal places; a PostgreSQL numeric(10,2) column holds 8."
      );
    });
  });

  describe("text", () => {
    const short = pg({ kind: "shortText", dialectType: "varchar", length: 10 });

    it("bounds short text by characters, not UTF-16 units", () => {
      expect(verdictShape(short, "abcdefghij")).toBeNull();
      expect(verdictShape(short, "abcdefghijk")).toEqual(
        error("text-too-long")
      );
      // Ten emoji are twenty UTF-16 units but ten characters.
      expect(verdictShape(short, "😀".repeat(10))).toBeNull();
      expect(verdictShape(short, "😀".repeat(11))).toEqual(
        error("text-too-long")
      );
    });

    it("leaves other text kinds unbounded", () => {
      for (const kind of [
        "text",
        "longText",
        "varchar",
        "enum",
        "fkSingle",
      ] as const) {
        expect(verdictShape(pg({ kind }), "x".repeat(100_000))).toBeNull();
      }
    });

    it("takes the width the live type declares over the kind's default", () => {
      // The Schema Builder creates an email field as varchar(255) where the descriptor says text;
      // PostgreSQL reports it as `varchar`, with its width beside it.
      const builderEmail = pg({
        kind: "text",
        dialectType: "varchar",
        length: 255,
      });
      expect(verdictShape(builderEmail, "a".repeat(255))).toBeNull();
      expect(checkValue(builderEmail, "a".repeat(256))).toMatchObject({
        rule: "text-too-long",
        message:
          "A PostgreSQL varchar(255) column holds 255 characters, and this text has 256.",
      });
      const spelledOut = pg({
        kind: "text",
        dialectType: "character varying(20)",
      });
      expect(verdictShape(spelledOut, "a".repeat(21))).toEqual(
        error("text-too-long")
      );
      // A short text field whose column is live `text` is not bounded by the kind's default.
      const liveText = pg({
        kind: "shortText",
        dialectType: "text",
        length: 10,
      });
      expect(verdictShape(liveText, "a".repeat(1000))).toBeNull();
      // A varchar with no width reported is unbounded.
      expect(
        verdictShape(
          pg({ kind: "text", dialectType: "varchar" }),
          "a".repeat(1000)
        )
      ).toBeNull();
    });

    it("refuses a NUL character in any text column", () => {
      for (const kind of ["text", "longText", "shortText", "enum"] as const) {
        expect(verdictShape(pg({ kind }), "a\u0000b")).toEqual(
          error("text-nul")
        );
      }
      expect(checkValue(pg({ kind: "text" }), "a\u0000b")).toMatchObject({
        given: "text of 3 characters",
        message:
          "A PostgreSQL text column cannot hold the NUL character (U+0000), and this text has one.",
      });
    });
  });

  describe("JSON", () => {
    const column = pg({ kind: "json" });

    it("refuses a NUL in a string or a key, at any depth", () => {
      expect(verdictShape(column, { a: "x\u0000" })).toEqual(
        error("json-refused")
      );
      expect(verdictShape(column, { "k\u0000": 1 })).toEqual(
        error("json-refused")
      );
      expect(verdictShape(column, [1, { b: ["ok", "n\u0000"] }])).toEqual(
        error("json-refused")
      );
      expect(verdictShape(column, [1, { b: ["ok"] }])).toBeNull();
      expect(checkValue(column, { a: "x\u0000" })?.message).toBe(
        "A PostgreSQL jsonb column does not read this value: jsonb refuses a NUL or half a surrogate pair in a string or a key, and a number with more digits than its numeric holds."
      );
    });

    it("checks a string value as the string it is, not as serialized JSON", () => {
      // A JSON string whose text spells an escape holds no NUL, and PostgreSQL stores it.
      expect(verdictShape(column, JSON.stringify({ a: "x\u0000" }))).toBeNull();
      expect(verdictShape(column, "x\u0000")).toEqual(error("json-refused"));
    });

    it("refuses half a surrogate pair in a string or a key, and keeps a whole pair", () => {
      expect(verdictShape(column, { a: "x\uD800" })).toEqual(
        error("json-refused")
      );
      expect(verdictShape(column, { "k\uDC00": 1 })).toEqual(
        error("json-refused")
      );
      expect(verdictShape(column, { a: "x\uD83D\uDE00" })).toBeNull();
    });

    it("has no depth limit of MySQL's", () => {
      expect(verdictShape(column, nested(150))).toBeNull();
    });

    it("reads a value that holds one object twice", () => {
      const shared = { a: "ok" };
      expect(verdictShape(column, [shared, shared, { b: shared }])).toBeNull();
    });
  });

  describe("numbers by their live column", () => {
    it("judges a float field by the decimal(10,2) an older table holds it in", () => {
      const legacyFloat = pg({
        kind: "double",
        dialectType: "numeric",
        precision: 10,
        scale: 2,
      });
      expect(verdictShape(legacyFloat, 3.14159)).toEqual(
        warning("number-precision", "3.14")
      );
      expect(verdictShape(legacyFloat, 123_456_789.5)).toEqual(
        error("number-out-of-range")
      );
      expect(
        verdictShape(pg({ kind: "double", dialectType: "float8" }), 3.14159)
      ).toBeNull();
    });

    it("reads the integer width from the live type", () => {
      expect(
        verdictShape(
          pg({ kind: "integer", dialectType: "int8" }),
          3_000_000_000
        )
      ).toBeNull();
      expect(
        verdictShape(pg({ kind: "integer", dialectType: "int2" }), 40_000)
      ).toEqual(error("number-out-of-range"));
      expect(
        checkValue(pg({ kind: "integer", dialectType: "int4" }), 3_000_000_000)
          ?.message
      ).toBe(
        "3000000000 is outside -2147483648 to 2147483647, the whole numbers a PostgreSQL int4 column holds."
      );
    });

    it("prefers the digits the live type spells to the descriptor's", () => {
      const live = pg({
        kind: "decimal",
        dialectType: "numeric(4,1)",
        precision: 10,
        scale: 2,
      });
      expect(verdictShape(live, 1000)).toEqual(error("number-out-of-range"));
      expect(verdictShape(live, 999.9)).toBeNull();
    });

    it("warns where a wide decimal comes back through a JS number", () => {
      const wide = pg({
        kind: "decimal",
        dialectType: "numeric",
        precision: 22,
        scale: 2,
      });
      expect(verdictShape(wide, "12345678901234567890.12")).toEqual(
        warning("number-precision", "12345678901234567000")
      );
      // A spelling of 1 with more zeros than the point's bound, and its shortest one.
      expect(verdictShape(wide, `1${"0".repeat(1200)}e-1200`)).toBeNull();
      expect(verdictShape(wide, "1e0")).toBeNull();
      expect(verdictShape(wide, "1e-1200")).toEqual(
        warning("number-precision", "0")
      );
    });
  });

  it("refuses half a surrogate pair in text", () => {
    expect(verdictShape(pg({ kind: "text" }), "x\uD800y")).toEqual(
      error("text-unpaired-surrogate")
    );
    expect(checkValue(pg({ kind: "text" }), "x\uD800y")?.message).toBe(
      "A PostgreSQL text column cannot hold half a surrogate pair standing alone, and this text has one; it would be stored with U+FFFD in its place."
    );
  });

  it("finds nothing a boolean or a double column cannot hold", () => {
    expect(verdictShape(pg({ kind: "boolean" }), true)).toBeNull();
    expect(verdictShape(pg({ kind: "double" }), 0.1)).toBeNull();
    expect(
      verdictShape(pg({ kind: "double" }), 1.7976931348623157e308)
    ).toBeNull();
  });

  it("finds nothing in an absent value", () => {
    expect(verdictShape(pg({ kind: "timestamp" }), null)).toBeNull();
    expect(verdictShape(pg({ kind: "integer" }), undefined)).toBeNull();
  });
});
