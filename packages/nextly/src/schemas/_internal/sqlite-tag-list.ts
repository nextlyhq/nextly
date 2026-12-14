/**
 * A list of text tags kept in one SQLite TEXT column, as a JSON array.
 *
 * SQLite has no array type, so the list is written as JSON text
 * (`["hero","brand"]`) and read back as a list, the shape PostgreSQL's text
 * array and MySQL's JSON column already answer. A plain `text()` column took
 * the list as it was, and the driver bound each item as a statement value of
 * its own: any list but one of exactly one item was refused, and that one was
 * stored as its bare text (`hero`).
 *
 * Rows written that way are still read as a list: text that is not a JSON
 * list of strings is one tag (`hero` reads as `["hero"]`). The column stays
 * TEXT, so no table changes, and such a row is written as JSON the next time
 * its tags are saved.
 *
 * @module schemas/_internal/sqlite-tag-list
 */
import { customType } from "drizzle-orm/sqlite-core";

/** Whether a parsed value is a list of text tags. */
function isTagList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

/**
 * The tags a stored text holds: its JSON list, or itself as one bare tag.
 * Exported so a reader handed the stored text itself reads it as the column
 * does, never by a second rule.
 */
export function tagsFromStored(stored: string): string[] {
  try {
    const parsed: unknown = JSON.parse(stored);
    if (isTagList(parsed)) return parsed;
  } catch {
    // Not JSON: one tag stored as its bare text.
  }
  return [stored];
}

const sqliteTagListColumn = customType<{ data: string[]; driverData: string }>({
  dataType() {
    return "text";
  },
  // The type asks for a list, but a caller without types may hand one tag as
  // a bare string: it is written as a list of that one tag, as a bare tag
  // already stored reads, never as JSON text of a string.
  toDriver(tags: readonly string[] | string) {
    return JSON.stringify(typeof tags === "string" ? [tags] : tags);
  },
  fromDriver(stored) {
    return tagsFromStored(stored);
  },
});

/**
 * A nullable SQLite column holding a list of tags as JSON text. A `null`
 * stays `null` both ways: Drizzle hands neither direction a `null` to map.
 *
 * @param name - The column's name in the table
 */
export function sqliteTagList(name: string) {
  return sqliteTagListColumn(name);
}
