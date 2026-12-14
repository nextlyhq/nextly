/**
 * One value against one target column: whether the database can store it as given.
 *
 * The answer is nothing (it is stored exactly), an ERROR (the database refuses it, or keeps
 * something else in its place without saying so: a date outside the column's range, a number
 * past it, text longer than its width or outside its character set, a NUL PostgreSQL cannot
 * hold), or a WARNING (it is stored with less precision: milliseconds dropped, decimal places
 * rounded, digits a JS number cannot carry). A warning names what would be stored, so a plan can
 * show the change before anything is written.
 *
 * Values arrive as an archive holds them: a date as an ISO string or a `Date`, a number as a
 * number (a decimal may also be its digits as a string), text as a string, and a JSON field's
 * value as that value (an object, a list, a string), never as its serialized text. A value of
 * another shape is not this check's to judge: entry validation refuses it on every database
 * alike, as it refuses a fraction in a whole-number field.
 */
import { isWellFormed } from "../../../plugins/security/well-formed";
import {
  byteLengthIn,
  characterLength,
  keptByDouble,
  readsAsPostgresJson,
} from "../../schema/value-conversion/value-readings";

import { UTF8 } from "./character-sets";
import {
  limitsOf,
  type ColumnLimits,
  type TargetColumn,
} from "./column-limits";

/** Which rule a value broke. */
export type ValueLimitRule =
  | "date-out-of-range"
  | "date-precision"
  | "number-out-of-range"
  | "number-not-whole"
  | "number-precision"
  | "text-too-long"
  | "text-nul"
  | "text-unpaired-surrogate"
  | "text-charset"
  | "json-refused"
  | "json-too-deep";

export interface ValueVerdict {
  readonly severity: "error" | "warning";
  readonly rule: ValueLimitRule;
  /** The value as given, as a plan shows it. Text is described by its size, not repeated. */
  readonly given: string;
  /** For a warning, what the database would store instead. */
  readonly stored?: string;
  /** A sentence a person can act on, naming the column and its limit. */
  readonly message: string;
}

type Limits<T extends ColumnLimits["type"]> = Extract<
  ColumnLimits,
  { type: T }
>;

