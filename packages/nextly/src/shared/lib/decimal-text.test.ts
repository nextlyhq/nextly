import { describe, expect, it } from "vitest";

import { compareDecimals, isDecimalText, sameDecimal } from "./decimal-text";

describe("a decimal as text", () => {
  it("is digits with at most one point, as a database writes it", () => {
    for (const text of [
      "0",
      "-0",
      "1.25",
      "-3.50",
      "007",
      "12345678901234567890.5",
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

  it("stands below or above another by its digits", () => {
    const rising = [
      "-1000",
      "-12.5",
      "-12.49",
      "-0.001",
      "0.000",
      "0.0009",
      "0.001",
      "9.99",
      "10",
      "99",
      "100.000001",
      "1234567890123456.123456",
      "1234567890123456.123457",
      1e24,
    ];
    for (const [at, value] of rising.entries()) {
      for (const [other, than] of rising.entries()) {
        expect(
          Math.sign(compareDecimals(value, than)),
          `${value} and ${than}`
        ).toBe(Math.sign(at - other));
      }
    }
  });
});
