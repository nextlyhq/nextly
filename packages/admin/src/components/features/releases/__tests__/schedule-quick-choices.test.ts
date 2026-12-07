/**
 * The schedule dialogs' quick choices, "Tomorrow 09:00" and "Monday 09:00":
 * dates on the chosen zone's calendar, so a month's end, a clock change and
 * a zone whose day differs from UTC's never move them to the wrong day.
 *
 * @module components/features/releases/__tests__/schedule-quick-choices.test
 */
import { describe, expect, it } from "vitest";

import { instantFor } from "../release-timezone";
import { defaultScheduleWall } from "../schedule-publish";
import {
  SCHEDULE_QUICK_CHOICES,
  quickChoiceWall,
} from "../schedule-quick-choices";

const at = (iso: string) => Date.parse(iso);

describe("the quick choices", () => {
  it("are named as the dialogs show them, in this order", () => {
    expect(SCHEDULE_QUICK_CHOICES.map(each => each.label)).toEqual([
      "Tomorrow 09:00",
      "Monday 09:00",
    ]);
  });

  it("cross a month's end onto the next month's calendar", () => {
    // Saturday 31 October 2026, noon in UTC.
    const now = at("2026-10-31T12:00:00.000Z");
    expect(quickChoiceWall("tomorrow", now, "UTC")).toBe("2026-11-01T09:00");
    expect(quickChoiceWall("monday", now, "UTC")).toBe("2026-11-02T09:00");
  });

  it("keep 09:00 on the zone's clock across a clock change", () => {
    // 23:30 on Saturday 31 October in New York; the clocks go back that
    // night, so Sunday is 25 hours long and its 09:00 is 14:00 UTC, not 13:00.
    const now = at("2026-11-01T03:30:00.000Z");
    const tomorrow = quickChoiceWall("tomorrow", now, "America/New_York");
    expect(tomorrow).toBe("2026-11-01T09:00");
    expect(instantFor(tomorrow, "America/New_York")).toBe(
      "2026-11-01T14:00:00.000Z"
    );
    const monday = quickChoiceWall("monday", now, "America/New_York");
    expect(monday).toBe("2026-11-02T09:00");
    expect(instantFor(monday, "America/New_York")).toBe(
      "2026-11-02T14:00:00.000Z"
    );
  });

  it("read the day on the zone's calendar, not UTC's", () => {
    // 20:00 UTC on Sunday 1 November is 01:00 on Monday 2 November in
    // Karachi: tomorrow there is Tuesday, and the next Monday a week on.
    const now = at("2026-11-01T20:00:00.000Z");
    expect(quickChoiceWall("tomorrow", now, "Asia/Karachi")).toBe(
      "2026-11-03T09:00"
    );
    expect(quickChoiceWall("monday", now, "Asia/Karachi")).toBe(
      "2026-11-09T09:00"
    );
    // The same instant is still Sunday in UTC, whose next Monday is the 2nd.
    expect(quickChoiceWall("monday", now, "UTC")).toBe("2026-11-02T09:00");
  });

  it("open the dialogs on the first choice", () => {
    const now = at("2026-10-31T12:00:00.000Z");
    expect(defaultScheduleWall(now, "Asia/Karachi")).toBe(
      quickChoiceWall("tomorrow", now, "Asia/Karachi")
    );
  });
});
