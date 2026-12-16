/**
 * MySQL's limits as Nextly writes to it: a collection's date is a `timestamp` (1970-01-01 00:00:01
 * to 2038-01-19 03:14:07 UTC, whole seconds, rounded), a core table's may be a `datetime` (years
 * 1000 to 9999, with the fractional digits it declares), a fraction in an integer column is
 * rounded, text is bounded by `varchar(n)` characters or `text` bytes, and a NUL is kept.
 */
import { describe, expect, it } from "vitest";

import type { TargetColumn } from "../column-limits";
import { checkValue } from "../check-value";

import { error, nested, verdictShape, warning } from "./verdict-shape";

const my = (column: Omit<TargetColumn, "dialect">): TargetColumn => ({
  dialect: "mysql",
  ...column,
});

describe("MySQL value limits", () => {
  describe("a date field's timestamp column", () => {
    // A session known to round, MySQL's default: the unknown and truncating cases are below.
    const column = my({
      kind: "timestamp",
      dialectType: "timestamp",
      truncatesFractionalSeconds: false,
    });

    it.each([
      ["the first second it holds", "1970-01-01T00:00:01.000Z", null],
      [
        "just before it, rounding up into range",
        "1970-01-01T00:00:00.999Z",
        warning("date-precision", "1970-01-01T00:00:01.000Z"),
      ],
      [
        "just before it, rounding down out of range",
        "1970-01-01T00:00:00.400Z",
        error("date-out-of-range"),
      ],
      ["a 1965 date", "1965-03-01T00:00:00.000Z", error("date-out-of-range")],
      ["the last second it holds", "2038-01-19T03:14:07.000Z", null],
      [
        "inside the last second, rounding down",
        "2038-01-19T03:14:07.499Z",
        warning("date-precision", "2038-01-19T03:14:07.000Z"),
      ],
      [
        "inside the last second, rounding up past it",
        "2038-01-19T03:14:07.500Z",
        error("date-out-of-range"),
      ],
      [
        "a second past it",
        "2038-01-19T03:14:08.000Z",
        error("date-out-of-range"),
      ],
      [
        "milliseconds below a half",
        "2024-05-01T10:00:00.123Z",
        warning("date-precision", "2024-05-01T10:00:00.000Z"),
      ],
      [
        "milliseconds at a half",
        "2024-05-01T10:00:00.500Z",
        warning("date-precision", "2024-05-01T10:00:01.000Z"),
      ],
      ["a whole second", "2024-05-01T10:00:00.000Z", null],
    ])("%s", (_name, value, expected) => {
      expect(verdictShape(column, value)).toEqual(expected);
    });

    it("cuts instead where the session truncates fractions", () => {
      const cuts = my({
        kind: "timestamp",
        dialectType: "timestamp",
        truncatesFractionalSeconds: true,
      });
      expect(verdictShape(cuts, "1970-01-01T00:00:00.999Z")).toEqual(
        error("date-out-of-range")
      );
      expect(verdictShape(cuts, "2038-01-19T03:14:07.999Z")).toEqual(
        warning("date-precision", "2038-01-19T03:14:07.000Z")
      );
      expect(verdictShape(cuts, "2024-05-01T10:00:00.500Z")).toEqual(
        warning("date-precision", "2024-05-01T10:00:00.000Z")
      );
    });

    it("holds a date to both outcomes when the session's mode is not known", () => {
      const either = my({ kind: "timestamp", dialectType: "timestamp" });
      // Rounding keeps it in range; cutting would take it to the excluded first second.
      expect(verdictShape(either, "1970-01-01T00:00:00.999Z")).toEqual(
        error("date-out-of-range")
      );
      // Cutting keeps it in range; rounding would carry it past the last second.
      expect(verdictShape(either, "2038-01-19T03:14:07.500Z")).toEqual(
        error("date-out-of-range")
      );
      expect(verdictShape(either, "2024-05-01T10:00:00.700Z")).toEqual(
        warning("date-precision", "2024-05-01T10:00:01.000Z")
      );
      expect(checkValue(either, "2024-05-01T10:00:00.700Z")?.message).toBe(
        "A MySQL timestamp column keeps whole seconds, rounded to the nearest (or cut, where the server truncates fractions): 2024-05-01T10:00:00.700Z is stored as 2024-05-01T10:00:01.000Z."
      );
      expect(checkValue(either, "1970-01-01T00:00:00.999Z")?.message).toBe(
        "1970-01-01T00:00:00.999Z is before 1970-01-01T00:00:01.000Z, the earliest date a MySQL timestamp column holds. It would be stored as 1970-01-01T00:00:00.000Z."
      );
    });

    it("is a timestamp when the live type is not known", () => {
      expect(
        verdictShape(my({ kind: "timestamp" }), "1965-03-01T00:00:00.000Z")
      ).toEqual(error("date-out-of-range"));
    });

    it("names the bound in its message, and the rounded value when rounding decided it", () => {
      expect(checkValue(column, "1965-03-01T00:00:00.000Z")?.message).toBe(
        "1965-03-01T00:00:00.000Z is before 1970-01-01T00:00:01.000Z, the earliest date a MySQL timestamp column holds."
      );
      expect(checkValue(column, "2038-01-19T03:14:07.500Z")?.message).toBe(
        "2038-01-19T03:14:07.500Z is after 2038-01-19T03:14:07.000Z, the latest date a MySQL timestamp column holds. It would be stored as 2038-01-19T03:14:08.000Z."
      );
      expect(checkValue(column, "2024-05-01T10:00:00.123Z")?.message).toBe(
        "A MySQL timestamp column keeps whole seconds, rounded to the nearest: 2024-05-01T10:00:00.123Z is stored as 2024-05-01T10:00:00.000Z."
      );
    });
  });

  describe("a core table's datetime column", () => {
    it.each([
      [
        "the first instant of year 1000",
        "datetime",
        "1000-01-01T00:00:00.000Z",
        null,
      ],
      [
        "the last second of year 999",
        "datetime",
        "0999-12-31T23:59:59.000Z",
        error("date-out-of-range"),
      ],
      ["a 1965 date", "datetime", "1965-03-01T00:00:00.000Z", null],
      [
        "the last second of year 9999",
        "datetime",
        "9999-12-31T23:59:59.000Z",
        null,
      ],
      [
        "rounding up past year 9999",
        "datetime",
        "9999-12-31T23:59:59.600Z",
        error("date-out-of-range"),
      ],
      [
        "milliseconds in datetime(3)",
        "datetime(3)",
        "2024-05-01T10:00:00.123Z",
        null,
      ],
      [
        "the last ms of year 9999 in datetime(3)",
        "datetime(3)",
        "9999-12-31T23:59:59.999Z",
        null,
      ],
      [
        "milliseconds in datetime(1)",
        "datetime(1)",
        "2024-05-01T10:00:00.150Z",
        warning("date-precision", "2024-05-01T10:00:00.200Z"),
      ],
      [
        "milliseconds in datetime(2)",
        "datetime(2)",
        "2024-05-01T10:00:00.124Z",
        warning("date-precision", "2024-05-01T10:00:00.120Z"),
      ],
      [
        "a pre-1970 fraction rounds to the later second",
        "datetime",
        "1965-03-01T00:00:00.500Z",
        warning("date-precision", "1965-03-01T00:00:01.000Z"),
      ],
    ])("%s", (_name, dialectType, value, expected) => {
      expect(
        verdictShape(my({ kind: "timestamp", dialectType }), value)
      ).toEqual(expected);
    });
  });

  describe("whole numbers", () => {
    const column = my({ kind: "integer", dialectType: "int" });

    it.each([
      ["the largest int", 2_147_483_647, null],
      ["one past it", 2_147_483_648, error("number-out-of-range")],
      ["the smallest int", -2_147_483_648, null],
      ["a half, rounded away from zero", 1.5, warning("number-precision", "2")],
      [
        "a negative half, rounded away from zero",
        -1.5,
        warning("number-precision", "-2"),
      ],
      ["a fraction below a half", 2.4, warning("number-precision", "2")],
      [
        "a fraction rounding to the largest",
        2_147_483_647.4,
        warning("number-precision", "2147483647"),
      ],
      [
        "a fraction rounding past it",
        2_147_483_647.5,
        error("number-out-of-range"),
      ],
    ])("integer: %s", (_name, value, expected) => {
      expect(verdictShape(column, value)).toEqual(expected);
    });

    it("bounds smallint and bigint by their own widths", () => {
      expect(verdictShape(my({ kind: "smallint" }), -32_769)).toEqual(
        error("number-out-of-range")
      );
      expect(verdictShape(my({ kind: "bigint" }), -(2 ** 63))).toBeNull();
      expect(verdictShape(my({ kind: "bigint" }), 2 ** 63)).toEqual(
        error("number-out-of-range")
      );
    });

    it("reads the width and sign from the live type", () => {
      const unsigned = my({ kind: "integer", dialectType: "int unsigned" });
      expect(verdictShape(unsigned, -1)).toEqual(error("number-out-of-range"));
      expect(verdictShape(unsigned, 3_000_000_000)).toBeNull();
      expect(verdictShape(unsigned, 4_294_967_295)).toBeNull();
      expect(verdictShape(unsigned, 4_294_967_296)).toEqual(
        error("number-out-of-range")
      );
      // ZEROFILL implies UNSIGNED, whatever the display width says.
      const zerofill = my({
        kind: "integer",
        dialectType: "int(11) unsigned zerofill",
      });
      expect(verdictShape(zerofill, -1)).toEqual(error("number-out-of-range"));
      const bigUnsigned = my({
        kind: "bigint",
        dialectType: "bigint unsigned",
      });
      expect(verdictShape(bigUnsigned, 2 ** 63)).toBeNull();
      expect(verdictShape(bigUnsigned, 2 ** 64)).toEqual(
        error("number-out-of-range")
      );
      const medium = my({ kind: "integer", dialectType: "mediumint" });
      expect(verdictShape(medium, 8_388_607)).toBeNull();
      expect(verdictShape(medium, 8_388_608)).toEqual(
        error("number-out-of-range")
      );
      // A wider live type than the kind says holds what the kind's default would refuse.
      expect(
        verdictShape(
          my({ kind: "integer", dialectType: "bigint" }),
          3_000_000_000
        )
      ).toBeNull();
      expect(checkValue(unsigned, -1)?.message).toBe(
        "-1 is outside 0 to 4294967295, the whole numbers a MySQL int unsigned column holds."
      );
    });

    it("says what is stored in its message", () => {
      expect(checkValue(column, 1.5)?.message).toBe(
        "A MySQL int column holds whole numbers, rounding the rest: 1.5 is stored as 2."
      );
    });
  });

  describe("exact decimals", () => {
    it("keeps the declared digits, from the descriptor or the live type", () => {
      const described = my({ kind: "decimal", precision: 10, scale: 2 });
      expect(verdictShape(described, 12_345_678.99)).toBeNull();
      expect(verdictShape(described, 123_456_789)).toEqual(
        error("number-out-of-range")
      );
      expect(verdictShape(described, 2.675)).toEqual(
        warning("number-precision", "2.68")
      );

      const live = my({ kind: "decimal", dialectType: "decimal(12,4)" });
      expect(verdictShape(live, 12_345_678.123_45)).toEqual(
        warning("number-precision", "12345678.1235")
      );
      expect(verdictShape(live, 123_456_789.1)).toEqual(
        error("number-out-of-range")
      );
    });

    it("judges a float field by its live column, which an older table holds as decimal(10,2)", () => {
      const legacyFloat = my({ kind: "double", dialectType: "decimal(10,2)" });
      expect(verdictShape(legacyFloat, 3.14159)).toEqual(
        warning("number-precision", "3.14")
      );
      expect(verdictShape(legacyFloat, 123_456_789.5)).toEqual(
        error("number-out-of-range")
      );
      expect(verdictShape(legacyFloat, 0.5)).toBeNull();
      expect(
        verdictShape(my({ kind: "double", dialectType: "double" }), 3.14159)
      ).toBeNull();
    });

    it("prefers the live type's digits to the descriptor's", () => {
      const live = my({
        kind: "decimal",
        dialectType: "decimal(4,1)",
        precision: 10,
        scale: 2,
      });
      expect(verdictShape(live, 1000)).toEqual(error("number-out-of-range"));
      expect(
        verdictShape(my({ kind: "decimal", dialectType: "decimal(10)" }), 1.5)
      ).toEqual(warning("number-precision", "2"));
    });

    it("warns where a wide decimal comes back through a JS number", () => {
      const wide = my({ kind: "decimal", dialectType: "decimal(22,2)" });
      expect(verdictShape(wide, "12345678901234567890.12")).toEqual(
        warning("number-precision", "12345678901234567000")
      );
      expect(checkValue(wide, "12345678901234567890.12")?.message).toBe(
        "A MySQL decimal(22,2) column is read back as a JS number, which keeps about 15 significant digits: 12345678901234567890.12 comes back as 12345678901234567000."
      );
      expect(verdictShape(wide, "1234567890123.45")).toBeNull();
    });

    it("refuses a negative number in an unsigned decimal", () => {
      const unsigned = my({
        kind: "decimal",
        dialectType: "decimal(10,2) unsigned",
      });
      expect(verdictShape(unsigned, -1.5)).toEqual(
        error("number-out-of-range")
      );
      expect(checkValue(unsigned, -1.5)?.message).toBe(
        "-1.5 is negative, and a MySQL decimal(10,2) unsigned column holds no negative number."
      );
      // Rounded to two places it is zero, which the column holds.
      expect(verdictShape(unsigned, -0.001)).toEqual(
        warning("number-precision", "0")
      );
      expect(verdictShape(unsigned, 1.5)).toBeNull();
    });

    it("reads a bare decimal as decimal(10,0), as MySQL does", () => {
      const bare = my({ kind: "decimal", dialectType: "decimal" });
      expect(verdictShape(bare, 1.5)).toEqual(warning("number-precision", "2"));
      expect(verdictShape(bare, 12_345_678_901)).toEqual(
        error("number-out-of-range")
      );
    });

    it("is decimal(10,2) when nothing says otherwise", () => {
      expect(checkValue(my({ kind: "decimal" }), 1.005)?.message).toBe(
        "A MySQL decimal(10,2) column keeps 2 decimal places: 1.005 is stored as 1.01."
      );
    });
  });

  describe("text", () => {
    it("bounds a plain text field's varchar(255) by characters", () => {
      const column = my({ kind: "text" });
      expect(verdictShape(column, "a".repeat(255))).toBeNull();
      expect(verdictShape(column, "a".repeat(256))).toEqual(
        error("text-too-long")
      );
      expect(verdictShape(column, "é".repeat(255))).toBeNull();
      expect(checkValue(column, "a".repeat(300))).toMatchObject({
        given: "text of 300 characters",
        message:
          "A MySQL varchar(255) column holds 255 characters, and this text has 300.",
      });
    });

    it("takes the width the live type declares over the kind's default", () => {
      const builderMade = my({ kind: "text", dialectType: "text" });
      expect(verdictShape(builderMade, "a".repeat(300))).toBeNull();
      const wider = my({ kind: "shortText", dialectType: "varchar(300)" });
      expect(verdictShape(wider, "a".repeat(300))).toBeNull();
      expect(verdictShape(wider, "a".repeat(301))).toEqual(
        error("text-too-long")
      );
    });

    it("bounds a text column by UTF-8 bytes", () => {
      const column = my({ kind: "longText" });
      expect(verdictShape(column, "a".repeat(65_535))).toBeNull();
      expect(verdictShape(column, "a".repeat(65_536))).toEqual(
        error("text-too-long")
      );
      // "é" is two bytes as UTF-8.
      expect(verdictShape(column, "é".repeat(32_767))).toBeNull();
      expect(verdictShape(column, "é".repeat(32_768))).toEqual(
        error("text-too-long")
      );
      expect(checkValue(column, "é".repeat(32_768))?.message).toBe(
        "A MySQL text column holds 65535 bytes, and this text is 65536 bytes as UTF-8."
      );
    });

    it("reads the larger text types from the live type", () => {
      const medium = my({ kind: "longText", dialectType: "mediumtext" });
      expect(verdictShape(medium, "a".repeat(65_536))).toBeNull();
      const tiny = my({ kind: "longText", dialectType: "tinytext" });
      expect(verdictShape(tiny, "a".repeat(256))).toEqual(
        error("text-too-long")
      );
    });

    it("bounds a select's enum column and a relationship's key column", () => {
      expect(verdictShape(my({ kind: "enum" }), "a".repeat(256))).toEqual(
        error("text-too-long")
      );
      expect(verdictShape(my({ kind: "fkSingle" }), "a".repeat(36))).toBeNull();
      expect(verdictShape(my({ kind: "fkSingle" }), "a".repeat(37))).toEqual(
        error("text-too-long")
      );
    });

    it("refuses a character outside the column's character set", () => {
      const latin1 = my({
        kind: "shortText",
        dialectType: "varchar(10)",
        characterSet: "latin1",
      });
      expect(verdictShape(latin1, "café")).toBeNull();
      // Windows-1252's euro sign is in MySQL's latin1; U+0100 and an emoji are not.
      expect(verdictShape(latin1, "5 €")).toBeNull();
      expect(verdictShape(latin1, "Ā")).toEqual(error("text-charset"));
      expect(checkValue(latin1, "a😀")?.message).toBe(
        "A MySQL varchar(10) column (latin1) has no character U+1F600, and this text holds it."
      );
      const utf8mb3 = my({
        kind: "longText",
        dialectType: "text",
        characterSet: "utf8",
      });
      expect(verdictShape(utf8mb3, "é")).toBeNull();
      expect(verdictShape(utf8mb3, "😀")).toEqual(error("text-charset"));
      expect(
        verdictShape(my({ kind: "longText", characterSet: "utf8mb4" }), "😀")
      ).toBeNull();
    });

    it("counts a text column's bytes in its own character set", () => {
      const latin1 = my({
        kind: "longText",
        dialectType: "text",
        characterSet: "latin1",
      });
      // One byte each in latin1, two in UTF-8.
      expect(verdictShape(latin1, "é".repeat(60_000))).toBeNull();
      expect(
        verdictShape(
          my({ kind: "longText", dialectType: "text" }),
          "é".repeat(60_000)
        )
      ).toEqual(error("text-too-long"));
      const utf16 = my({
        kind: "longText",
        dialectType: "text",
        characterSet: "utf16",
      });
      expect(checkValue(utf16, "a".repeat(40_000))?.message).toBe(
        "A MySQL text column (utf16) holds 65535 bytes, and this text is 80000 bytes as utf16."
      );
    });

    it("counts ASCII at one byte in a character set it does not know", () => {
      const gbk = my({
        kind: "longText",
        dialectType: "tinytext",
        characterSet: "gbk",
      });
      expect(verdictShape(gbk, "a".repeat(255))).toBeNull();
      expect(verdictShape(gbk, "a".repeat(256))).toEqual(
        error("text-too-long")
      );
      const gbkText = my({
        kind: "longText",
        dialectType: "text",
        characterSet: "gbk",
      });
      expect(verdictShape(gbkText, "a".repeat(20_000))).toBeNull();
    });

    it("reports text outside ASCII in a character set it does not know", () => {
      const gbk = my({
        kind: "shortText",
        dialectType: "varchar(20)",
        characterSet: "gbk",
      });
      expect(verdictShape(gbk, "plain ascii")).toBeNull();
      expect(checkValue(gbk, "é")?.message).toBe(
        "Nextly cannot tell whether a MySQL varchar(20) column (gbk) holds U+00E9, which this text holds: it knows only that the column keeps ASCII."
      );
    });

    it("refuses half a surrogate pair, in text and in JSON", () => {
      expect(verdictShape(my({ kind: "longText" }), "x\uD800y")).toEqual(
        error("text-unpaired-surrogate")
      );
      expect(verdictShape(my({ kind: "json" }), { a: "x\uDC00" })).toEqual(
        error("text-unpaired-surrogate")
      );
      expect(verdictShape(my({ kind: "json" }), [{ "k\uD800": 1 }])).toEqual(
        error("text-unpaired-surrogate")
      );
      // A pair, whole, is one character.
      expect(
        verdictShape(my({ kind: "longText" }), "x\uD83D\uDE00y")
      ).toBeNull();
    });

    it("refuses JSON nested past 100 arrays or objects", () => {
      const column = my({ kind: "json" });
      expect(verdictShape(column, nested(100))).toBeNull();
      expect(verdictShape(column, nested(101))).toEqual(error("json-too-deep"));
      expect(checkValue(column, nested(101))?.message).toBe(
        "A MySQL json column holds JSON nested at most 100 arrays or objects deep, and this value is nested deeper."
      );
      // A value that refers to itself is cut off at the limit rather than walked forever.
      const loop: Record<string, unknown> = {};
      loop.self = loop;
      expect(verdictShape(column, loop)).toEqual(error("json-too-deep"));
    });

    it("keeps a NUL character, in text and in JSON", () => {
      expect(verdictShape(my({ kind: "longText" }), "a\u0000b")).toBeNull();
      expect(verdictShape(my({ kind: "json" }), { a: "x\u0000" })).toBeNull();
    });
  });

  it("finds nothing a boolean or a double column cannot hold", () => {
    expect(verdictShape(my({ kind: "boolean" }), false)).toBeNull();
    expect(verdictShape(my({ kind: "double" }), 0.1)).toBeNull();
  });
});
