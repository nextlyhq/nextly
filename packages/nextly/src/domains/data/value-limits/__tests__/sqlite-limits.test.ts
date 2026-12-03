/**
 * SQLite's limits as Nextly writes to it: a date is whole seconds since 1970, cut toward the
 * earlier second (`Math.floor(ms / 1000)`), with no range a JS date can leave; every other value a
 * JS number or string carries is kept, a NUL and a fraction in an integer column included.
 */
import { describe, expect, it } from "vitest";

import type { TargetColumn } from "../column-limits";
import { checkValue } from "../check-value";

import { verdictShape, warning } from "./verdict-shape";

const lite = (column: Omit<TargetColumn, "dialect">): TargetColumn => ({
  dialect: "sqlite",
  ...column,
});

describe("SQLite value limits", () => {
  describe("a date field's integer column", () => {
    const column = lite({ kind: "timestamp", dialectType: "integer" });

    it.each([
      [
        "milliseconds",
        "2024-05-01T10:00:00.123Z",
        warning("date-precision", "2024-05-01T10:00:00.000Z"),
      ],
      [
        "milliseconds just under a second",
        "2024-05-01T10:00:00.999Z",
        warning("date-precision", "2024-05-01T10:00:00.000Z"),
      ],
      [
        "a pre-1970 fraction, cut to the earlier second",
        "1965-03-01T00:00:00.500Z",
        warning("date-precision", "1965-03-01T00:00:00.000Z"),
      ],
      ["a whole second", "2024-05-01T10:00:00.000Z", null],
      ["a 1965 date", "1965-03-01T00:00:00.000Z", null],
      ["the latest date JS holds", "+275760-09-13T00:00:00.000Z", null],
      ["the earliest date JS holds", "-271821-04-20T00:00:00.000Z", null],
    ])("%s", (_name, value, expected) => {
      expect(verdictShape(column, value)).toEqual(expected);
    });

    it("says what is stored in its message", () => {
      expect(checkValue(column, "2024-05-01T10:00:00.123Z")?.message).toBe(
        "A SQLite date column keeps whole seconds, cut to the earlier one: 2024-05-01T10:00:00.123Z is stored as 2024-05-01T10:00:00.000Z."
      );
    });
  });

  it("keeps every number", () => {
    expect(verdictShape(lite({ kind: "integer" }), 3_000_000_000)).toBeNull();
    expect(verdictShape(lite({ kind: "integer" }), 1.5)).toBeNull();
    expect(verdictShape(lite({ kind: "bigint" }), 2 ** 63)).toBeNull();
    expect(
      verdictShape(
        lite({ kind: "decimal", precision: 10, scale: 2 }),
        123_456_789.123
      )
    ).toBeNull();
    expect(verdictShape(lite({ kind: "double" }), 0.1)).toBeNull();
  });

  it("warns where a decimal comes back through a JS number", () => {
    const numeric = lite({ kind: "decimal", dialectType: "numeric" });
    expect(verdictShape(numeric, "1234567890123456.78")).toEqual(
      warning("number-precision", "1234567890123456.8")
    );
    expect(verdictShape(numeric, "123456789012345678.12")).toEqual(
      warning("number-precision", "123456789012345680")
    );
    expect(verdictShape(numeric, "12.50")).toBeNull();
    expect(verdictShape(numeric, 0.5)).toBeNull();
    expect(checkValue(numeric, "1234567890123456.78")?.message).toBe(
      "A SQLite numeric column is read back as a JS number, which keeps about 15 significant digits: 1234567890123456.78 comes back as 1234567890123456.8."
    );
  });

  it("refuses half a surrogate pair in text, and keeps it in JSON", () => {
    expect(verdictShape(lite({ kind: "text" }), "x\uD800y")).toEqual({
      severity: "error",
      rule: "text-unpaired-surrogate",
    });
    // A JSON field is serialized before it is written, which spells it as an ASCII escape.
    expect(verdictShape(lite({ kind: "json" }), { a: "x\uD800" })).toBeNull();
  });

  it("keeps every string, at any length and with a NUL", () => {
    for (const kind of [
      "text",
      "shortText",
      "longText",
      "enum",
      "fkSingle",
    ] as const) {
      expect(
        verdictShape(lite({ kind, length: 10 }), "x".repeat(100_000))
      ).toBeNull();
      expect(verdictShape(lite({ kind }), "a\u0000b")).toBeNull();
    }
    expect(verdictShape(lite({ kind: "json" }), { a: "x\u0000" })).toBeNull();
  });
});
