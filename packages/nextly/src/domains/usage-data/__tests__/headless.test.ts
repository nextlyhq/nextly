/**
 * The switch a headless first administrator's site starts with, and how it is
 * stored.
 *
 * The separating property is whose "no" counts: a person's (the installer's
 * answer in the project, the machine's saved "off", either variable) turns it
 * off, and an "off" that only CI or a deploy build gave leaves it on. A rule
 * that read the CLI's own "would this run send" answer would turn every CI
 * run's site off; one that read only the project's answer would miss the
 * machine's. Both are cases below.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { headlessUsageStart } from "../headless";
import { USAGE_META_KEYS } from "../keys";
import { readUsageSwitch, storeFirstAdminSwitch } from "../switch";
import { fakeMeta } from "./fake-meta";

const AT = new Date("2026-12-08T10:00:00.000Z");

// The machine's saved setting, as the usage-data package reads it, under the
// test's control: the real one is this machine's, which no test may read or
// write. The guard deciding whose "no" counts stays the package's own. The
// real store, read by a real run, is `users-create-usage-data.integration.test.ts`'s.
const machine = vi.hoisted(() => ({ enabled: true }));
vi.mock("@nextlyhq/telemetry", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/telemetry")>()),
  readMachineUsage: () => ({ enabled: machine.enabled, anonymousId: "test" }),
}));

describe("headlessUsageStart", () => {
  it.each([
    [{ NEXTLY_USAGE_DATA_START: "off" }, "the installer's answer"],
    [{ DO_NOT_TRACK: "1" }, "DO_NOT_TRACK"],
    [{ NEXTLY_TELEMETRY_DISABLED: "true" }, "NEXTLY_TELEMETRY_DISABLED"],
    // A person's "no" still counts in CI.
    [{ NEXTLY_USAGE_DATA_START: "off", CI: "1" }, "the installer's, in CI"],
    [{ DO_NOT_TRACK: "1", VERCEL: "1" }, "DO_NOT_TRACK, in a deploy build"],
  ])("starts off for %j (%s)", async (env, _why) => {
    expect(await headlessUsageStart({ env, machineEnabled: true })).toBe(false);
  });

  it("starts off where the machine's saved setting is off", async () => {
    expect(await headlessUsageStart({ env: {}, machineEnabled: false })).toBe(
      false
    );
  });

  it.each([
    [{}, "nobody said no"],
    [{ CI: "1" }, "CI only"],
    [{ GITHUB_ACTIONS: "true" }, "a CI service only"],
    [{ VERCEL: "1" }, "a deploy build only"],
    [
      { NEXTLY_TELEMETRY_DISABLED: "0", DO_NOT_TRACK: "false" },
      "variables set to no",
    ],
    [{ NEXTLY_USAGE_DATA_START: "on" }, "an installer answer that is not off"],
  ])("starts on for %j (%s)", async (env, _why) => {
    expect(await headlessUsageStart({ env, machineEnabled: true })).toBe(true);
  });

  describe("read from this machine's settings when not given", () => {
    afterEach(() => {
      machine.enabled = true;
    });

    it("starts on for a machine that never said no", async () => {
      expect(await headlessUsageStart({ env: {} })).toBe(true);
    });

    it("starts off for a machine whose saved setting is off", async () => {
      machine.enabled = false;
      expect(await headlessUsageStart({ env: {} })).toBe(false);
    });
  });
});

describe("storeFirstAdminSwitch", () => {
  it.each([true, false])(
    "stores %s as the headless first administrator's, with no one's id",
    async enabled => {
      const meta = fakeMeta();
      await storeFirstAdminSwitch(meta, {
        enabled,
        via: "first-admin-headless",
        now: AT,
      });
      expect(
        JSON.parse(meta.rows.get(USAGE_META_KEYS.enabled) ?? "null")
      ).toEqual({
        changeId: expect.any(String),
        enabled,
        changedAt: AT.toISOString(),
        changedBy: null,
        via: "first-admin-headless",
      });
      // And reads back as stored, a plain value no variable here locks.
      expect(await readUsageSwitch(meta, {})).toEqual({
        enabled,
        lockedBy: null,
        changedAt: AT.toISOString(),
        via: "first-admin-headless",
      });
    }
  );

  it("overwrites a value already there: the first administrator decides", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        changeId: "seeded",
        enabled: true,
        changedAt: AT.toISOString(),
        changedBy: null,
        via: "settings",
      },
    });
    await storeFirstAdminSwitch(meta, {
      enabled: false,
      via: "first-admin-headless",
    });
    expect((await readUsageSwitch(meta, {})).enabled).toBe(false);
  });
});
