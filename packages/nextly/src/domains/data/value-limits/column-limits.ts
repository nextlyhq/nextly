/**
 * What a column on the target database can hold, per database, as Nextly writes and reads it.
 *
 * Moving content between databases can change a value without any error: a MySQL `timestamp`
 * holds 1970 to 2038 only, SQLite keeps a date as whole seconds, and a short text column on MySQL
 * is 255 characters where the same column on SQLite has no width. These limits are what an
 * import's plan checks each value against before anything is written (`check-value.ts`).
 *
 * The limits describe the column AS NEXTLY BINDS TO IT AND READS IT BACK, not the database's
 * documented range alone: every value goes through Drizzle both ways, and that narrows some of
 * them. A PostgreSQL `timestamp` reaches 4713 BC, but a date before the year 100 does not come
 * back as it went in (`POSTGRES_EARLIEST`), and every exact decimal is read back as a JS number.
 * `value-limits-match-the-database.integration.test.ts` writes every boundary here into a real
 * column on each database, reads it back, and holds the two to each other.
 *
 * The target column is described by what the database HAS, not by the field: one field can reach
 * different columns depending on which path created its table and when. The Schema Builder renders
 * a plain text field on MySQL as `text` where the column descriptor says `varchar(255)`, and a
 * float field as `decimal(10,2)` where the descriptor says `double`. So a caller passes the live
 * column's type as `dialectType` (and its sizes and character set) where it has them, and those
 * decide over the kind's default for every family: dates, numbers and text alike.
 */
import {
  DEFAULT_DECIMAL_PRECISION,
  DEFAULT_DECIMAL_SCALE,
  ENUM_STORAGE_LENGTH,
  type ColumnKind,
  type SupportedDialect,
} from "../../schema/services/field-column-descriptor";
import { MYSQL_TEXT_BYTES } from "../../schema/value-conversion/value-readings";

import { characterSetOf, UTF8, type CharacterSet } from "./character-sets";

/** A column on the target database, as the import engine knows it. */
export interface TargetColumn {
  readonly dialect: SupportedDialect;
  /** The column descriptor's kind: which family of rules applies when the live type is unknown. */
  readonly kind: ColumnKind;
  /**
   * The type the database reports for the column (`timestamp`, `datetime(3)`, `varchar(300)`,
   * `int unsigned`, `numeric`), where it is known. It decides over the kind's own default.
   */
  readonly dialectType?: string;
  /** A declared width, for a text type that reports it apart from its name (PostgreSQL). */
  readonly length?: number;
  /** A decimal column's total digits and fractional digits, where the type does not spell them. */
  readonly precision?: number;
  readonly scale?: number;
  /** A MySQL text column's character set (`utf8mb4`, `latin1`); `utf8mb4` when not given. */
  readonly characterSet?: string;
  /**
   * Whether the MySQL session cuts fractional seconds rather than rounding them (its `sql_mode`
   * holds `TIME_TRUNCATE_FRACTIONAL`). Unknown when not given: then a date is judged both ways.
   */
  readonly truncatesFractionalSeconds?: boolean;
}

/**
 * How a column keeps the part of a second finer than it stores.
 *
 * - `rounded`: half a step goes to the later instant, as MySQL rounds a literal's fraction.
 * - `rounded-from-2000`: half a step goes away from 2000-01-01, PostgreSQL's own epoch, so a tie
 *   before 2000 goes to the earlier instant (measured on PostgreSQL 17).
 * - `rounded-or-cut`: a MySQL column whose session may do either; the stored value is reported as
 *   rounded, MySQL's default, and the range must hold the value both ways.
 */
export type FractionHandling =
  | "kept"
  | "rounded"
  | "rounded-from-2000"
  | "cut"
  | "rounded-or-cut";

/** How a whole-number column treats a value with a fraction. */
export type WholeNumberFraction = "refused" | "rounded";

