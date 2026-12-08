/**
 * A value resent as it is stored is the same value, compared as its column
 * holds it: the test of "a field sent as it stands is not among the fields
 * that moved". How a value looks decides nothing; the column's kind does.
 */
import { describe, expect, it } from "vitest";

import { decodedJsonColumn, sameStoredValue } from "./same-stored-value";

describe("sameStoredValue", () => {
  it("compares text verbatim, however it looks", () => {
    // A text field that reads as a day, then as an instant: two values.
    expect(
      sameStoredValue("2026-12-07", "2026-12-07T00:00:00.000Z", "text")
    ).toBe(false);
    // Text that reads as JSON, respaced: two values.
    expect(sameStoredValue("[1]", "[ 1 ]", "text")).toBe(false);
    // The control: the same text.
    expect(sameStoredValue("2026-12-07", "2026-12-07", "text")).toBe(true);
  });

  it("reads a date column's value as its moment, in whatever form it is sent", () => {
    // A date column hands back a Date; an API caller sends the day it set.
    expect(
      sameStoredValue(
        new Date("1990-04-01T00:00:00.000Z"),
        "1990-04-01",
        "date"
      )
    ).toBe(true);
    // The admin's own form sends the full instant.
    expect(
      sameStoredValue(
        new Date("1990-04-01T00:00:00.000Z"),
        "1990-04-01T00:00:00.000Z",
        "date"
      )
    ).toBe(true);
    // The control: another day is a change.
    expect(
      sameStoredValue(
        new Date("1990-04-01T00:00:00.000Z"),
        "1990-04-02",
        "date"
      )
    ).toBe(false);
  });

  it("reads a flag stored as 0/1 as the boolean sent", () => {
    expect(sameStoredValue(1, true, "flag")).toBe(true);
    expect(sameStoredValue(0, true, "flag")).toBe(false);
    expect(sameStoredValue(null, false, "flag")).toBe(true);
  });

  it("compares a JSON column's decoded value with its types kept, keys in any order", () => {
    expect(sameStoredValue(["a", "b"], ["a", "b"], "json")).toBe(true);
    expect(sameStoredValue({ b: 1, a: 2 }, { a: 2, b: 1 }, "json")).toBe(true);
    expect(sameStoredValue(["a", "b"], ["b", "a"], "json")).toBe(false);
    // A number and the string of it, an array and the text of it: two values.
    expect(sameStoredValue(1, "1", "json")).toBe(false);
    expect(sameStoredValue([1], "[1]", "json")).toBe(false);
  });

  it("decodes a JSON column's text only where SQLite hands it back", () => {
    expect(decodedJsonColumn('["a"]', "sqlite")).toEqual(["a"]);
    // PostgreSQL and MySQL decode their own JSON columns: a string from them
    // is a JSON string.
    expect(decodedJsonColumn('["a"]', "postgresql")).toBe('["a"]');
    expect(decodedJsonColumn('["a"]', "mysql")).toBe('["a"]');
    expect(decodedJsonColumn(["a"], "sqlite")).toEqual(["a"]);
  });

  it("reads a number handed back as text as the number", () => {
    expect(sameStoredValue("1.50", 1.5, "number")).toBe(true);
    expect(sameStoredValue("1.50", 1.25, "number")).toBe(false);
  });

  it("holds an empty value the same as another empty value, and only that", () => {
    expect(sameStoredValue(null, undefined, "text")).toBe(true);
    expect(sameStoredValue(null, "", "text")).toBe(false);
    expect(sameStoredValue(null, new Date(0), "date")).toBe(false);
  });
});
