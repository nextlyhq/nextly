/**
 * Whether a value about to be written is the value already stored, compared
 * as the column it goes to holds it.
 *
 * @module shared/lib/same-stored-value
 */
import { canonicalJson } from "./canonical-json";

/**
 * How a column holds its value, which decides what counts as the same value:
 *
 * - `text`: verbatim. A text column keeps the string as written, so two
 *   strings that differ are two values, whatever they look like: one that
 *   reads as a date or as JSON is still text.
 * - `date`: the moment. A date column hands back a Date, or text on some
 *   dialects, and a caller may send the same day as a calendar day or a full
 *   instant.
 * - `json`: the value, as decoded: types kept, so the number `1` and the
 *   string `"1"` are two values, and object keys in another order are the
 *   same value. Both sides arrive decoded; a dialect that hands a JSON
 *   column back as its text is decoded where it is read
 *   (`decodedJsonColumn`), never here, since a string is also a JSON value.
 * - `flag`: true or false. SQLite stores a flag as 0 or 1.
 * - `number`: the number. A decimal column may hand back its value as text.
 */
export type StoredAs = "text" | "date" | "json" | "flag" | "number";

/**
 * Whether `stored`, as the dialect handed it back, and `next`, as it is about
 * to be written, are the same value in a column that holds `storedAs`. Only
 * for deciding whether a field moved; nothing compared is kept. A value left
 * empty (`null` or `undefined`) is the same as another left empty.
 */
export function sameStoredValue(
  stored: unknown,
  next: unknown,
  storedAs: StoredAs
): boolean {
  if (stored == null || next == null) {
    return storedAs === "flag"
      ? Number(stored ?? 0) === Number(next ?? 0)
      : stored == null && next == null;
  }
  switch (storedAs) {
    case "text":
      return JSON.stringify(stored) === JSON.stringify(next);
    case "date":
      return momentOf(stored) === momentOf(next);
    case "json":
      return canonicalJson(stored) === canonicalJson(next);
    case "flag":
      return Number(stored) === Number(next);
    case "number":
      return Number(stored) === Number(next);
  }
}

/** A date column's value as its moment, or its text where it names none. */
function momentOf(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const time = Date.parse(String(value));
  return Number.isNaN(time) ? String(value) : time;
}

/**
 * A JSON column's value as `dialect` hands it back, decoded: SQLite keeps a
 * JSON column as its text, which is parsed here; PostgreSQL and MySQL decode
 * it themselves, so a string from them is a JSON string and is kept.
 */
export function decodedJsonColumn(
  value: unknown,
  dialect: "postgresql" | "mysql" | "sqlite"
): unknown {
  if (dialect !== "sqlite" || typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