/** The limits one target column has, or none that Nextly's values can reach. */
export type ColumnLimits =
  | {
      readonly type: "date";
      /** Names the column in a message: "a MySQL timestamp column". */
      readonly label: string;
      /** The earliest and latest instant the column holds, in ms since 1970, or no bound. */
      readonly earliest: number | null;
      readonly latest: number | null;
      /** The finest step the column keeps, in ms: 1000 keeps whole seconds, 1 keeps every ms. */
      readonly stepMs: number;
      readonly fraction: FractionHandling;
    }
  | {
      readonly type: "whole";
      readonly label: string;
      /** The smallest value held, and the first value past the largest (exclusive). */
      readonly min: number;
      readonly below: number;
      readonly fraction: WholeNumberFraction;
    }
  | {
      readonly type: "decimal";
      readonly label: string;
      /**
       * Total and fractional digits; `null` where the column bounds neither (SQLite, or a
       * PostgreSQL `numeric` declared without them). PostgreSQL's scale may exceed the precision
       * or be negative.
       */
      readonly precision: number | null;
      readonly scale: number | null;
      /** A MySQL `decimal ... unsigned`: no negative number. */
      readonly unsigned: boolean;
    }
  | {
      readonly type: "text";
      readonly label: string;
      /** Width in characters (code points), or none. */
      readonly maxChars: number | null;
      /** Width in bytes of `characterSet`, as `byteLengthIn` counts them, or none. */
      readonly maxBytes: number | null;
      /** Whether the NUL character (U+0000) can be stored. */
      readonly nulAllowed: boolean;
      readonly characterSet: CharacterSet;
    }
  | {
      readonly type: "json";
      readonly label: string;
      /** Whose JSON reader takes the value: each refuses its own things (`check-value.ts`). */
      readonly reader: "postgresql" | "mysql";
    }
  | { readonly type: "none" };

const NO_LIMITS: ColumnLimits = { type: "none" };

/**
 * The dates a PostgreSQL `timestamp` gives back as they were written: the years 100 to 9999.
 *
 * Past 9999, Drizzle binds `toISOString()`'s expanded year (`+010000-…`), which PostgreSQL does
 * not parse, and the year 0 it refuses. The years 1 to 99 are stored, but Drizzle reads the
 * column's text back with `new Date("0001-01-01 00:00:00+0000")`, and JavaScript reads a year
 * under 100 in that form as 1950 to 2049: such a date comes back as another one.
 */
const POSTGRES_EARLIEST = Date.parse("0100-01-01T00:00:00.000Z");
const POSTGRES_LATEST = Date.parse("9999-12-31T23:59:59.999Z");

/** The two MySQL date types: the first instant each holds, and its last whole second. */
const MYSQL_DATE_RANGES = {
  // One second past the epoch up to the last second a signed 32-bit count reaches.
  timestamp: {
    earliest: Date.parse("1970-01-01T00:00:01.000Z"),
    lastSecond: Date.parse("2038-01-19T03:14:07.000Z"),
  },
  // The years 1000 to 9999.
  datetime: {
    earliest: Date.parse("1000-01-01T00:00:00.000Z"),
    lastSecond: Date.parse("9999-12-31T23:59:59.000Z"),
  },
} as const;

/** The byte widths of MySQL's text types; `text`'s is the one the schema's value readings use. */
const MYSQL_TEXT_TYPE_BYTES: Readonly<Record<string, number>> = {
  tinytext: 255,
  text: MYSQL_TEXT_BYTES,
  mediumtext: 16_777_215,
  longtext: 4_294_967_295,
};

/** The kinds stored as text: what a text, email, select, enum or relationship-key field gets. */
const TEXT_KINDS: ReadonlySet<ColumnKind> = new Set<ColumnKind>([
  "text",
  "longText",
  "shortText",
  "varchar",
  "enum",
  "fkSingle",
]);

/** The kinds stored as numbers, whose live type can be any of the number families. */
const NUMBER_KINDS: ReadonlySet<ColumnKind> = new Set<ColumnKind>([
  "integer",
  "serial",
  "smallint",
  "bigint",
  "double",
  "decimal",
  "real",
]);

/**
 * The limits of one target column.
 *
 * Kinds that only a plugin's extension table produces and that no content field reaches (`char`,
 * `uuid`, `bytes`) have none here: their values move through the plugin's own archive hook, not
 * through the entry writes this checks.
 */
export function limitsOf(column: TargetColumn): ColumnLimits {
  if (NUMBER_KINDS.has(column.kind)) return numberLimits(column);
  if (TEXT_KINDS.has(column.kind)) return textLimits(column);
  if (column.kind === "timestamp") return dateLimits(column);
  if (column.kind === "json") return jsonLimits(column.dialect);
  // A boolean holds any value Nextly writes, on every database.
  return NO_LIMITS;
}

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

function dateLimits(column: TargetColumn): ColumnLimits {
  switch (column.dialect) {
    case "postgresql":
      return postgresDate(column);
    case "mysql":
      return mysqlDate(column);
    case "sqlite":
      // Drizzle writes a date as `Math.floor(ms / 1000)`: whole seconds, cut toward the earlier
      // second. 64-bit seconds reach far past any date JS can hold, so there is no range.
      return {
        type: "date",
        label: "a SQLite date column",
        earliest: null,
        latest: null,
        stepMs: 1000,
        fraction: "cut",
      };
  }
}

