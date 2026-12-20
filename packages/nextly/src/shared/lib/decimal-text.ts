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

/**
 * As a database writes a decimal: digits, at most one point. SQLite keeps one
 * as a floating-point number, which it writes with an exponent where it is
 * very small or very large (`"1.2e-05"`, `"1.0e+22"`); no other exponent is one.
 */
const DECIMAL_TEXT = /^-?(\d+(\.\d+)?|\d\.\d+e[+-]\d{2,3})$/;

/** Whether `value` is a decimal written as text, as a read of one gives it. */
export function isDecimalText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DECIMAL_TEXT.test(value) &&
    Number.isFinite(Number(value))
  );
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

/** A decimal's value in one spelling, or null for anything that is none. */
function exactValueOf(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? exactNumber(String(value)) : null;
  }
  return isDecimalText(value) ? exactNumber(value) : null;
}
