/**
 * One value against one target column: whether the database can store it as given.
 *
 * The answer is nothing (it is stored exactly), an ERROR (the database refuses it, or keeps
 * something else in its place without saying so: a date outside the column's range, a number
 * past it, text longer than its width, a NUL PostgreSQL cannot hold), or a WARNING (it is stored
 * with less precision: milliseconds dropped, decimal places rounded). A warning names what would
 * be stored, so a plan can show the change before anything is written.
 *
 * Values arrive as an archive holds them: a date as an ISO string or a `Date`, a number as a
 * number (a decimal may also be its digits as a string), text as a string, JSON as its value. A
 * value of another shape is not this check's to judge: entry validation refuses it on every
 * database alike, as it refuses a fraction in a whole-number field.
 */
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
  | "text-nul";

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
  const stored = keptInstant(given, limits);
  const label = capitalised(limits.label);
  // Judged on what would be stored: rounding up can carry a date that was inside the range past
  // its end (MySQL rounds 2038-01-19 03:14:07.6 to 03:14:08, one second past a timestamp's last).
  const whenStored =
    stored === given ? "" : ` It would be stored as ${iso(stored)}.`;
  if (limits.earliest !== null && stored < limits.earliest) {
    return {
      severity: "error",
      rule: "date-out-of-range",
      given: iso(given),
      message: `${iso(given)} is before ${iso(limits.earliest)}, the earliest date ${limits.label} holds.${whenStored}`,
    };
  }
  if (limits.latest !== null && stored > limits.latest) {
    return {
      severity: "error",
      rule: "date-out-of-range",
      given: iso(given),
      message: `${iso(given)} is after ${iso(limits.latest)}, the latest date ${limits.label} holds.${whenStored}`,
    };
  }
  if (stored !== given) {
    const how =
      limits.fraction === "cut"
        ? "cut to the earlier one"
        : "rounded to the nearest";
    return {
      severity: "warning",
      rule: "date-precision",
      given: iso(given),
      stored: iso(stored),
      message: `${label} keeps ${stepName(limits.stepMs)}, ${how}: ${iso(given)} is stored as ${iso(stored)}.`,
    };
  }
  return null;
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

/** The instant the column keeps for `ms`, after it drops what is finer than its step. */
function keptInstant(ms: number, limits: Limits<"date">): number {
  const step = limits.stepMs;
  const base = Math.floor(ms / step) * step;
  switch (limits.fraction) {
    case "kept":
      return ms;
    case "cut":
      return base;
    case "rounded":
      // A half step or more goes up, as MySQL rounds the fraction a date literal spells: on the
      // later side of the instant, before 1970 as after it.
      return ms - base >= step / 2 ? base + step : base;
  }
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
  const range = `${String(BigInt(limits.min))} to ${String(BigInt(limits.below) - 1n)}`;
  let stored = value;
  if (!Number.isInteger(value)) {
    if (limits.fraction === "refused") {
      return {
        severity: "error",
        rule: "number-not-whole",
        given,
        message: `${capitalised(limits.label)} holds whole numbers only, and ${given} has a fraction.`,
      };
    }
    if (limits.fraction === "rounded") {
      // Half away from zero, as MySQL rounds an exact number into an integer column.
      stored = Math.sign(value) * Math.round(Math.abs(value));
    }
  }
  if (stored < limits.min || stored >= limits.below) {
    return {
      severity: "error",
      rule: "number-out-of-range",
      given,
      message: `${given} is outside ${range}, the whole numbers ${limits.label} holds.`,
    };
  }
  if (stored !== value) {
    return {
      severity: "warning",
      rule: "number-precision",
      given,
      stored: String(stored),
      message: `${capitalised(limits.label)} holds whole numbers, rounding the rest: ${given} is stored as ${String(stored)}.`,
    };
  }
  return null;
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

function checkDecimal(
  limits: Limits<"decimal">,
  value: unknown
): ValueVerdict | null {
  const written =
    typeof value === "number"
      ? Number.isFinite(value)
        ? String(value)
        : null
      : typeof value === "string"
        ? value.trim()
        : null;
  if (written === null) return null;
  const digits = decimalDigits(written);
  if (digits === null) return null;
  // Rounded as the database rounds the text Drizzle binds (the number's shortest spelling), so
  // 1.005 is 1.01 there even though the nearest binary double is a little below 1.005.
  const stored = roundedTo(digits, limits.scale);
  const wholeDigits = limits.precision - limits.scale;
  if (stored.whole.length > wholeDigits) {
    const carried =
      stored.whole.length > digits.whole.length
        ? `, once rounded to ${String(limits.scale)} decimal places`
        : "";
    return {
      severity: "error",
      rule: "number-out-of-range",
      given: written,
      message: `${written} needs ${String(stored.whole.length)} digits before the decimal point${carried}; ${limits.label} holds ${String(wholeDigits)}.`,
    };
  }
  if (stored.fraction !== digits.fraction) {
    return {
      severity: "warning",
      rule: "number-precision",
      given: written,
      stored: spelled(stored),
      message: `${capitalised(limits.label)} keeps ${String(limits.scale)} decimal places: ${written} is stored as ${spelled(stored)}.`,
    };
  }
  return null;
}

/** A decimal or exponent spelling read into digits, or `null` if it is not a number's. */
function decimalDigits(written: string): DecimalDigits | null {
  const parts = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(written);
  if (parts === null) return null;
  const whole = parts[2] ?? "";
  const fraction = parts[3] ?? "";
  if (whole === "" && fraction === "") return null;
  // Past any precision either database declares (PostgreSQL's numeric reaches 1000 digits), so a
  // larger exponent changes no answer and only costs the string it would build.
  const exponent = Math.max(-1100, Math.min(1100, Number(parts[4] ?? 0)));
  let all = whole + fraction;
  let point = whole.length + exponent;
  if (point < 0) {
    all = "0".repeat(-point) + all;
    point = 0;
  }
  if (point > all.length) all += "0".repeat(point - all.length);
  return {
    negative: parts[1] === "-",
    whole: all.slice(0, point).replace(/^0+/, ""),
    fraction: all.slice(point).replace(/0+$/, ""),
  };
}

/** `digits` rounded to `scale` places, half away from zero, as PostgreSQL and MySQL round. */
function roundedTo(digits: DecimalDigits, scale: number): DecimalDigits {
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
  if (!limits.nulAllowed && value.includes(NUL)) {
    return {
      severity: "error",
      rule: "text-nul",
      given: describedText(value),
      message: `${capitalised(limits.label)} cannot hold the NUL character (U+0000), and this text has one.`,
    };
  }
  return charWidthVerdict(limits, value) ?? byteWidthVerdict(limits, value);
}

/** Text past a width counted in characters. */
function charWidthVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  // A string has at most as many characters as UTF-16 units, so a short one needs no count.
  if (limits.maxChars === null || value.length <= limits.maxChars) return null;
  const chars = codePoints(value);
  if (chars <= limits.maxChars) return null;
  return {
    severity: "error",
    rule: "text-too-long",
    given: describedText(value),
    message: `${capitalised(limits.label)} holds ${String(limits.maxChars)} characters, and this text has ${String(chars)}.`,
  };
}

