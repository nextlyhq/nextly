/**
 * How a stored date value is written into each kind of date input, branch by
 * branch, in a zone west of UTC: a day, a month and a time of day in UTC, a
 * date and time in the reader's own zone, and nothing for a value that names
 * no date. `DateInput.test.tsx` covers the same through the drawn input.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { toInputValue, withReadableYear } from "../date-input-value";

const zone = process.env.TZ;
beforeAll(() => {
  // Node reads TZ when a date is formatted, so this applies to the tests below.
  process.env.TZ = "America/Los_Angeles";
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

/** 05:06 UTC on 4 March 2025: 21:06 on 3 March in Los Angeles. */
const MOMENT = "2025-03-04T05:06:00.000Z";

describe("toInputValue", () => {
  it("runs in a zone behind UTC", () => {
    // The control: without it, a test run in UTC would pass the zone cases for the wrong reason.
    expect(new Date(MOMENT).getDate()).toBe(3);
  });

  it("writes nothing for no value, a blank one, or one that names no date", () => {
    expect(toInputValue(null, "date")).toBe("");
    expect(toInputValue(undefined, "date")).toBe("");
    expect(toInputValue("", "date")).toBe("");
    expect(toInputValue("not a date", "date")).toBe("");
    expect(toInputValue(new Date(Number.NaN), "datetime")).toBe("");
    // Neither text nor a date, as a value read from storage can be: reading
    // it throws, and the input is left empty rather than the form failing.
    expect(toInputValue(86_400_000 as unknown as Date, "date")).toBe("");
  });

  it("writes a day, a month and a time of day as their UTC parts, each padded to two", () => {
    expect(toInputValue(MOMENT, "date")).toBe("2025-03-04");
    expect(toInputValue(MOMENT, "month")).toBe("2025-03");
    expect(toInputValue(MOMENT, "time")).toBe("05:06");
  });

  it("writes the year with at least four digits, as an input reads it", () => {
    // A browser reports a year being typed digit by digit: "2" arrives as the
    // year 0002. Written back as "2-12-01", that is not a value a date input
    // takes, and the browser empties the field under the person typing.
    const typing = "0002-12-01T00:00:00.000Z";
    expect(toInputValue(typing, "date")).toBe("0002-12-01");
    expect(toInputValue(typing, "month")).toBe("0002-12");
    expect(toInputValue("0020-12-01T00:00:00.000Z", "date")).toBe("0020-12-01");
    expect(toInputValue("0202-12-01T00:00:00.000Z", "date")).toBe("0202-12-01");
    // Read in the reader's zone, from a moment made in that zone, as the
    // date-and-time input's own value is.
    expect(toInputValue(new Date("0002-12-01T10:30"), "datetime")).toBe(
      "0002-12-01T10:30"
    );
    // A year past four digits is written whole.
    expect(toInputValue("+010000-01-02T00:00:00.000Z", "date")).toBe(
      "10000-01-02"
    );
  });

  it("writes a date and time in the reader's own zone", () => {
    expect(toInputValue(MOMENT, "datetime")).toBe("2025-03-03T21:06");
  });

  it("reads a Date as it reads the same moment written as text", () => {
    const formats = ["date", "month", "time", "datetime"] as const;
    expect(
      formats.map(format => toInputValue(new Date(MOMENT), format))
    ).toEqual(formats.map(format => toInputValue(MOMENT, format)));
    // The control: the text form answers something in every format.
    expect(formats.map(format => toInputValue(MOMENT, format))).not.toContain(
      ""
    );
  });
});

describe("withReadableYear", () => {
  it("signs a year past four digits and pads it to six, as Date reads one", () => {
    expect(withReadableYear("20261-12-01")).toBe("+020261-12-01");
    expect(withReadableYear("275760-09-13")).toBe("+275760-09-13");
    expect(withReadableYear("20261-12-01T10:30")).toBe("+020261-12-01T10:30");
    expect(withReadableYear("20261-12")).toBe("+020261-12");
  });

  it("leaves every other value as it is", () => {
    for (const value of [
      "2026-12-01",
      "0002-12",
      "2026-12-01T10:30",
      "09:30",
    ]) {
      expect(withReadableYear(value)).toBe(value);
    }
  });
});