/** Whether `column` stores `value` as given; `null` when it does, or when there is no value. */
export function checkValue(
  column: TargetColumn,
  value: unknown
): ValueVerdict | null {
  if (value === null || value === undefined) return null;
  const limits = limitsOf(column);
  switch (limits.type) {
    case "date":
      return checkDate(limits, value);
    case "whole":
      return checkWhole(limits, value);
    case "decimal":
      return checkDecimal(limits, value);
    case "text":
      return checkText(limits, value);
    case "json":
      return checkJson(limits, value);
    case "none":
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

function checkDate(
  limits: Limits<"date">,
  value: unknown
): ValueVerdict | null {
  const given = instantOf(value);
  if (given === null) return null;
  // Judged on what would be stored: rounding up can carry a date that was inside the range past
  // its end (MySQL rounds 2038-01-19 03:14:07.6 to 03:14:08, one second past a timestamp's last),
  // and where the session may cut instead, both outcomes must fit.
  const outcomes = storedInstants(given, limits);
  const tooEarly = outcomes.find(
    stored => limits.earliest !== null && stored < limits.earliest
  );
  if (tooEarly !== undefined && limits.earliest !== null) {
    return {
      severity: "error",
      rule: "date-out-of-range",
      given: iso(given),
      message: `${iso(given)} is before ${iso(limits.earliest)}, the earliest date ${limits.label} holds.${storedAs(given, tooEarly)}`,
    };
  }
  const tooLate = outcomes.find(
    stored => limits.latest !== null && stored > limits.latest
  );
  if (tooLate !== undefined && limits.latest !== null) {
    return {
      severity: "error",
      rule: "date-out-of-range",
      given: iso(given),
      message: `${iso(given)} is after ${iso(limits.latest)}, the latest date ${limits.label} holds.${storedAs(given, tooLate)}`,
    };
  }
  const stored = outcomes[0] ?? given;
  if (stored === given) return null;
  return {
    severity: "warning",
    rule: "date-precision",
    given: iso(given),
    stored: iso(stored),
    message: `${capitalised(limits.label)} keeps ${stepName(limits.stepMs)}, ${FRACTION_WORDS[limits.fraction]}: ${iso(given)} is stored as ${iso(stored)}.`,
  };
}

const FRACTION_WORDS: Record<Limits<"date">["fraction"], string> = {
  kept: "kept whole",
  cut: "cut to the earlier one",
  rounded: "rounded to the nearest",
  "rounded-from-2000": "rounded to the nearest",
  "rounded-or-cut":
    "rounded to the nearest (or cut, where the server truncates fractions)",
};

function storedAs(given: number, stored: number): string {
  return stored === given ? "" : ` It would be stored as ${iso(stored)}.`;
}

/** The instant a date value names, in ms since 1970, or `null` if it names none. */
function instantOf(value: unknown): number | null {
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "string"
        ? Date.parse(value)
        : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The instants the column may keep for `ms`, the one to report first: one, unless the column may
 * either round or cut.
 */
function storedInstants(ms: number, limits: Limits<"date">): number[] {
  const step = limits.stepMs;
  const cut = Math.floor(ms / step) * step;
  // A half step or more goes up, as MySQL rounds the fraction a date literal spells: on the later
  // side of the instant, before 1970 as after it.
  const rounded = ms - cut >= step / 2 ? cut + step : cut;
  switch (limits.fraction) {
    case "kept":
      return [ms];
    case "cut":
      return [cut];
    case "rounded":
      return [rounded];
    case "rounded-from-2000":
      return [roundedFrom2000(ms, step)];
    case "rounded-or-cut":
      return [rounded, cut];
  }
}

/** PostgreSQL's epoch, which its timestamps count from and round a tie away from. */
const POSTGRES_EPOCH = Date.parse("2000-01-01T00:00:00.000Z");

/** `ms` to the nearest `step`, a tie going away from 2000-01-01, as PostgreSQL rounds. */
function roundedFrom2000(ms: number, step: number): number {
  const since = ms - POSTGRES_EPOCH;
  const magnitude = Math.floor((Math.abs(since) + step / 2) / step) * step;
  return POSTGRES_EPOCH + Math.sign(since) * magnitude;
}

function stepName(stepMs: number): string {
  if (stepMs === 1000) return "whole seconds";
  if (stepMs === 100) return "tenths of a second";
  if (stepMs === 10) return "hundredths of a second";
  return `steps of ${String(stepMs)} ms`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------------------------
// Whole numbers
// ---------------------------------------------------------------------------------------------

function checkWhole(
  limits: Limits<"whole">,
  value: unknown
): ValueVerdict | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const given = String(value);
  const label = capitalised(limits.label);
  if (!Number.isInteger(value) && limits.fraction === "refused") {
    return {
      severity: "error",
      rule: "number-not-whole",
      given,
      message: `${label} holds whole numbers only, and ${given} has a fraction.`,
    };
  }
  // Half away from zero, as MySQL rounds an exact number into an integer column.
  const stored = Number.isInteger(value)
    ? value
    : Math.sign(value) * Math.round(Math.abs(value));
  if (stored < limits.min || stored >= limits.below) {
    const range = `${String(BigInt(limits.min))} to ${String(BigInt(limits.below) - 1n)}`;
    return {
      severity: "error",
      rule: "number-out-of-range",
      given,
      message: `${given} is outside ${range}, the whole numbers ${limits.label} holds.`,
    };
  }
  if (stored === value) return null;
  return {
    severity: "warning",
    rule: "number-precision",
    given,
    stored: String(stored),
    message: `${label} holds whole numbers, rounding the rest: ${given} is stored as ${String(stored)}.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Exact decimals
// ---------------------------------------------------------------------------------------------

/** A decimal as its digits: the whole part without leading zeros, the fraction without trailing ones. */
interface DecimalDigits {
  readonly negative: boolean;
  readonly whole: string;
  readonly fraction: string;
}

/**
 * Past any number of digits a column declares (PostgreSQL's numeric reaches 1000), so bounding
 * the decimal point's position here changes no verdict; it only saves building a string of
 * millions of zeros for a spelling like `1e-99999999`.
 */
const POINT_BOUND = 2000;

function checkDecimal(
  limits: Limits<"decimal">,
  value: unknown
): ValueVerdict | null {
  const written = decimalSpelling(value);
  const digits = written === null ? null : decimalDigits(written);
  if (written === null || digits === null) return null;
  // Rounded as the database rounds the text Drizzle binds (the number's shortest spelling), so
  // 1.005 is 1.01 there even though the nearest binary double is a little below 1.005.
  const stored =
    limits.scale === null ? digits : roundedTo(digits, limits.scale);
  return (
    digitsOverflow(limits, written, digits, stored) ??
    readBackVerdict(limits, written, digits, stored)
  );
}

/**
 * Every decimal column is read back in number mode, so what comes back is the nearest JS number:
 * a value with more digits than a double carries comes back as another one.
 */
function readBackVerdict(
  limits: Limits<"decimal">,
  written: string,
  digits: DecimalDigits,
  stored: DecimalDigits
): ValueVerdict | null {
  const text = spelled(stored);
  const asNumber = Number(text);
  if (!Number.isFinite(asNumber)) {
    return {
      severity: "error",
      rule: "number-out-of-range",
      given: written,
      message: `${written} is past the largest number Nextly reads back from ${limits.label}.`,
    };
  }
  // Whether the stored digits survive a double is the schema's value readings' question too
  // (`keptByDouble`), answered once.
  const kept = keptByDouble(text);
  if (kept && sameDecimal(stored, digits)) return null;
  const label = capitalised(limits.label);
  if (kept) {
    return {
      severity: "warning",
      rule: "number-precision",
      given: written,
      stored: text,
      message: `${label} keeps ${keptPlaces(limits.scale)}: ${written} is stored as ${text}.`,
    };
  }
  const readBack = spelled(decimalDigits(String(asNumber)) ?? stored);
  return {
    severity: "warning",
    rule: "number-precision",
    given: written,
    stored: readBack,
    message: `${label} is read back as a JS number, which keeps about 15 significant digits: ${written} comes back as ${readBack}.`,
  };
}

/** A decimal value's spelling: a number's shortest one, or the digits a string gives. */
function decimalSpelling(value: unknown): string | null {
  if (typeof value === "number")
    return Number.isFinite(value) ? String(value) : null;
  return typeof value === "string" ? value.trim() : null;
}

/** The error for more whole digits than the column declares, once rounded to its scale. */
function digitsOverflow(
  limits: Limits<"decimal">,
  written: string,
  digits: DecimalDigits,
  stored: DecimalDigits
): ValueVerdict | null {
  const label = limits.label;
  if (limits.unsigned && stored.negative && !isZero(stored)) {
    return {
      severity: "error",
      rule: "number-out-of-range",
      given: written,
      message: `${written} is negative, and ${label} holds no negative number.`,
    };
  }
  if (limits.precision === null || limits.scale === null) return null;
  // The column holds numbers under 10^(precision - scale), which PostgreSQL lets go below 1 when
  // the scale exceeds the precision: `numeric(3,5)` holds up to 0.00999.
  const wholeDigits = limits.precision - limits.scale;
  if (fitsUnder(stored, wholeDigits)) return null;
  if (wholeDigits <= 0) {
    return {
      severity: "error",
      rule: "number-out-of-range",
      given: written,
      message: `${capitalised(label)} holds numbers under ${spelledPower(wholeDigits)}, and ${written} is not.`,
    };
  }
  const carried =
    stored.whole.length > digits.whole.length
      ? `, once rounded to ${keptPlaces(limits.scale)}`
      : "";
  return {
    severity: "error",
    rule: "number-out-of-range",
    given: written,
    message: `${written} needs ${String(stored.whole.length)} digits before the decimal point${carried}; ${label} holds ${String(wholeDigits)}.`,
  };
}

/** What a scale keeps, in words: "2 decimal places", or "multiples of 1000" for a negative one. */
function keptPlaces(scale: number | null): string {
  if (scale === null || scale >= 0)
    return `${String(scale ?? 0)} decimal places`;
  return `multiples of ${spelledPower(-scale)}`;
}

/** Whether `digits` is under 10^`power` in size. */
function fitsUnder(digits: DecimalDigits, power: number): boolean {
  if (digits.whole !== "") return digits.whole.length <= power;
  if (digits.fraction === "") return true;
  // Under 1: each zero leading the fraction is one more power of ten below it.
  const leadingZeros =
    digits.fraction.length - digits.fraction.replace(/^0+/, "").length;
  return -leadingZeros <= power;
}

/** 10^`power` written out: `100`, `1`, `0.01`. */
function spelledPower(power: number): string {
  return power >= 0 ? `1${"0".repeat(power)}` : `0.${"0".repeat(-power - 1)}1`;
}

function isZero(digits: DecimalDigits): boolean {
  return digits.whole === "" && digits.fraction === "";
}
/** A decimal or exponent spelling read into digits, or `null` if it is not a number's. */
function decimalDigits(written: string): DecimalDigits | null {
  const parts = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(written);
  if (parts === null) return null;
  const whole = parts[2] ?? "";
  const fraction = parts[3] ?? "";
  if (whole === "" && fraction === "") return null;
  const negative = parts[1] === "-";
  const all = whole + fraction;
  const first = all.search(/[1-9]/);
  if (first === -1) return { negative, whole: "", fraction: "" };
  const significant = all.slice(first).replace(/0+$/, "");
  // Where the decimal point sits, counted from the first significant digit: the coefficient and
  // the exponent are combined before the bound, so `1` followed by 1200 zeros and `e-1200` is 1.
  const unbounded = whole.length - first + Number(parts[4] ?? 0);
  const point = Math.max(-POINT_BOUND, Math.min(POINT_BOUND, unbounded));
  return placed(negative, significant, point);
}

/** Significant digits with the decimal point `point` places after the first of them. */
function placed(
  negative: boolean,
  significant: string,
  point: number
): DecimalDigits {
  if (point <= 0) {
    return { negative, whole: "", fraction: "0".repeat(-point) + significant };
  }
  if (point >= significant.length) {
    return {
      negative,
      whole: significant + "0".repeat(point - significant.length),
      fraction: "",
    };
  }
  return {
    negative,
    whole: significant.slice(0, point),
    fraction: significant.slice(point),
  };
}

/**
 * `digits` rounded to `scale` places, half away from zero, as PostgreSQL and MySQL round. A
 * negative scale (PostgreSQL) rounds to that power of ten: `numeric(2,-3)` keeps 12345 as 12000.
 */
function roundedTo(digits: DecimalDigits, scale: number): DecimalDigits {
  if (scale < 0) {
    // Moved `-scale` places left, rounded to a whole number, and moved back.
    const moved =
      decimalDigits(`${spelled(digits)}e${String(scale)}`) ?? digits;
    const whole = roundedTo(moved, 0);
    return decimalDigits(`${spelled(whole)}e${String(-scale)}`) ?? whole;
  }
  if (digits.fraction.length <= scale) return digits;
  const kept = (digits.whole + digits.fraction.slice(0, scale)).padStart(
    scale + 1,
    "0"
  );
  const next = digits.fraction.charAt(scale);
  const all = next >= "5" ? incremented(kept) : kept;
  const point = all.length - scale;
  return {
    negative: digits.negative,
    whole: all.slice(0, point).replace(/^0+/, ""),
    fraction: all.slice(point).replace(/0+$/, ""),
  };
}

/** A string of decimal digits plus one. */
function incremented(all: string): string {
  const out = all.split("");
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] !== "9") {
      out[i] = String(Number(out[i]) + 1);
      return out.join("");
    }
    out[i] = "0";
  }
  return `1${out.join("")}`;
}

function sameDecimal(a: DecimalDigits, b: DecimalDigits): boolean {
  return spelled(a) === spelled(b);
}

function spelled(digits: DecimalDigits): string {
  const zero = digits.whole === "" && digits.fraction === "";
  const sign = digits.negative && !zero ? "-" : "";
  const fraction = digits.fraction === "" ? "" : `.${digits.fraction}`;
  return `${sign}${digits.whole === "" ? "0" : digits.whole}${fraction}`;
}

// ---------------------------------------------------------------------------------------------
// Text and JSON
// ---------------------------------------------------------------------------------------------

const NUL = "\u0000";

function checkText(
  limits: Limits<"text">,
  value: unknown
): ValueVerdict | null {
  if (typeof value !== "string") return null;
  return (
    nulVerdict(limits, value) ??
    surrogateVerdict(limits, value) ??
    characterSetVerdict(limits, value) ??
    charWidthVerdict(limits, value) ??
    byteWidthVerdict(limits, value)
  );
}

function nulVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  if (limits.nulAllowed || !value.includes(NUL)) return null;
  return {
    severity: "error",
    rule: "text-nul",
    given: describedText(value),
    message: `${capitalised(limits.label)} cannot hold the NUL character (U+0000), and this text has one.`,
  };
}

/**
 * Text holding half a surrogate pair standing alone (U+D800 to U+DFFF), which JSON can carry as an
 * escape. No database stores it: the drivers encode text for the wire, where it has no spelling,
 * and send U+FFFD in its place.
 */
function surrogateVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  if (isWellFormed(value)) return null;
  return {
    severity: "error",
    rule: "text-unpaired-surrogate",
    given: describedText(value),
    message: `${capitalised(limits.label)} cannot hold half a surrogate pair standing alone, and this text has one; it would be stored with U+FFFD in its place.`,
  };
}

/** Text with a character the column's character set does not have. */
function characterSetVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  const charset = limits.characterSet;
  if (charset === UTF8) return null;
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    if (charset.has(point)) continue;
    const named = `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;
    return {
      severity: "error",
      rule: "text-charset",
      given: describedText(value),
      message: charset.known
        ? `${capitalised(limits.label)} has no character ${named}, and this text holds it.`
        : `Nextly cannot tell whether ${limits.label} holds ${named}, which this text holds: it knows only that the column keeps ASCII.`,
    };
  }
  return null;
}

/** Text past a width counted in characters. */
function charWidthVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  // A string has at most as many characters as UTF-16 units, so a short one needs no count.
  if (limits.maxChars === null || value.length <= limits.maxChars) return null;
  const chars = characterLength(value);
  if (chars <= limits.maxChars) return null;
  return {
    severity: "error",
    rule: "text-too-long",
    given: describedText(value),
    message: `${capitalised(limits.label)} holds ${String(limits.maxChars)} characters, and this text has ${String(chars)}.`,
  };
}

/** Text past a width counted in bytes of the column's character set. */
function byteWidthVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  // No character set spends more than four bytes on one UTF-16 unit, so a short string needs no count.
  if (limits.maxBytes === null || value.length * 4 <= limits.maxBytes)
    return null;
  // A set Nextly does not know has let only ASCII through to here (`characterSetVerdict`), which
  // every MySQL set stores in one byte a character, as `ascii` itself does.
  const bytes = byteLengthIn(
    value,
    limits.characterSet.known ? limits.characterSet.name : "ascii"
  );
  if (bytes <= limits.maxBytes) return null;
  return {
    severity: "error",
    rule: "text-too-long",
    given: describedText(value),
    message: `${capitalised(limits.label)} holds ${String(limits.maxBytes)} bytes, and this text is ${String(bytes)} bytes as ${limits.characterSet === UTF8 ? "UTF-8" : limits.characterSet.name}.`,
  };
}

/** The most arrays and objects MySQL nests in one JSON document (`JSON_DOCUMENT_MAX_DEPTH`). */
const MYSQL_JSON_MAX_DEPTH = 100;

function checkJson(
  limits: Limits<"json">,
  value: unknown
): ValueVerdict | null {
  return limits.reader === "postgresql"
    ? postgresJsonVerdict(limits, value)
    : mysqlJsonVerdict(limits, value);
}

/**
 * Whether PostgreSQL's `jsonb` reads the value, asked of the one judgement the schema's value
 * readings make of it (`readsAsPostgresJson`), on the text Drizzle sends: `JSON.stringify`'s, which
 * spells a NUL and a lone surrogate as the escapes `jsonb` refuses.
 */
function postgresJsonVerdict(
  limits: Limits<"json">,
  value: unknown
): ValueVerdict | null {
  const text = serialized(value);
  if (text === null || readsAsPostgresJson(text)) return null;
  return {
    severity: "error",
    rule: "json-refused",
    given: "a JSON value",
    message: `${capitalised(limits.label)} does not read this value: jsonb refuses a NUL or half a surrogate pair in a string or a key, and a number with more digits than its numeric holds.`,
  };
}

/** A value's JSON text, or `null` when it has none (a value no write could send either). */
function serialized(value: unknown): string | null {
  try {
    const text = JSON.stringify(value) as string | undefined;
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

/**
 * MySQL's `json` refuses a document nested more than 100 arrays or objects deep, and a string or
 * key holding half a surrogate pair. A NUL it keeps.
 */
function mysqlJsonVerdict(
  limits: Limits<"json">,
  value: unknown
): ValueVerdict | null {
  const found = mysqlJsonRefusal(value);
  if (found === null) return null;
  const label = capitalised(limits.label);
  return found === "too-deep"
    ? {
        severity: "error",
        rule: "json-too-deep",
        given: "a JSON value",
        message: `${label} holds JSON nested at most ${String(MYSQL_JSON_MAX_DEPTH)} arrays or objects deep, and this value is nested deeper.`,
      }
    : {
        severity: "error",
        rule: "text-unpaired-surrogate",
        given: "a JSON value",
        message: `${label} cannot hold half a surrogate pair standing alone in a string or a key, and this value has one.`,
      };
}

/**
 * The first thing MySQL's JSON reader would refuse in a value, walking it with each node's depth.
 * The walk stops one level past the limit, so even a value that refers to itself ends.
 */
function mysqlJsonRefusal(root: unknown): "too-deep" | "surrogate" | null {
  const pending: JsonNode[] = [{ node: root, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const refused = nodeRefusal(next, pending);
    if (refused !== null) return refused;
  }
  return null;
}

/** A node of a JSON value, and how many arrays or objects hold it. */
interface JsonNode {
  node: unknown;
  depth: number;
}

/** What MySQL refuses in one node itself; an array or object's members are queued, one level down. */
function nodeRefusal(
  { node, depth }: JsonNode,
  pending: JsonNode[]
): "too-deep" | "surrogate" | null {
  if (typeof node === "string") return isWellFormed(node) ? null : "surrogate";
  if (node === null || typeof node !== "object") return null;
  if (depth + 1 > MYSQL_JSON_MAX_DEPTH) return "too-deep";
  const members = Object.entries(node);
  for (const [, inner] of members)
    pending.push({ node: inner, depth: depth + 1 });
  return members.every(([key]) => isWellFormed(key)) ? null : "surrogate";
}

function describedText(value: string): string {
  return `text of ${String(characterLength(value))} characters`;
}

function capitalised(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}