/** Text past a width counted in UTF-8 bytes. */
function byteWidthVerdict(
  limits: Limits<"text">,
  value: string
): ValueVerdict | null {
  // A UTF-16 unit is at most three UTF-8 bytes, so a short string needs no count.
  if (limits.maxBytes === null || value.length <= limits.maxBytes / 3)
    return null;
  const bytes = utf8Bytes(value);
  if (bytes <= limits.maxBytes) return null;
  return {
    severity: "error",
    rule: "text-too-long",
    given: describedText(value),
    message: `${capitalised(limits.label)} holds ${String(limits.maxBytes)} bytes, and this text is ${String(bytes)} bytes as UTF-8.`,
  };
}

function checkJson(
  limits: Limits<"json">,
  value: unknown
): ValueVerdict | null {
  if (limits.nulAllowed || !holdsNul(value)) return null;
  return {
    severity: "error",
    rule: "text-nul",
    given: "a JSON value",
    message: `${capitalised(limits.label)} cannot hold the NUL character (U+0000) in a string or a key, and this value has one.`,
  };
}

/**
 * Whether a JSON value holds a NUL anywhere: in a string, or in an object's key. A value handed
 * over as its serialized text is read first, since the escape `\u0000` spells the character there.
 */
function holdsNul(value: unknown): boolean {
  if (typeof value !== "string") return graphHoldsNul(value);
  const parsed = parsedJson(value);
  return parsed.ok ? graphHoldsNul(parsed.value) : value.includes(NUL);
}

function parsedJson(
  text: string
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** A walk over a value's strings and keys, each object once however often it is reached. */
function graphHoldsNul(root: unknown): boolean {
  const seen = new WeakSet<object>();
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const next = pending.pop();
    if (
      typeof next === "string"
        ? next.includes(NUL)
        : keysHoldNul(next, seen, pending)
    ) {
      return true;
    }
  }
  return false;
}

/** For an object not yet walked: whether a key holds a NUL. Its values are queued for the walk. */
function keysHoldNul(
  node: unknown,
  seen: WeakSet<object>,
  pending: unknown[]
): boolean {
  if (node === null || typeof node !== "object" || seen.has(node)) return false;
  seen.add(node);
  for (const [key, inner] of Object.entries(node)) {
    if (key.includes(NUL)) return true;
    pending.push(inner);
  }
  return false;
}

/** The number of characters (code points) in `value`, which is what a column width counts. */
function codePoints(value: string): number {
  let count = 0;
  for (const _char of value) count++;
  return count;
}

/**
 * The bytes `value` takes as UTF-8. A lone surrogate counts as the three bytes of U+FFFD, which
 * is what the drivers send in its place.
 */
function utf8Bytes(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function describedText(value: string): string {
  return `text of ${String(codePoints(value))} characters`;
}

function capitalised(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}
