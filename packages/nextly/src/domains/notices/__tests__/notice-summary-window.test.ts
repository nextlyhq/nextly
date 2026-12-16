/**
 * The window a summed-up kind's notice falls in: a UTC clock hour, or a day
 * in the site's time zone, read in UTC when the site names none it can use.
 */
import { describe, expect, it } from "vitest";

import { noticeSummaryWindow } from "../notice-summary-queue";

const at = (iso: string) => new Date(iso);

describe("a summary's window", () => {
  it("is the UTC clock hour an hourly notice falls in, from its first instant", () => {
    const window = noticeSummaryWindow(
      "hourly",
      at("2026-12-10T10:17:42.500Z"),
      "Asia/Karachi"
    );
    // The site's zone does not move an hour: hours are UTC's.
    expect(window.start.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-12-10T11:00:00.000Z");
    expect(window.zone).toBeNull();
    expect(window.utcFallback).toBe(false);
  });

  it("puts a notice at an hour's first instant in that hour, and one just before it in the hour before", () => {
    expect(
      noticeSummaryWindow(
        "hourly",
        at("2026-12-10T11:00:00.000Z"),
        null
      ).start.toISOString()
    ).toBe("2026-12-10T11:00:00.000Z");
    expect(
      noticeSummaryWindow(
        "hourly",
        at("2026-12-10T10:59:59.999Z"),
        null
      ).start.toISOString()
    ).toBe("2026-12-10T10:00:00.000Z");
  });

  it("is the day in the site's time zone for a daily notice", () => {
    // 20:30 UTC on the 10th is 01:30 on the 11th in Karachi (UTC+5).
    const window = noticeSummaryWindow(
      "daily",
      at("2026-12-10T20:30:00Z"),
      "Asia/Karachi"
    );
    expect(window.start.toISOString()).toBe("2026-12-10T19:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-12-11T19:00:00.000Z");
    expect(window.zone).toBe("Asia/Karachi");
    expect(window.utcFallback).toBe(false);
  });

  it.each([
    ["no zone set", null],
    ["a zone that does not exist", "Mars/Olympus"],
  ])("is the UTC day, said so, with %s", (_what, zone) => {
    const window = noticeSummaryWindow(
      "daily",
      at("2026-12-10T20:30:00Z"),
      zone
    );
    expect(window.start.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-12-11T00:00:00.000Z");
    expect(window.zone).toBe("UTC");
    expect(window.utcFallback).toBe(true);
  });

  it("is one 25-hour window on the day the clocks go back", () => {
    // New York leaves daylight time at 02:00 on 1 November 2026.
    const early = noticeSummaryWindow(
      "daily",
      at("2026-11-01T04:30:00Z"),
      "America/New_York"
    );
    const late = noticeSummaryWindow(
      "daily",
      at("2026-11-02T04:30:00Z"),
      "America/New_York"
    );
    expect(early.start.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(early.end.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(early.end.getTime() - early.start.getTime()).toBe(
      25 * 60 * 60 * 1000
    );
    // 23:30 local on the 1st is still that day's window.
    expect(late.start.getTime()).toBe(early.start.getTime());
  });

  it("is one 23-hour window on the day the clocks go forward", () => {
    // New York starts daylight time at 02:00 on 8 March 2026.
    const window = noticeSummaryWindow(
      "daily",
      at("2026-03-08T12:00:00Z"),
      "America/New_York"
    );
    expect(window.start.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("starts a new window for a notice read in another zone the same day, so no window repeats", () => {
    const before = noticeSummaryWindow(
      "daily",
      at("2026-12-10T09:00:00Z"),
      "UTC"
    );
    const after = noticeSummaryWindow(
      "daily",
      at("2026-12-10T10:00:00Z"),
      "Asia/Karachi"
    );
    // Different starts make different summary keys: each window's summary goes once.
    expect(before.start.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(after.start.toISOString()).toBe("2026-12-09T19:00:00.000Z");
    expect(after.start.getTime()).not.toBe(before.start.getTime());
  });
});
