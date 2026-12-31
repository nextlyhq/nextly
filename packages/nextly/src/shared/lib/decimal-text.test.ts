import { isDeepStrictEqual } from "node:util";

import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../collections/fields/types";
import { withDecimalsByValue } from "../../domains/field-groups/decimals-by-value";

import {
  comparableDecimalsIn,
  isDecimalText,
  sameDecimal,
} from "./decimal-text";

describe("a decimal as text", () => {
  it("is digits with at most one point, as a database writes it", () => {
    for (const text of [
      "0",
      "-0",
      "1.25",
      "-3.50",
      "007",
      "12345678901234567890.5",
      // As SQLite writes a very small or very large one, and no other exponent.
      "1.2e-05",
      "-1.0e-07",
      "1.0e+22",
    ]) {
      expect(isDecimalText(text), text).toBe(true);
    }
    for (const value of [
      "",
      " 1",
      "1 ",
      "1.",
      ".5",
      "+1",
      "1e3",
      "1.2e-5",
      "1e-05",
      "12.5e-05",
      "1.2E-05",
      "1.2e05",
      "1.0e+999",
      "1,25",
      "0x10",
      "Infinity",
      "NaN",
      "--1",
      "1.2.3",
      "1\n",
      1.25,
      null,
    ]) {
      expect(isDecimalText(value), String(value)).toBe(false);
    }
  });

  it("is the same number however it is written, and another by its last digit", () => {
    for (const [a, b] of [
      ["1.25", 1.25],
      ["1.250000", "1.25"],
      ["01.25", "1.250"],
      ["-0", "0"],
      ["0.000", 0],
      ["0.0000001", 1e-7],
      ["1.2e-05", 0.000012],
      ["-1.2e-05", "-0.0000120"],
      ["1.0e+22", "10000000000000000000000"],
      ["1000000000000000000000000", 1e24],
    ] as const) {
      expect(sameDecimal(a, b), `${a} and ${b}`).toBe(true);
    }
    expect(Number("1234567890123456.123456")).toBe(
      Number("1234567890123456.123457")
    );
    expect(
      sameDecimal("1234567890123456.123456", "1234567890123456.123457")
    ).toBe(false);
    expect(sameDecimal("1.25", "-1.25")).toBe(false);
    for (const value of ["", "heavy", null, undefined, NaN]) {
      expect(sameDecimal(value, value)).toBe(false);
    }
  });

  it("is compared in one form for its number, however it is spelled, at a decimal field only", () => {
    const fields = [
      { name: "big", type: "number", dbType: "decimal" },
      {
        name: "rate",
        type: "group",
        fields: [{ name: "value", type: "number", dbType: "decimal" }],
      },
      { name: "data", type: "json" },
    ];
    const one = (big: unknown) => comparableDecimalsIn({ big }, fields).big;
    // No JavaScript number holds it, so its text, in one spelling.
    const long = "1234567890123456.1234";
    for (const spelled of [long, `0${long}`, `${long}0`, `00${long}000`]) {
      expect(one(spelled), spelled).toBe(long);
    }
    expect(one("-01234567890123456.12340")).toBe(`-${long}`);
    expect(one("1234567890123456.1235")).not.toBe(long);
    // A number holds it: that number, from text or a number alike.
    for (const [spelled, number] of [
      ["5.000", 5],
      [5, 5],
      ["0.000012", 0.000012],
      ["1.2e-05", 0.000012],
      ["1234567890123456.0000", 1234567890123456],
    ] as const) {
      expect(one(spelled), String(spelled)).toBe(number);
    }
    // Zero has no sign.
    expect(Object.is(one("-0"), 0)).toBe(true);
    expect(Object.is(one(-0), 0)).toBe(true);
    // In a group too; and a JSON field's values keep their types.
    expect(
      comparableDecimalsIn(
        { rate: { value: `0${long}` }, data: { v: "1" } },
        fields
      )
    ).toEqual({ rate: { value: long }, data: { v: "1" } });
  });

  it("is one value to a shared-content comparison and to a promotion's, at any depth", () => {
    const fields = [
      {
        name: "rate",
        type: "group",
        fields: [
          { name: "value", type: "number", dbType: "decimal" },
          {
            name: "steps",
            type: "repeater",
            fields: [{ name: "at", type: "number", dbType: "decimal" }],
          },
        ],
      },
    ];
    const shared = withDecimalsByValue(
      new Map(),
      fields as unknown as FieldConfig[],
      new Map(),
      "sqlite"
    ).get("rate");
    expect(shared).toBeDefined();
    const doc = (value: unknown, at: unknown) => ({
      rate: { value, steps: [{ at }] },
    });
    const long = "1234567890123456.1234";
    const pairs: Array<[unknown, unknown, unknown, unknown]> = [
      ["5.000", "1.50", 5, 1.5],
      [`0${long}`, `${long}0`, long, long],
      [long, "1", "1234567890123456.1235", "1.0"],
      ["5", "2", "5.001", "2"],
    ];
    for (const [a, aAt, b, bAt] of pairs) {
      const one = doc(a, aAt);
      const other = doc(b, bAt);
      const bySharedView = isDeepStrictEqual(
        shared?.(one.rate),
        shared?.(other.rate)
      );
      const byPromotion = isDeepStrictEqual(
        comparableDecimalsIn(one, fields),
        comparableDecimalsIn(other, fields)
      );
      expect(bySharedView, `${String(a)} / ${String(b)}`).toBe(byPromotion);
    }
    // The first two pairs are one value, the last two are not.
    expect(
      isDeepStrictEqual(
        comparableDecimalsIn(doc("5.000", "1.50"), fields),
        comparableDecimalsIn(doc(5, 1.5), fields)
      )
    ).toBe(true);
    expect(
      isDeepStrictEqual(
        comparableDecimalsIn(doc("5", "2"), fields),
        comparableDecimalsIn(doc("5.001", "2"), fields)
      )
    ).toBe(false);
  });
});
