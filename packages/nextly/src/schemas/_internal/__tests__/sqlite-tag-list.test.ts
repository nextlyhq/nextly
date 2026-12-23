/**
 * How SQLite's media `tags` column writes a list of tags and reads it back.
 *
 * Read through the media table's own column, so the test follows whatever
 * the table declares: a plain text column hands the list to the driver as it
 * is, which binds each tag as a value of its own.
 */
import { describe, expect, it } from "vitest";

import { media } from "../../media/sqlite";

const tags = media.tags;

describe("the SQLite media tags column", () => {
  it("writes a list as JSON text, an empty list and one tag included", () => {
    expect(tags.mapToDriverValue(["hero", "brand"])).toBe('["hero","brand"]');
    expect(tags.mapToDriverValue(["hero"])).toBe('["hero"]');
    expect(tags.mapToDriverValue([])).toBe("[]");
  });

  it("writes one tag handed as a bare string as a list of that tag", () => {
    // A caller without types, which the column's type (a list) cannot stop.
    const written: unknown = Reflect.apply(tags.mapToDriverValue, tags, [
      "hero",
    ]);
    expect(written).toBe('["hero"]');
  });

  it("reads JSON text back as the list it holds", () => {
    expect(tags.mapFromDriverValue('["hero","brand"]')).toEqual([
      "hero",
      "brand",
    ]);
    expect(tags.mapFromDriverValue("[]")).toEqual([]);
  });

  it("reads a tag stored as bare text as a list of that one tag", () => {
    expect(tags.mapFromDriverValue("hero")).toEqual(["hero"]);
    expect(tags.mapFromDriverValue("")).toEqual([""]);
  });

  it("reads bare text that happens to parse as JSON but is no list of text as one tag", () => {
    expect(tags.mapFromDriverValue("123")).toEqual(["123"]);
    expect(tags.mapFromDriverValue("null")).toEqual(["null"]);
    expect(tags.mapFromDriverValue('"hero"')).toEqual(['"hero"']);
    expect(tags.mapFromDriverValue("[1,2]")).toEqual(["[1,2]"]);
    expect(tags.mapFromDriverValue('{"a":"b"}')).toEqual(['{"a":"b"}']);
  });

  it("keeps the column's stored type TEXT, so no table changes", () => {
    expect(tags.getSQLType()).toBe("text");
  });
});
