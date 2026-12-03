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
 * back as it went in (`POSTGRES_EARLIEST`). `value-limits-match-the-database.integration.test.ts`
 * writes every boundary here into a real column on each database, reads it back, and holds the
 * two to each other.
 *
 * The target column is described by what the database HAS, not by the field: one field can reach
 * different columns depending on which path created its table (the Schema Builder renders a plain
 * text field on MySQL as `text`, the column descriptor as `varchar(255)`). So a caller passes the
 * live column's type as `dialectType` where it has it, and that decides over the kind's default.
 */
import {
  DEFAULT_DECIMAL_PRECISION,
  DEFAULT_DECIMAL_SCALE,
  ENUM_STORAGE_LENGTH,
  type ColumnKind,
  type SupportedDialect,
} from "../../schema/services/field-column-descriptor";

/** A column on the target database, as the import engine knows it. */
export interface TargetColumn {
  readonly dialect: SupportedDialect;
  /** The column descriptor's kind: decides which family of rules applies. */
  readonly kind: ColumnKind;
  /**
   * The type the database reports for the column (`timestamp`, `datetime(3)`, `varchar(300)`,
   * `text`), where it is known. It decides over the kind's own default wherever the two can differ.
   */
  readonly dialectType?: string;
  /** A declared width, for the text kinds that carry one. */
  readonly length?: number;
  /** A decimal column's total digits and fractional digits. */
  readonly precision?: number;
  readonly scale?: number;
}

/** How a column keeps the part of a second finer than it stores. */
export type FractionHandling = "kept" | "rounded" | "cut";

/** How a whole-number column treats a value with a fraction. */
export type WholeNumberFraction = "refused" | "rounded" | "kept";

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
      readonly precision: number;
      readonly scale: number;
    }
  | {
      readonly type: "text";
      readonly label: string;
      /** Width in characters (code points), or none. */
      readonly maxChars: number | null;
      /** Width in UTF-8 bytes, or none. */
      readonly maxBytes: number | null;
      /** Whether the NUL character (U+0000) can be stored. */
      readonly nulAllowed: boolean;
    }
  | {
      readonly type: "json";
      readonly label: string;
      /** Whether a NUL character inside any string or key can be stored. */
      readonly nulAllowed: boolean;
    }
  | { readonly type: "none" };

const NO_LIMITS: ColumnLimits = { type: "none" };

// Upper bounds are exclusive: 2^63 is exact as a JS number while 2^63 - 1 is not (it rounds up to
// 2^63), so an inclusive 64-bit bound would let 2^63 itself through.
const INT16 = { min: -(2 ** 15), below: 2 ** 15 };
const INT32 = { min: -(2 ** 31), below: 2 ** 31 };
const INT64 = { min: -(2 ** 63), below: 2 ** 63 };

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

/** MySQL `timestamp`: one second past the epoch up to the last second a signed 32-bit count reaches. */
const MYSQL_TIMESTAMP_EARLIEST = Date.parse("1970-01-01T00:00:01.000Z");
const MYSQL_TIMESTAMP_LAST_SECOND = Date.parse("2038-01-19T03:14:07.000Z");

/** MySQL `datetime`: the years 1000 to 9999. */
const MYSQL_DATETIME_EARLIEST = Date.parse("1000-01-01T00:00:00.000Z");
const MYSQL_DATETIME_LAST_SECOND = Date.parse("9999-12-31T23:59:59.000Z");

/** The byte widths of MySQL's text types. */
const MYSQL_TEXT_MAX_BYTES = 65_535;
const MYSQL_TEXT_BYTES: Readonly<Record<string, number>> = {
  tinytext: 255,
  text: MYSQL_TEXT_MAX_BYTES,
  mediumtext: 16_777_215,
  longtext: 4_294_967_295,
};

