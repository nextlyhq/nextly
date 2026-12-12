/**
 * The Activity log's times in the site's zone.
 *
 * @module components/features/activity-log/__tests__/activity-log-time.test
 */
import { describe, expect, it } from "vitest";

import {
  addDays,
  clockTime,
  dayHeading,
  dayKeyOf,
  endOfDay,
  fullWhen,
  isDayKey,
  startOfDay,
  zoneLabel,
} from "../activity-log-time";

describe("the site's day", () => {
  it("files a row by the day it falls on in the site's zone, not in UTC", () => {
    // 23:30 UTC is 04:30 the next day in Karachi.
    const at = new Date("2026-12-06T23:30:00.000Z");
    expect(dayKeyOf(at, "UTC")).toBe("2026-12-06");
    expect(dayKeyOf(at, "Asia/Karachi")).toBe("2026-12-07");
  });

  it("starts and ends a day at the site's own midnight, on a day the clocks change too", () => {
    expect(startOfDay("2026-12-07", "Asia/Karachi").toISOString()).toBe(
      "2026-12-06T19:00:00.000Z"
    );
    expect(endOfDay("2026-12-07", "Asia/Karachi").toISOString()).toBe(
      "2026-12-07T18:59:59.999Z"
    );
    // London moves to summer time at 01:00 on 29 March 2026.
    expect(startOfDay("2026-03-29", "Europe/London").toISOString()).toBe(
      "2026-03-29T00:00:00.000Z"
    );
    expect(startOfDay("2026-03-30", "Europe/London").toISOString()).toBe(
      "2026-03-29T23:00:00.000Z"
    );
  });

  it("starts a day where its clocks skip midnight at the moment they jump", () => {
    // Chile and Cuba move their clocks from 00:00 straight to 01:00, so the
    // day has no midnight; "midnight minus the offset" lands an hour early,
    // in the day before.
    expect(startOfDay("2026-09-06", "America/Santiago").toISOString()).toBe(
      "2026-09-06T04:00:00.000Z"
    );
    expect(endOfDay("2026-09-05", "America/Santiago").toISOString()).toBe(
      "2026-09-06T03:59:59.999Z"
    );
    expect(startOfDay("2026-03-08", "America/Havana").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z"
    );
    expect(
      dayKeyOf(startOfDay("2026-09-06", "America/Santiago"), "America/Santiago")
    ).toBe("2026-09-06");
  });

  it("heads today, yesterday and older days as the prototype does", () => {
    expect(dayHeading("2026-12-07", "2026-12-07")).toBe("Today, 7 Dec");
    expect(dayHeading("2026-12-06", "2026-12-07")).toBe("Yesterday, 6 Dec");
    expect(dayHeading("2026-12-04", "2026-12-07")).toBe("4 Dec");
    expect(dayHeading("2025-12-31", "2026-01-02")).toBe("31 Dec 2025");
  });

  it("checks a written day is a real one", () => {
    expect(isDayKey("2026-02-28")).toBe(true);
    expect(isDayKey("2026-02-30")).toBe(false);
    expect(isDayKey("7 Dec")).toBe(false);
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("a row's time", () => {
  const at = new Date("2026-12-07T11:20:51.000Z");

  it("is written on the site's clock", () => {
    expect(clockTime(at, { timeZone: "UTC" })).toBe("11:20");
    expect(clockTime(at, { timeZone: "Asia/Karachi" })).toBe("16:20");
    expect(fullWhen(at, { timeZone: "UTC" })).toBe("7 Dec 2026, 11:20:51");
  });

  it("names the zone with its short name", () => {
    expect(zoneLabel("Europe/London", at)).toBe("Europe/London (GMT)");
  });
});