/**
 * A PostgreSQL date column. Its default precision is microseconds, so a JS date's milliseconds
 * survive; a column declared `timestamp(n)` with fewer than three digits keeps only those, rounding
 * a finer fraction away from PostgreSQL's 2000-01-01 epoch.
 */
function postgresDate(column: TargetColumn): ColumnLimits {
  const live = liveType(column);
  const declared = /^timestamp(?:tz)?\s*\((\d)\)/.exec(live ?? "");
  const digits = Math.min(Number(declared?.[1] ?? 6), 3);
  const stepMs = 10 ** (3 - digits);
  return {
    type: "date",
    label: `a PostgreSQL ${live ?? "timestamp"} column`,
    earliest: POSTGRES_EARLIEST,
    latest: POSTGRES_LATEST,
    stepMs,
    fraction: stepMs === 1 ? "kept" : "rounded-from-2000",
  };
}

/**
 * A MySQL date column: `timestamp` (what a collection's date field gets) or `datetime` (what
 * several core tables use), with the fractional digits it declares. MySQL rounds a finer value to
 * the column's precision, or cuts it where the session truncates fractions; the adapter pins the
 * session to UTC, so the range is in UTC.
 */
function mysqlDate(column: TargetColumn): ColumnLimits {
  const declared = /^(timestamp|datetime)(?:\((\d)\))?$/.exec(
    liveType(column) ?? "timestamp"
  );
  const type = declared?.[1] === "datetime" ? "datetime" : "timestamp";
  const digits = Math.min(Number(declared?.[2] ?? 0), 3);
  // Fractional digits past milliseconds keep every ms a JS date has.
  const stepMs = 10 ** (3 - digits);
  const range = MYSQL_DATE_RANGES[type];
  return {
    type: "date",
    label: `a MySQL ${digits > 0 ? `${type}(${String(digits)})` : type} column`,
    earliest: range.earliest,
    // The last second, plus the finest fraction the column keeps inside it.
    latest: range.lastSecond + (1000 - stepMs),
    stepMs,
    fraction: mysqlFraction(stepMs, column.truncatesFractionalSeconds),
  };
}

/** How a MySQL session keeps a fraction finer than the column's step, as far as it is known. */
function mysqlFraction(
  stepMs: number,
  truncates: boolean | undefined
): FractionHandling {
  if (stepMs === 1) return "kept";
  if (truncates === undefined) return "rounded-or-cut";
  return truncates ? "cut" : "rounded";
}

// ---------------------------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------------------------

/** Which number family a column is, and what it says about its size. */
type NumberFamily =
  | { type: "whole"; word: string; bits: number; unsigned: boolean }
  | {
      type: "decimal";
      precision?: number;
      scale?: number;
      unsigned: boolean;
      /** Read from the live type, so missing digits mean the database declared none. */
      fromLive: boolean;
    }
  | { type: "float" };

/** The bits each whole-number type holds, under every name PostgreSQL and MySQL report. */
const WHOLE_BITS: Readonly<Record<string, number>> = {
  tinyint: 8,
  smallint: 16,
  int2: 16,
  smallserial: 16,
  mediumint: 24,
  int: 32,
  integer: 32,
  int4: 32,
  serial: 32,
  bigint: 64,
  int8: 64,
  bigserial: 64,
};

/**
 * A number column's limits, from its live type when known and its kind otherwise: a float field
 * whose table an older version built as `decimal(10,2)` is a decimal column, an `int unsigned`
 * holds no negative number, and a `double` holds every JS number.
 */
function numberLimits(column: TargetColumn): ColumnLimits {
  const live = liveType(column);
  const family =
    (live !== undefined ? liveNumberFamily(live) : undefined) ??
    kindNumberFamily(column.kind);
  switch (family.type) {
    case "float":
      // A double holds every JS number; a 4-byte float only comes from extension tables.
      return NO_LIMITS;
    case "decimal":
      return decimalLimits(column, family);
    case "whole":
      return wholeLimits(column.dialect, family);
  }
}

function liveNumberFamily(live: string): NumberFamily | undefined {
  if (/^(?:double|float|real)\b|^float[48]$/.test(live))
    return { type: "float" };
  return liveDecimalFamily(live) ?? liveWholeFamily(live);
}

