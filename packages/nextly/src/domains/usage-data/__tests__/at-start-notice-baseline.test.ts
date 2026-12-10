/**
 * The first start of a site with no administrator keeps the site notice
 * version in force as the site's baseline, so its people are not told that
 * version is news; an existing site upgrading (an administrator, or a site ID
 * already made) keeps none, so its people are told.
 *
 * Which version is in force is set per case by mocking the one module that
 * answers it; the case for this release's own gate runs it unmocked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { SITE_NOTICE_VERSION } from "@nextlyhq/telemetry";

import { recordUsageIdentity } from "../at-start";
import { USAGE_META_KEYS } from "../keys";

import { fakeMeta } from "./fake-meta";

const inForce = vi.hoisted(() => ({ version: 1 as number | "release" }));

vi.mock("../notice-version", async importOriginal => {
  const real = await importOriginal<typeof import("../notice-version")>();
  return {
    ...real,
    siteNoticeVersionInForce: async () =>
      inForce.version === "release"
        ? real.siteNoticeVersionInForce()
        : inForce.version,
  };
});

const baselineOf = (meta: ReturnType<typeof fakeMeta>) => {
  const raw = meta.rows.get(USAGE_META_KEYS.noticeBaseline);
  return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
};

afterEach(() => {
  inForce.version = 1;
});

describe("the notice baseline at a site's first start", () => {
  it("keeps the version in force on a first start with no administrator, before the site ID", async () => {
    const meta = fakeMeta();
    const order: string[] = [];
    meta.insertIfAbsent.mockImplementation(async (key: string, value) => {
      order.push(key);
      if (!meta.rows.has(key)) meta.rows.set(key, JSON.stringify(value));
    });
    await recordUsageIdentity(meta, {}, async () => false);
    expect(baselineOf(meta)).toBe(1);
    expect(order.slice(0, 2)).toEqual([
      USAGE_META_KEYS.noticeBaseline,
      USAGE_META_KEYS.siteId,
    ]);
  });

  it("keeps none where an administrator exists", async () => {
    const meta = fakeMeta();
    await recordUsageIdentity(meta, {}, async () => true);
    expect(baselineOf(meta)).toBeUndefined();
    // The control: the same start made the site ID.
    expect(meta.rows.has(USAGE_META_KEYS.siteId)).toBe(true);
  });

  it("keeps none, and asks nothing of the administrators, once the site ID exists", async () => {
    // The milestones' record started too, which would ask on its own.
    const meta = fakeMeta({
      [USAGE_META_KEYS.siteId]: "a".repeat(32),
      [USAGE_META_KEYS.milestones]: {},
    });
    const hasAdministrator = vi.fn(async () => false);
    await recordUsageIdentity(meta, {}, hasAdministrator);
    expect(baselineOf(meta)).toBeUndefined();
    expect(hasAdministrator).not.toHaveBeenCalled();
  });

  it("keeps this release's version on a first start with no administrator, as this release sends", async () => {
    inForce.version = "release";
    const meta = fakeMeta();
    await recordUsageIdentity(meta, {}, async () => false);
    expect(baselineOf(meta)).toBe(SITE_NOTICE_VERSION);
    expect(meta.rows.has(USAGE_META_KEYS.siteId)).toBe(true);
  });

  it("starts no milestone record under a test run, and still makes the site ID", async () => {
    const meta = fakeMeta();
    await recordUsageIdentity(meta, { CI: "1" }, async () => false);
    expect(meta.rows.has(USAGE_META_KEYS.milestones)).toBe(false);
    expect(meta.rows.has(USAGE_META_KEYS.siteId)).toBe(true);
    // The control: the same start outside a test run starts it.
    const other = fakeMeta();
    await recordUsageIdentity(other, {}, async () => false);
    expect(other.rows.has(USAGE_META_KEYS.milestones)).toBe(true);
  });

  it("still makes the site ID when the administrator question fails, keeping no baseline", async () => {
    const meta = fakeMeta();
    await recordUsageIdentity(meta, {}, async () => {
      throw new Error("the roles table is not there yet");
    });
    expect(baselineOf(meta)).toBeUndefined();
    expect(meta.rows.has(USAGE_META_KEYS.siteId)).toBe(true);
  });
});
