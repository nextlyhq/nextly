/**
 * A `timestamp` (without time zone) value's text is read back with its year as written.
 *
 * Drizzle's own decoder, `new Date(text + "+0000")`, reads a year below 100 as two digits; the
 * cases below are the ones it gets wrong, beside ones it gets right, which must read the same.
 */
import { nodePgCodecs } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import { postgresCodecs, timestampTextToDate } from "../timestamp-codecs";

/** The decoder Drizzle ships for `timestamp`, run as it runs. */
const drizzleDecodes = (text: string): Date =>
  (nodePgCodecs.timestamp?.normalize as (value: string) => Date)(text);

describe("a timestamp value's text read as a Date", () => {
  it.each([
    ["0001-01-01 00:00:00", "0001-01-01T00:00:00.000Z"],
    ["0099-06-01 12:34:56", "0099-06-01T12:34:56.000Z"],
    ["0004-02-29 00:00:00", "0004-02-29T00:00:00.000Z"],
    ["0050-12-31 23:59:59.999999", "0050-12-31T23:59:59.999Z"],
  ])("keeps the year of %s, which Drizzle's decoder moves", (text, iso) => {
    expect(timestampTextToDate(text).toISOString()).toBe(iso);
    // The control: these are the values the shipped decoder gets wrong.
    expect(drizzleDecodes(text).toISOString()).not.toBe(iso);
  });

  it.each([
    "0100-01-01 00:00:00",
    "1969-12-31 23:59:59.5",
    "2024-02-29 08:15:00.123",
    "2024-06-01 00:00:00.000001",
    "9999-12-31 23:59:59",
  ])("reads %s as Drizzle's decoder does", text => {
    expect(timestampTextToDate(text).toISOString()).toBe(
      drizzleDecodes(text).toISOString()
    );
  });

  it("reads a year written BC, year 0 being 1 BC", () => {
    const date = timestampTextToDate("0001-01-01 00:00:00 BC");
    expect(date.getUTCFullYear()).toBe(0);
    expect(date.getUTCMonth()).toBe(0);
    expect(date.getUTCDate()).toBe(1);
  });

  it("decodes text of any other shape as Drizzle's decoder does", () => {
    for (const text of ["infinity", "-infinity", "not a date"]) {
      expect(String(timestampTextToDate(text))).toBe(
        String(drizzleDecodes(text))
      );
    }
  });
});

describe("the PostgreSQL codecs", () => {
  it("read timestamp with the year as written on every path", () => {
    const codec = postgresCodecs.timestamp;
    const one = "0001-01-01 00:00:00";
    for (const decode of [codec?.normalize, codec?.normalizeInJson]) {
      expect((decode as (v: string) => Date)(one).toISOString()).toBe(
        "0001-01-01T00:00:00.000Z"
      );
    }
    for (const decode of [codec?.normalizeArray, codec?.normalizeArrayInJson]) {
      const [date] = (decode as (v: string[]) => Date[])([one]);
      expect(date?.toISOString()).toBe("0001-01-01T00:00:00.000Z");
    }
  });

  it("leave every other type as Drizzle defines it", () => {
    for (const [type, codec] of Object.entries(nodePgCodecs)) {
      if (type === "timestamp") continue;
      expect(postgresCodecs[type as keyof typeof postgresCodecs], type).toBe(
        codec
      );
    }
    expect(postgresCodecs.timestamp?.castArray).toBe(
      nodePgCodecs.timestamp?.castArray
    );
  });
});