function liveDecimalFamily(live: string): NumberFamily | undefined {
  const decimal =
    /^(?:numeric|decimal)\b(?:\s*\(\s*(\d+)\s*(?:,\s*(-?\d+)\s*)?\))?((?:\s+(?:unsigned|zerofill|signed))*)$/.exec(
      live
    );
  if (decimal === null) return undefined;
  return {
    type: "decimal",
    ...(decimal[1] !== undefined
      ? { precision: Number(decimal[1]), scale: Number(decimal[2] ?? 0) }
      : {}),
    // ZEROFILL implies UNSIGNED in MySQL.
    unsigned: /\b(?:unsigned|zerofill)\b/.test(decimal[3] ?? ""),
    fromLive: true,
  };
}

function liveWholeFamily(live: string): NumberFamily | undefined {
  const whole =
    /^([a-z0-9]+)(?:\(\d+\))?((?:\s+(?:unsigned|zerofill|signed))*)$/.exec(
      live
    );
  const bits = whole?.[1] !== undefined ? WHOLE_BITS[whole[1]] : undefined;
  if (whole?.[1] !== undefined && bits !== undefined) {
    const qualifiers = whole[2] ?? "";
    return {
      type: "whole",
      word: live,
      bits,
      // ZEROFILL implies UNSIGNED in MySQL.
      unsigned: /\b(?:unsigned|zerofill)\b/.test(qualifiers),
    };
  }
  return undefined;
}

function kindNumberFamily(kind: ColumnKind): NumberFamily {
  switch (kind) {
    case "integer":
    case "serial":
      return { type: "whole", word: "integer", bits: 32, unsigned: false };
    case "smallint":
      return { type: "whole", word: "smallint", bits: 16, unsigned: false };
    case "bigint":
      return { type: "whole", word: "bigint", bits: 64, unsigned: false };
    case "decimal":
      return { type: "decimal", unsigned: false, fromLive: false };
    default:
      return { type: "float" };
  }
}

function wholeLimits(
  dialect: SupportedDialect,
  family: Extract<NumberFamily, { type: "whole" }>
): ColumnLimits {
  // SQLite's integer is 64-bit and keeps a fraction as a REAL: every JS number comes back.
  if (dialect === "sqlite") return NO_LIMITS;
  // Upper bounds are exclusive: 2^63 is exact as a JS number while 2^63 - 1 is not (it rounds up
  // to 2^63), so an inclusive 64-bit bound would let 2^63 itself through.
  const span = 2 ** family.bits;
  const min = family.unsigned ? 0 : -(span / 2);
  const below = family.unsigned ? span : span / 2;
  const word =
    dialect === "mysql" && family.word === "integer" ? "int" : family.word;
  return {
    type: "whole",
    label: `a ${dialect === "postgresql" ? "PostgreSQL" : "MySQL"} ${word} column`,
    min,
    below,
    // PostgreSQL refuses "1.5" as an integer: Drizzle binds the number as its text, and the
    // integer types do not parse a fraction. MySQL rounds it half away from zero and keeps that.
    fraction: dialect === "postgresql" ? "refused" : "rounded",
  };
}

function decimalLimits(
  column: TargetColumn,
  family: Extract<NumberFamily, { type: "decimal" }>
): ColumnLimits {
  // SQLite's NUMERIC affinity bounds no digits; what it changes is caught where every decimal's
  // is, on the way back through a JS number (`check-value.ts`).
  if (column.dialect === "sqlite")
    return unboundedDecimal("a SQLite numeric column");
  // The live type's own digits first, then the ones the database reports beside it.
  const precision = family.precision ?? column.precision;
  if (precision === undefined && family.fromLive)
    return bareDecimal(column, family.unsigned);
  // Only the descriptor speaks: its defaults.
  const scale =
    family.scale ??
    column.scale ??
    (precision === undefined ? DEFAULT_DECIMAL_SCALE : 0);
  return decimalOf(
    column,
    precision ?? DEFAULT_DECIMAL_PRECISION,
    scale,
    family.unsigned
  );
}

/**
 * A live column declared with no digits: PostgreSQL's holds any number, and MySQL reads a bare
 * `decimal` as `decimal(10,0)`.
 */
function bareDecimal(column: TargetColumn, unsigned: boolean): ColumnLimits {
  return column.dialect === "postgresql"
    ? unboundedDecimal("a PostgreSQL numeric column")
    : decimalOf(column, 10, 0, unsigned);
}

function unboundedDecimal(label: string): ColumnLimits {
  return {
    type: "decimal",
    label,
    precision: null,
    scale: null,
    unsigned: false,
  };
}

