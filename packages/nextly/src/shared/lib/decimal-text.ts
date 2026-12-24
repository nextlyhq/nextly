/**
 * A decimal written as text: what counts as one, and how two are compared.
 *
 * A decimal column is exact, and a field group's is read as its text so that
 * no digit is lost. Compared by their digits, never as JavaScript numbers,
 * which can't tell two long decimals apart.
 *
 * @module shared/lib/decimal-text
 */
import {
  exactNumber,
  keptByDouble,
} from "../../domains/schema/value-conversion/value-readings";
import { addressableFields } from "../addressable-fields";

/**
 * A decimal as a database writes one and a person types one, strictly: an
 * optional minus, digits, and an optional fraction. No plus, no exponent, no
 * space around it, no thousands separator, nothing empty.
 */
const WELL_FORMED_DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * SQLite keeps a decimal as a floating-point number, which it writes with an
 * exponent where it is very small or very large (`"1.2e-05"`, `"1.0e+22"`); no
 * other exponent is one.
 */
const SQLITE_EXPONENT = /^-?\d\.\d+e[+-]\d{2,3}$/;

/** Whether `value` is a decimal written as text in the strict spelling a write takes. */
export function isWellFormedDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    WELL_FORMED_DECIMAL.test(value) &&
    Number.isFinite(Number(value))
  );
}

/**
 * Whether `value` is a decimal written as text, as a read of one gives it: the strict spelling
 * (`isWellFormedDecimal`), or SQLite's with an exponent.
 */
