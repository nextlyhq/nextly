/**
 * The daily summary's day rule and its claim: owed once on a day the site is
 * asked something, never for a day gone by, and claimed by one server alone.
 */
import { describe, expect, it } from "vitest";

import { USAGE_META_KEYS } from "../keys";
import { claimSummary, summaryDay, summaryOwed } from "../summary";

import { fakeMeta } from "./fake-meta";

const PROPS = { database: "sqlite", collections: "1-10" };

describe("the day a summary is for", () => {
  it("is the UTC date, whatever the time of day", () => {
    expect(summaryDay(new Date("2026-12-10T00:00:00.000Z"))).toBe("2026-12-10");
    expect(summaryDay(new Date("2026-12-10T23:59:59.999Z"))).toBe("2026-12-10");
  });
});

describe("the schedule rule", () => {
  it("owes a summary on a site's first day", () => {
    expect(summaryOwed(null, "2026-12-10")).toBe(true);
  });

  it("owes none on the day already sent", () => {
    expect(summaryOwed("2026-12-10", "2026-12-10")).toBe(false);
  });

  it("owes one for today after days with no requests, and none for those days", async () => {
    // Sent on the 7th; nobody asked anything on the 8th or 9th. The first
    // request on the 10th owes one summary, for the 10th.
    expect(summaryOwed("2026-12-07", "2026-12-10")).toBe(true);
    const meta = fakeMeta({
      [USAGE_META_KEYS.lastSummary]: {
        day: "2026-12-07",
        sentAt: "2026-12-07T09:00:00.000Z",
        claim: "c-7",
        properties: PROPS,
      },
    });
    const at = new Date("2026-12-10T08:00:00.000Z");
    expect(await claimSummary(meta, at, PROPS)).toBe(true);
    expect(await claimSummary(meta, at, PROPS)).toBe(false);
    const kept = JSON.parse(meta.rows.get(USAGE_META_KEYS.lastSummary) ?? "");
    expect(kept.day).toBe("2026-12-10");
  });

  it("owes none for a day before the last, as a server whose clock runs behind sees it", () => {
    expect(summaryOwed("2026-12-10", "2026-12-09")).toBe(false);
  });
});

describe("the claim", () => {
  it("lets one of two servers claiming the same day at once win", async () => {
    const meta = fakeMeta();
    const at = new Date("2026-12-10T08:00:00.000Z");
    const results = await Promise.all([
      claimSummary(meta, at, PROPS),
      claimSummary(meta, at, PROPS),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("lets one of two servers moving yesterday's claim at once win", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.lastSummary]: {
        day: "2026-12-09",
        sentAt: "2026-12-09T09:00:00.000Z",
        claim: "c-9",
        properties: PROPS,
      },
    });
    const at = new Date("2026-12-10T08:00:00.000Z");
    const results = await Promise.all([
      claimSummary(meta, at, PROPS),
      claimSummary(meta, at, PROPS),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("keeps what the summary said, with its day", async () => {
    const meta = fakeMeta();
    const at = new Date("2026-12-10T08:00:00.000Z");
    await claimSummary(meta, at, PROPS);
    expect(
      JSON.parse(meta.rows.get(USAGE_META_KEYS.lastSummary) ?? "")
    ).toMatchObject({
      day: "2026-12-10",
      sentAt: at.toISOString(),
      properties: PROPS,
    });
  });

  it("claims over a row this release cannot read", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.lastSummary]: "garbled" });
    const at = new Date("2026-12-10T08:00:00.000Z");
    expect(await claimSummary(meta, at, PROPS)).toBe(true);
  });
});
