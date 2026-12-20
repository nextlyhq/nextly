/**
 * A decimal written as text: what counts as one, and how two are compared.
 *
 * A decimal column is exact, and a field group's is read as its text so that
 * no digit is lost. Compared by their digits, never as JavaScript numbers,
 * which can't tell two long decimals apart.
 *
 * @module shared/lib/decimal-text
 */
import { exactNumber } from "../../domains/schema/value-conversion/value-readings";

/** As a database writes a decimal: digits, at most one point, no exponent. */
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

/** Whether `value` is a decimal written as text, as a read of one gives it. */
export function isDecimalText(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_TEXT.test(value);
}

/**
 * Whether two values of one decimal field are the same number, however each is
 * written: `1.25`, `"1.25"` and `"1.250000"` are, and so are `0` and `"-0"`.
 */
export function sameDecimal(a: unknown, b: unknown): boolean {
  const one = exactValueOf(a);
  return one !== null && one === exactValueOf(b);
}

/** A decimal in the one spelling its number has, and any other value as it is. */
export function decimalByValue(value: unknown): unknown {
  return exactValueOf(value) ?? value;
}

/**
 * Where `a` stands beside `b`: below it (negative), above it (positive) or
 * equal (0), read from their digits.
 */
export function compareDecimals(
  a: string | number,
  b: string | number
): number {
  const [one, other] = [placeOf(a), placeOf(b)];
  if (one.sign !== other.sign) return one.sign - other.sign;
  const size =
    one.point - other.point ||
    (one.digits === other.digits ? 0 : one.digits < other.digits ? -1 : 1);
  // Below zero, the longer number is the smaller; and never `-0` for equal.
  return size === 0 ? 0 : size * one.sign;
}

/** A decimal's value in one spelling, or null for anything that is none. */
function exactValueOf(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? exactNumber(String(value)) : null;
  }
  return isDecimalText(value) ? exactNumber(value) : null;
}

/**
 * A decimal as its sign, where its first digit stands before the point, and
 * its digits from there on: two of one sign and place compare as their digits
 * do, read from the left.
 */
function placeOf(value: string | number): {
  sign: -1 | 0 | 1;
  point: number;
  digits: string;
} {
  const exact = exactNumber(String(value)) ?? "0";
  if (exact === "0") return { sign: 0, point: 0, digits: "" };
  const [digits = "", exponent = "0"] = exact.replace(/^-/, "").split("e");
  return {
    sign: exact.startsWith("-") ? -1 : 1,
    point: digits.length + Number(exponent),
    digits,
  };
}