export function isDecimalText(value: unknown): value is string {
  return (
    isWellFormedDecimal(value) ||
    (typeof value === "string" &&
      SQLITE_EXPONENT.test(value) &&
      Number.isFinite(Number(value)))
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

/**
 * How two decimals stand, exactly, by their digits: below zero where `a` is the smaller, zero where
 * they are the same number, above zero where `a` is the larger. Each is a number or a decimal's
 * text; null where either is neither. Never through a JavaScript number, which cannot tell
 * `1.0000000000000001` from `1`.
 */
export function decimalOrder(a: unknown, b: unknown): number | null {
  const one = exactValueOf(a);
  const two = exactValueOf(b);
  if (one === null || two === null) return null;
  const x = spelledParts(one);
  const y = spelledParts(two);
  if (x.sign !== y.sign) return x.sign - y.sign;
  if (x.sign === 0) return 0;
  // Of two of one sign, the one whose first digit stands higher is the larger in size; then digit
  // by digit, the shorter padded with zeros.
  const size =
    x.lead !== y.lead
      ? x.lead - y.lead
      : digitOrder(
          x.digits.padEnd(y.digits.length, "0"),
          y.digits.padEnd(x.digits.length, "0")
        );
  return x.sign * size;
}

/** Two strings of digits of one length, ordered digit by digit. */
function digitOrder(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** An exact spelling (`exactNumber`: `-125e-2`, or `0`), as its sign, its digits and where the first stands. */
function spelledParts(spelled: string): {
  sign: number;
  digits: string;
  lead: number;
} {
  if (spelled === "0") return { sign: 0, digits: "", lead: 0 };
  const negative = spelled.startsWith("-");
  const [digits = "", exponent = "0"] = spelled.replace(/^-/, "").split("e");
  return {
    sign: negative ? -1 : 1,
    digits,
    lead: digits.length + Number(exponent),
  };
}

/** A decimal's value in one spelling, or null for anything that is none. */
function exactValueOf(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? exactNumber(String(value)) : null;
  }
  return isDecimalText(value) ? exactNumber(value) : null;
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

/** A plain object, as a decoded document's values are. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** What one decimal becomes: as it is stored (`storedDecimal`), or as it is compared (`comparedDecimal`). */
type DecimalForm = (value: unknown) => unknown;

/**
 * A decimal as it is stored: its strict text turned into the number it names, only where that
 * number is exactly the text (`keptByDouble`). A longer decimal stays text, as the check takes it,
 * rather than lose a digit.
 */
function storedDecimal(value: unknown): unknown {
  return isWellFormedDecimal(value) && keptByDouble(value)
    ? Number(value)
    : value;
}

/**
 * A decimal in the one form a comparison sees for its number, however it is written: the number
 * where a JavaScript number holds it exactly, and otherwise its text in one spelling (no leading
 * zero, no trailing zero in the fraction, no sign on zero). Which of the two is decided by the
 * value, never by its spelling, so `"01234567890123456.1234"` and `"1234567890123456.1234"` are one
 * text, and `"5.000"` and `5` one number. Anything that is no decimal stays as it is.
 */
function comparedDecimal(value: unknown): unknown {
  const exact = exactValueOf(value);
  if (exact === null) return value;
  const plain = plainSpelling(exact);
  return keptByDouble(plain) ? Number(plain) : plain;
}

/** An exact spelling (`exactNumber`: `-125e-2`) written out as a plain decimal (`-1.25`). */
function plainSpelling(exact: string): string {
  const { sign, digits, lead } = spelledParts(exact);
  if (sign === 0) return "0";
  const body =
    lead <= 0
      ? `0.${"0".repeat(-lead)}${digits}`
      : lead >= digits.length
        ? `${digits}${"0".repeat(lead - digits.length)}`
        : `${digits.slice(0, lead)}.${digits.slice(lead)}`;
  return sign < 0 ? `-${body}` : body;
}

/**
 * `value`, a field's value about to be stored as JSON, with each decimal in it written as its
 * strict text turned into the number it names (`storedDecimal`): the field's own, and those in a
 * group's or a repeater's rows, at any depth. JSON holds a decimal as a number, so a text an earlier
 * release or an import left there, or a read gave a client back, is stored as the number it is on
 * the next save that writes it. Gives `value` back where nothing changes.
 */
export function decimalTextAsNumbers(
  value: unknown,
  field: FieldShape
): unknown {
  return decimalsOf(value, field, storedDecimal);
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
  return rowDecimals(document, fields, storedDecimal);
}

/**
 * A write's payload, in place, with each of its fields' decimals as `decimalTextAsNumbersIn` holds
 * them, before the field rules judge it: a decimal sent as its text ("5.000") is the number it names,
 * so the same number written either way is no change, while a field's other values, a JSON field's
 * among them, keep their types.
 */
export function holdDecimalTextAsNumbers(
  document: Record<string, unknown>,
  fields: unknown
): void {
  const held = rowDecimals(document, fields, storedDecimal);
  if (held !== document) Object.assign(document, held);
}

/**
 * `document`, one side of a comparison of documents (what live holds, what a pending change
 * holds, what a writer sent), with each of its fields' decimals in the one form a comparison sees
 * for its number (`comparedDecimal`): the document's own and those in its groups and repeaters.
 * Every side a comparison reads goes through this, so the same number is the same value on each,
 * however each spells it, while a field's other values, a JSON field's among them, keep their types.
 * A field group's instances are compared by `withDecimalsByValue`.
 */
export function comparableDecimalsIn(
  document: Record<string, unknown>,
  fields: unknown
): Record<string, unknown> {
  return rowDecimals(document, fields, comparedDecimal);
}

/**
 * `value`, held at `path` (field names through groups: `rate.value`), with its decimals as
 * `comparableDecimalsIn` gives them, by the field the path names in `fields`; as it is where the
 * path names none.
 */
export function comparableDecimalsAt(
  fields: unknown,
  path: string,
  value: unknown
): unknown {
  let level: unknown = fields;
  let field: FieldShape | undefined;
  for (const name of path.split(".")) {
    if (field !== undefined) {
      if (field.type !== "group") return value;
      level = field.fields;
    }
    field = (addressableFields(level) as FieldShape[]).find(
      each => each.name === name
    );
    if (field === undefined) return value;
  }
  return field === undefined
    ? value
    : decimalsOf(value, field, comparedDecimal);
}

/**
 * `field`'s values with each decimal in them in `form` (`decimalsOf`), or null where `field` holds
 * no decimal at any depth: the one walk that says which values of a field are decimals, for a
 * caller comparing through a view of its own form (`decimals-by-value.ts`).
 */
export function decimalViewOf(
  field: FieldShape,
  form: DecimalForm
): ((value: unknown) => unknown) | null {
  return holdsDecimal(field) ? value => decimalsOf(value, field, form) : null;
}

/** Whether `field` is a decimal, or a group or a repeater with one among its fields, at any depth (`decimalsOf`'s reach). */
function holdsDecimal(field: FieldShape): boolean {
  if (isDecimalField(field)) return true;
  if (field.type !== "group" && field.type !== "repeater") return false;
  return (addressableFields(field.fields) as FieldShape[]).some(
    own => typeof own.name === "string" && holdsDecimal(own)
  );
}

/** `value` of `field`, with each decimal in it in `form`: the field's own, and its groups' and repeaters' rows'. */
function decimalsOf(
  value: unknown,
  field: FieldShape,
  form: DecimalForm
): unknown {
  if (isDecimalField(field)) return form(value);
  if (field.type === "group" && isPlainRecord(value)) {
    return rowDecimals(value, field.fields, form);
  }
  if (field.type === "repeater" && Array.isArray(value)) {
    let changed = false;
    const rows = value.map(row => {
      if (!isPlainRecord(row)) return row;
      const next = rowDecimals(row, field.fields, form);
      changed ||= next !== row;
      return next;
    });
    return changed ? rows : value;
  }
  return value;
}

/** One group's or row's values with their decimals in `form` (`decimalsOf`). */
function rowDecimals(
  row: Record<string, unknown>,
  fields: unknown,
  form: DecimalForm
): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const field of addressableFields(fields) as FieldShape[]) {
    if (typeof field.name !== "string" || !Object.hasOwn(row, field.name)) {
      continue;
    }
    const next = decimalsOf(row[field.name], field, form);
    // `Object.is`, so a `-0` a request sent is replaced by the `0` it is compared as.
    if (Object.is(next, row[field.name])) continue;
    out ??= { ...row };
    out[field.name] = next;
  }
  return out ?? row;
}
