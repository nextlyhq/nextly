/**
 * A decimal written as text: what counts as one, and how two are compared.
 *
 * A decimal column is exact, and a field group's is read as its text so that
 * no digit is lost. Compared by their digits, never as JavaScript numbers,
 * which can't tell two long decimals apart.
 *
 * @module shared/lib/decimal-text
 */
import { isDeepStrictEqual } from "node:util";

import {
  exactNumber,
  keptByDouble,
} from "../../domains/schema/value-conversion/value-readings";
import { addressableFields } from "../addressable-fields";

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

/**
 * A decimal as a write takes one written as text, strictly: an optional sign, digits, and an
 * optional fraction. No exponent, no space around it, no thousands separator, nothing empty: the
 * spelling a decimal column gives back and a person types.
 */
const WELL_FORMED_DECIMAL = /^[+-]?\d+(\.\d+)?$/;

/** Whether `value` is a decimal written as text in the strict spelling a write takes. */
export function isWellFormedDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    WELL_FORMED_DECIMAL.test(value) &&
    Number.isFinite(Number(value))
  );
}

/** What a field is read as here: its type, how it is stored, and what it holds. */
type FieldShape = {
  readonly name?: unknown;
  readonly type?: unknown;
  readonly dbType?: unknown;
  readonly hasMany?: unknown;
  readonly fields?: unknown;
};

/** Whether a field holds one decimal: a number field kept in an exact decimal column. */
export function isDecimalField(field: FieldShape | undefined): boolean {
  return (
    field?.type === "number" &&
    field.dbType === "decimal" &&
    field.hasMany !== true
  );
}

/**
 * Whether two copies of one stored value are the same, at any depth: a number and a decimal's
 * strict text are the same where they name exactly the same number, compared by their digits
 * (`sameDecimal`), so two long decimals one JavaScript number cannot tell apart stay two values.
 * A decimal column may hand its value back as text, a version may hold that text, and a write may
 * send either. Anything else is compared as it is: two texts are never read as numbers, so a text
 * field's value is compared character by character.
 */
export function sameWithDecimalText(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && isWellFormedDecimal(b)) return sameDecimal(a, b);
  if (typeof b === "number" && isWellFormedDecimal(a)) return sameDecimal(a, b);
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, at) => sameWithDecimalText(item, b[at]))
    );
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        key => Object.hasOwn(b, key) && sameWithDecimalText(a[key], b[key])
      )
    );
  }
  return isDeepStrictEqual(a, b);
}

/** A plain object, as a decoded document's values are. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * `value`, a field's value about to be stored as JSON, with each decimal in it written as its
 * strict text turned into the number it names: the field's own, and those in a group's or a
 * repeater's rows, at any depth. JSON holds a decimal as a number, so a text an earlier release or
 * an import left there, or a read gave a client back, is stored as the number it is on the next save
 * that writes it. Only where that number is exactly the text (`keptByDouble`): a longer decimal stays
 * text, as the check takes it, rather than lose a digit. Gives `value` back where nothing changes.
 */
export function decimalTextAsNumbers(
  value: unknown,
  field: FieldShape
): unknown {
  if (isDecimalField(field)) {
    return isWellFormedDecimal(value) && keptByDouble(value)
      ? Number(value)
      : value;
  }
  if (field.type === "group" && isPlainRecord(value)) {
    return rowDecimalsAsNumbers(value, field.fields);
  }
  if (field.type === "repeater" && Array.isArray(value)) {
    let changed = false;
    const rows = value.map(row => {
      if (!isPlainRecord(row)) return row;
      const next = rowDecimalsAsNumbers(row, field.fields);
      changed ||= next !== row;
      return next;
    });
    return changed ? rows : value;
  }
  return value;
}

/**
 * `document`, a write built from stored values, with each of its fields' decimals as
 * `decimalTextAsNumbers` stores them: the document's own and those in its groups and repeaters. A
 * version captured from a decimal column may hold the column's text, and a write restoring it holds
 * the number it names, where that is exact. A field group's instances keep their text.
 */
export function decimalTextAsNumbersIn(
  document: Record<string, unknown>,
  fields: unknown
): Record<string, unknown> {
  return rowDecimalsAsNumbers(document, fields);
}

/** One group's or row's values with their decimals as numbers (`decimalTextAsNumbers`). */
function rowDecimalsAsNumbers(
  row: Record<string, unknown>,
  fields: unknown
): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const field of addressableFields(fields) as FieldShape[]) {
    if (typeof field.name !== "string" || !Object.hasOwn(row, field.name)) {
      continue;
    }
    const next = decimalTextAsNumbers(row[field.name], field);
    if (next === row[field.name]) continue;
    out ??= { ...row };
    out[field.name] = next;
  }
  return out ?? row;
}
