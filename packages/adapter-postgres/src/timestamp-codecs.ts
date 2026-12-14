/**
 * How a `timestamp` (without time zone) value is read back, with its year as written.
 *
 * PostgreSQL returns such a value as text, `0001-01-01 00:00:00`. Drizzle's node-postgres codecs
 * turn it into a Date with `new Date(text + "+0000")`, and that string is not ISO: JavaScript's
 * legacy date parser reads its year as two digits, so a date in the years 1–99 comes back as
 * 2001–2099 or 1901–1999 although it was stored as written. Every read path goes through it:
 * plain selects (`normalize`) and the JSON a relational read builds (`normalizeInJson`).
 *
 * These codecs replace only those decoders, passed to `drizzle()` through its `codecs` option. The
 * text is read part by part and the year set with `setUTCFullYear`, which takes it as written. Text
 * of any other shape (`infinity`, say) is decoded as Drizzle decodes it, so nothing that read
 * correctly before reads differently.
 *
 * @module timestamp-codecs
 */

import { nodePgCodecs } from "drizzle-orm/node-postgres";
import { arrayCompatNormalize } from "drizzle-orm/pg-core/codecs";

/** `YYYY-MM-DD HH:MM:SS[.ffffff][ BC]`, the text PostgreSQL gives a `timestamp` value. */
const TIMESTAMP_TEXT =
  /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?( BC)?$/;

/**
 * The instant a `timestamp` value's text names, read as UTC, as Drizzle reads it, with the year as
 * written. A year before 1 is written with ` BC`: 1 BC is year 0.
 */
export function timestampTextToDate(text: string): Date {
  const match = TIMESTAMP_TEXT.exec(text);
  // Not this shape: decoded as Drizzle decodes it, so such a value reads as it always has.
  if (match === null) return new Date(`${text}+0000`);
  const [, year, month, day, hour, minute, second, fraction = "", era] = match;
  const written = Number(year);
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
  date.setUTCFullYear(
    era === undefined ? written : 1 - written,
    Number(month) - 1,
    Number(day)
  );
  return date;
}

const timestampToDates = arrayCompatNormalize(timestampTextToDate);

/**
 * Drizzle's node-postgres codecs with `timestamp` read by {@link timestampTextToDate}, for plain
 * selects and JSON alike. Every other type is left as Drizzle defines it.
 */
export const postgresCodecs: typeof nodePgCodecs = {
  ...nodePgCodecs,
  timestamp: {
    ...nodePgCodecs.timestamp,
    normalize: timestampTextToDate,
    normalizeArray: timestampToDates,
    normalizeInJson: timestampTextToDate,
    normalizeArrayInJson: timestampToDates,
  },
};