function decimalOf(
  column: TargetColumn,
  precision: number,
  scale: number,
  unsigned: boolean
): ColumnLimits {
  const typeWord =
    column.dialect === "postgresql" ? "PostgreSQL numeric" : "MySQL decimal";
  return {
    type: "decimal",
    label: `a ${typeWord}(${String(precision)},${String(scale)})${unsigned ? " unsigned" : ""} column`,
    precision,
    scale,
    unsigned,
  };
}

// ---------------------------------------------------------------------------------------------
// Text and JSON
// ---------------------------------------------------------------------------------------------

function textLimits(column: TargetColumn): ColumnLimits {
  switch (column.dialect) {
    case "postgresql":
      return postgresText(column);
    case "mysql":
      return mysqlText(column);
    case "sqlite":
      // No width, and a NUL is kept; what SQLite still changes is a string UTF-8 cannot spell.
      return text("a SQLite text column", null, null, true, UTF8);
  }
}

/**
 * A PostgreSQL text column: `varchar(n)` bounds it by characters, `text` does not, and neither
 * can hold the NUL character at all.
 *
 * The column descriptor bounds only short text there, but the Schema Builder creates an email or
 * a short text field as `varchar(n)` too, so the live type decides when it is known: PostgreSQL
 * reports it as `varchar` with the width beside it, which arrives as `length`.
 */
function postgresText(column: TargetColumn): ColumnLimits {
  const live = liveType(column);
  const bounded =
    live === undefined
      ? column.kind === "shortText"
      : /^(?:varchar|character varying|bpchar|char)\b/.test(live);
  const width = bounded
    ? (widthIn(live) ?? column.length ?? (live === undefined ? 255 : null))
    : null;
  return width === null
    ? text("a PostgreSQL text column", null, null, false, UTF8)
    : text(
        `a PostgreSQL varchar(${String(width)}) column`,
        width,
        null,
        false,
        UTF8
      );
}

/**
 * A MySQL text column's width: characters for `varchar(n)` and `char(n)`, bytes of its character
 * set for the `text` family. The live type decides when it is known; otherwise the kind's own
 * rendering.
 */
function mysqlText(column: TargetColumn): ColumnLimits {
  const charset = characterSetOf(column.characterSet);
  const inSet = charset === UTF8 ? "" : ` (${charset.name})`;
  const live = liveType(column);
  if (live !== undefined) {
    const bytes = MYSQL_TEXT_TYPE_BYTES[live];
    if (bytes !== undefined) {
      return text(`a MySQL ${live} column${inSet}`, null, bytes, true, charset);
    }
    const chars = widthIn(live);
    if (chars !== undefined) {
      return text(`a MySQL ${live} column${inSet}`, chars, null, true, charset);
    }
  }
  if (column.kind === "longText") {
    return text(
      `a MySQL text column${inSet}`,
      null,
      MYSQL_TEXT_BYTES,
      true,
      charset
    );
  }
  const width =
    column.kind === "enum"
      ? ENUM_STORAGE_LENGTH
      : (column.length ?? (column.kind === "fkSingle" ? 36 : 255));
  return text(
    `a MySQL varchar(${String(width)}) column${inSet}`,
    width,
    null,
    true,
    charset
  );
}

/**
 * A JSON column. PostgreSQL's `jsonb` and MySQL's `json` each read the value with a parser of
 * their own, which refuses things JavaScript's does not; `check-value.ts` asks each one's question.
 * SQLite keeps the text as given: the value is serialized before it is written, and serializing
 * spells a lone surrogate as an ASCII escape that reads back whole.
 */
function jsonLimits(dialect: SupportedDialect): ColumnLimits {
  switch (dialect) {
    case "postgresql":
      return {
        type: "json",
        label: "a PostgreSQL jsonb column",
        reader: "postgresql",
      };
    case "mysql":
      return { type: "json", label: "a MySQL json column", reader: "mysql" };
    case "sqlite":
      return NO_LIMITS;
  }
}

function text(
  label: string,
  maxChars: number | null,
  maxBytes: number | null,
  nulAllowed: boolean,
  characterSet: CharacterSet
): ColumnLimits {
  return { type: "text", label, maxChars, maxBytes, nulAllowed, characterSet };
}

/** The width a `varchar(n)` or `char(n)` type declares, if it declares one. */
function widthIn(dialectType: string | undefined): number | undefined {
  const declared = /^(?:varchar|character varying|char|bpchar)\((\d+)\)$/.exec(
    dialectType ?? ""
  );
  return declared ? Number(declared[1]) : undefined;
}

/** The live type, trimmed and in lower case, or `undefined` when it is not known. */
function liveType(column: TargetColumn): string | undefined {
  const live = column.dialectType?.trim().toLowerCase();
  return live === "" ? undefined : live;
}