/**
 * The limits of one target column.
 *
 * Kinds that only a plugin's extension table produces and that no content field reaches (`real`,
 * `char`, `uuid`, `bytes`) have none here: their values move through the plugin's own archive
 * hook, not through the entry writes this checks.
 */
export function limitsOf(column: TargetColumn): ColumnLimits {
  switch (column.dialect) {
    case "postgresql":
      return postgresLimits(column);
    case "mysql":
      return mysqlLimits(column);
    case "sqlite":
      return sqliteLimits(column);
  }
}

/** The whole-number kinds, the type word each database names them by, and their range. */
const WHOLE_KINDS: Partial<
  Record<
    ColumnKind,
    { postgresql: string; mysql: string; range: { min: number; below: number } }
  >
> = {
  integer: { postgresql: "integer", mysql: "int", range: INT32 },
  serial: { postgresql: "integer", mysql: "int", range: INT32 },
  smallint: { postgresql: "smallint", mysql: "smallint", range: INT16 },
  bigint: { postgresql: "bigint", mysql: "bigint", range: INT64 },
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

function postgresLimits(column: TargetColumn): ColumnLimits {
  const wholeKind = WHOLE_KINDS[column.kind];
  if (wholeKind) {
    // PostgreSQL refuses "1.5" as an integer: Drizzle binds the number as its text, and the
    // integer types do not parse a fraction.
    return whole(
      `a PostgreSQL ${wholeKind.postgresql} column`,
      wholeKind.range,
      "refused"
    );
  }
  if (TEXT_KINDS.has(column.kind)) return postgresText(column);
  switch (column.kind) {
    case "timestamp":
      // Microseconds are kept, so a JS date's milliseconds always survive.
      return {
        type: "date",
        label: `a PostgreSQL ${typeName(column, "timestamp")} column`,
        earliest: POSTGRES_EARLIEST,
        latest: POSTGRES_LATEST,
        stepMs: 1,
        fraction: "kept",
      };
    case "decimal":
      return decimal(column, "numeric");
    case "json":
      // `jsonb` refuses `\u0000` anywhere in a string, a key included.
      return {
        type: "json",
        label: "a PostgreSQL jsonb column",
        nulAllowed: false,
      };
    default:
      // boolean and double hold any value Nextly writes; the rest are extension-only (above).
      return NO_LIMITS;
  }
}

function mysqlLimits(column: TargetColumn): ColumnLimits {
  const wholeKind = WHOLE_KINDS[column.kind];
  if (wholeKind) {
    // MySQL rounds a fraction written to an integer column to the nearest whole number, half
    // away from zero, and stores that: a value it keeps, but not the one given.
    return whole(
      `a MySQL ${wholeKind.mysql} column`,
      wholeKind.range,
      "rounded"
    );
  }
  if (TEXT_KINDS.has(column.kind)) return mysqlText(column);
  if (column.kind === "timestamp") return mysqlDate(column.dialectType);
  if (column.kind === "decimal") return decimal(column, "decimal");
  // boolean, double and json hold any value Nextly writes; the rest are extension-only.
  return NO_LIMITS;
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
  const live = column.dialectType?.trim().toLowerCase();
  const bounded =
    live === undefined
      ? column.kind === "shortText"
      : /^(?:varchar|character varying|bpchar|char)\b/.test(live);
  const width = bounded
    ? (widthIn(live) ?? column.length ?? (live === undefined ? 255 : null))
    : null;
  return width === null
    ? text("a PostgreSQL text column", null, null, false)
    : text(`a PostgreSQL varchar(${String(width)}) column`, width, null, false);
}

function sqliteLimits(column: TargetColumn): ColumnLimits {
  // SQLite's integer, real and text hold every value a JS number or string can carry. A date is
  // the one change: Drizzle writes it as `Math.floor(ms / 1000)`, whole seconds, cut toward the
  // earlier second. 64-bit seconds reach far past any date JS can hold, so there is no range.
  if (column.kind === "timestamp") {
    return {
      type: "date",
      label: "a SQLite date column",
      earliest: null,
      latest: null,
      stepMs: 1000,
      fraction: "cut",
    };
  }
  return NO_LIMITS;
}

/**
 * A MySQL date column: `timestamp` (what a collection's date field gets) or `datetime` (what
 * several core tables use), with the fractional digits it declares. MySQL rounds a finer value
 * to the column's precision; the adapter pins the session to UTC, so the range is in UTC.
 */
/** The two MySQL date types: the first instant each holds, and its last whole second. */
const MYSQL_DATE_RANGES = {
  timestamp: {
    earliest: MYSQL_TIMESTAMP_EARLIEST,
    lastSecond: MYSQL_TIMESTAMP_LAST_SECOND,
  },
  datetime: {
    earliest: MYSQL_DATETIME_EARLIEST,
    lastSecond: MYSQL_DATETIME_LAST_SECOND,
  },
} as const;

function mysqlDate(dialectType: string | undefined): ColumnLimits {
  const declared = /^(timestamp|datetime)(?:\((\d)\))?$/.exec(
    (dialectType ?? "timestamp").trim().toLowerCase()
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
    fraction: stepMs > 1 ? "rounded" : "kept",
  };
}

/**
 * A MySQL text column's width: characters for `varchar(n)` and `char(n)`, UTF-8 bytes for the
 * `text` family. The live type decides when it is known; otherwise the kind's own rendering.
 */
function mysqlText(column: TargetColumn): ColumnLimits {
  const live = column.dialectType?.trim().toLowerCase();
  if (live !== undefined) {
    const bytes = MYSQL_TEXT_BYTES[live];
    if (bytes !== undefined) {
      return text(`a MySQL ${live} column`, null, bytes, true);
    }
    const chars = widthIn(live);
    if (chars !== undefined) {
      return text(`a MySQL ${live} column`, chars, null, true);
    }
  }
  if (column.kind === "longText") {
    return text("a MySQL text column", null, MYSQL_TEXT_MAX_BYTES, true);
  }
  const width =
    column.kind === "enum"
      ? ENUM_STORAGE_LENGTH
      : (column.length ?? (column.kind === "fkSingle" ? 36 : 255));
  return text(`a MySQL varchar(${width}) column`, width, null, true);
}

function whole(
  label: string,
  range: { min: number; below: number },
  fraction: WholeNumberFraction
): ColumnLimits {
  return { type: "whole", label, min: range.min, below: range.below, fraction };
}

function decimal(
  column: TargetColumn,
  typeWord: "numeric" | "decimal"
): ColumnLimits {
  const declared = /\(\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(column.dialectType ?? "");
  const precision =
    column.precision ??
    (declared ? Number(declared[1]) : DEFAULT_DECIMAL_PRECISION);
  const scale =
    column.scale ?? (declared ? Number(declared[2]) : DEFAULT_DECIMAL_SCALE);
  const database = column.dialect === "postgresql" ? "PostgreSQL" : "MySQL";
  return {
    type: "decimal",
    label: `a ${database} ${typeWord}(${precision},${scale}) column`,
    precision,
    scale,
  };
}

function text(
  label: string,
  maxChars: number | null,
  maxBytes: number | null,
  nulAllowed: boolean
): ColumnLimits {
  return { type: "text", label, maxChars, maxBytes, nulAllowed };
}

/** The width a `varchar(n)` or `char(n)` type declares, if it declares one. */
function widthIn(dialectType: string | undefined): number | undefined {
  const declared = /^(?:varchar|character varying|char|bpchar)\((\d+)\)$/.exec(
    (dialectType ?? "").trim().toLowerCase()
  );
  return declared ? Number(declared[1]) : undefined;
}

/** The type word a message names, from the live type when it is known. */
function typeName(column: TargetColumn, fallback: string): string {
  return column.dialectType?.trim().toLowerCase() || fallback;
}
