/**
 * A creation time read two ways is one second, whatever the machine's own time zone, or it is not
 * read at all.
 */
import { describe, expect, it } from "vitest";

import { creationSecond } from "./creation-time";

const INSTANT = new Date("2026-01-01T10:00:00.000Z");
const SECOND = INSTANT.getTime() / 1000;

describe("the second a collection was created in", () => {
  it.each([
    ["a date", INSTANT],
    ["a later part of the second", new Date(INSTANT.getTime() + 999)],
    ["a text in UTC", "2026-01-01T10:00:00.000Z"],
    ["a text with an offset", "2026-01-01T15:30:00.000+05:30"],
  ])("is read from %s", (_what, instant) => {
    expect(creationSecond(instant)).toBe(SECOND);
  });

  it.each([
    [
      "a text as a database writes it, with no time zone",
      "2026-01-01 10:00:00",
    ],
    ["an ISO text with no time zone", "2026-01-01T10:00:00.000"],
    ["a day alone", "2026-01-01"],
    ["a text that is no time", "yesterdayZ"],
    ["a number", INSTANT.getTime()],
    ["nothing", null],
  ])("is not known from %s", (_what, instant) => {
    expect(creationSecond(instant)).toBeNaN();
  });
});
