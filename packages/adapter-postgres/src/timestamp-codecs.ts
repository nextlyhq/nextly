/**
 * How a `timestamp` or `timestamptz` value is read back, with its year as written.
 *
 * PostgreSQL returns such a value as text: `0001-01-01 00:00:00` for a `timestamp`, and with the
 * session's offset, `0001-01-01 00:00:00+00`, for a `timestamptz`. Drizzle's node-postgres codecs
 * turn it into a Date with `new Date(text + "+0000")` and `new Date(text)`, and neither string is
 * ISO: JavaScript's legacy date parser reads its year as two digits, so a date in the years 1–99
 * comes back as 2001–2099 or 1901–1999 although it was stored as written. Every read path goes
 * through them: plain selects (`normalize`) and the JSON a relational read builds
 * (`normalizeInJson`).
 *
 * These codecs replace only those decoders, passed to `drizzle()` through its `codecs` option. The
 * text is read part by part and the year set with `setUTCFullYear`, which takes it as written. Text
 * of any other shape (`infinity`, say) is decoded as Drizzle decodes it for that column, so
 * nothing that read correctly before reads differently.
 *
 * @module timestamp-codecs
 */

import { nodePgCodecs } from "drizzle-orm/node-postgres";
import { arrayCompatNormalize } from "drizzle-orm/pg-core/codecs";

/**
 * `YYYY-MM-DD HH:MM:SS[.ffffff][±HH[:MM[:SS]]][ BC]`, the text PostgreSQL gives a `timestamp`
 * (no offset) or a `timestamptz` (the session's offset, to the second where it has seconds).
 */
const TIMESTAMP_TEXT =
  /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:([+-])(\d{2})(?::(\d{2}))?(?::(\d{2}))?)?( BC)?$/;

/**
 * The instant a timestamp's text names, with the year as written, or `null` where the text is not
 * of that shape. A value with no offset is read as UTC, as Drizzle reads a `timestamp`. A year
 * before 1 is written with ` BC`: 1 BC is year 0.
 */
function parseTimestampText(text: string): Date | null {
  const match = TIMESTAMP_TEXT.exec(text);
  if (match === null) return null;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    fraction = "",
    sign,
    offsetHours = "0",
    offsetMinutes = "0",
    offsetSeconds = "0",
    era,
  ] = match;
  const date = new Date(
    Date.UTC(
      2000,
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
      // A Date holds milliseconds; finer digits are dropped, as Drizzle's parse drops them.
      Number(fraction.padEnd(3, "0").slice(0, 3))
    )
  );
  // `Date.UTC` maps a year below 100 to 1900 onwards, so the year is set afterwards, with the
  // month and day again so a 29 February lands in the year it was written in.
  const written = Number(year);
  date.setUTCFullYear(
    era === undefined ? written : 1 - written,
    Number(month) - 1,
    Number(day)
  );
  // The text is local time at its offset; the instant is that time less the offset. Applied after
  // the year is set, so the UTC day may move across a year boundary as the offset says.
  const offset =
    (Number(offsetHours) * 3600 +
      Number(offsetMinutes) * 60 +
      Number(offsetSeconds)) *
    1000;
  return new Date(date.getTime() - (sign === "-" ? -offset : offset));
}

/** A `timestamp` (without time zone) value's text as a Date, with the year as written. */
export function timestampTextToDate(text: string): Date {
  // Not this shape: decoded as Drizzle decodes a `timestamp`, so such a value reads as before.
  return parseTimestampText(text) ?? new Date(`${text}+0000`);
}

/** A `timestamptz` value's text as a Date, with the year as written. */
export function timestamptzTextToDate(text: string): Date {
  // Not this shape: decoded as Drizzle decodes a `timestamptz`, so such a value reads as before.
  return parseTimestampText(text) ?? new Date(text);
}

const timestampsToDates = arrayCompatNormalize(timestampTextToDate);
const timestamptzsToDates = arrayCompatNormalize(timestamptzTextToDate);

/**
 * Drizzle's node-postgres codecs with `timestamp` and `timestamptz` read with the year as written,
 * for plain selects and JSON alike. Every other type is left as Drizzle defines it.
 */
export const postgresCodecs: typeof nodePgCodecs = {
  ...nodePgCodecs,
  timestamp: {
    ...nodePgCodecs.timestamp,
    normalize: timestampTextToDate,
    normalizeArray: timestampsToDates,
    normalizeInJson: timestampTextToDate,
    normalizeArrayInJson: timestampsToDates,
  },
  timestamptz: {
    ...nodePgCodecs.timestamptz,
    normalize: timestamptzTextToDate,
    normalizeArray: timestamptzsToDates,
    normalizeInJson: timestamptzTextToDate,
    normalizeArrayInJson: timestamptzsToDates,
  },
};
