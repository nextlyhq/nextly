import { describe, expect, it } from "vitest";

import { isDecimalText, sameDecimal } from "./decimal-text";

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
});
