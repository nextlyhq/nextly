/**
 * MySQL's limits as Nextly writes to it: a collection's date is a `timestamp` (1970-01-01 00:00:01
 * to 2038-01-19 03:14:07 UTC, whole seconds, rounded), a core table's may be a `datetime` (years
 * 1000 to 9999, with the fractional digits it declares), a fraction in an integer column is
 * rounded, text is bounded by `varchar(n)` characters or `text` bytes, and a NUL is kept.
 */
import { describe, expect, it } from "vitest";

import type { TargetColumn } from "../column-limits";
import { checkValue } from "../check-value";

import { error, verdictShape, warning } from "./verdict-shape";

const my = (column: Omit<TargetColumn, "dialect">): TargetColumn => ({
  dialect: "mysql",
  ...column,
});

describe("MySQL value limits", () => {
  describe("a date field's timestamp column", () => {
    const column = my({ kind: "timestamp", dialectType: "timestamp" });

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
