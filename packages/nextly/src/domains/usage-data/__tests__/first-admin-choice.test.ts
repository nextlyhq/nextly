/**
 * The first administrator's choice: where the first-admin screen's switch
 * starts, and what is stored when the account is made.
 *
 * What separates a correct store from a plausible broken one: the screen's
 * choice is kept as given (an untick is stored off, and a tick over the
 * installer's "no" is stored on, since that answer never locks), while a
 * locked server stores where the switch would start rather than the forced
 * off, so removing the variable later gives back the person's own setting.
 */
import { describe, expect, it } from "vitest";

import { USAGE_META_KEYS } from "../keys";
import {
  firstAdminUsageStart,
  readUsageSwitch,
  saveFirstAdminChoice,
} from "../switch";
import { fakeMeta, type FakeMeta } from "./fake-meta";

const AT = new Date("2026-12-08T10:00:00.000Z");

const storedSwitch = (meta: FakeMeta) => {
  const raw = meta.rows.get(USAGE_META_KEYS.enabled);
  return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
};

describe("firstAdminUsageStart", () => {
  it("starts ticked, unlocked, on a plain server", async () => {
    expect(await firstAdminUsageStart({})).toEqual({
      startsOn: true,
      lockedBy: null,
    });
  });

  it("starts unticked where the installer wrote the person's no, without locking", async () => {
    expect(
      await firstAdminUsageStart({ NEXTLY_USAGE_DATA_START: "off" })
    ).toEqual({ startsOn: false, lockedBy: null });
  });

  it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"] as const)(
    "names %s as the lock",
    async variable => {
      expect(await firstAdminUsageStart({ [variable]: "1" })).toEqual({
        startsOn: true,
        lockedBy: variable,
      });
    }
  );

  it("does not lock in CI or under a test runner", async () => {
    expect(
      (await firstAdminUsageStart({ CI: "1", NODE_ENV: "test" })).lockedBy
    ).toBeNull();
  });
});

describe("saveFirstAdminChoice", () => {
  it("stores an untick as off, under the first-admin screen", async () => {
    const meta = fakeMeta();
    await saveFirstAdminChoice(meta, { requested: false, env: {}, now: AT });
    expect(storedSwitch(meta)).toEqual({
      changeId: expect.any(String),
      enabled: false,
      changedAt: AT.toISOString(),
      changedBy: null,
      via: "first-admin",
    });
  });

  it("stores a tick as on", async () => {
    const meta = fakeMeta();
    await saveFirstAdminChoice(meta, { requested: true, env: {}, now: AT });
    expect(storedSwitch(meta)).toMatchObject({ enabled: true });
  });

  it("stores a tick over the installer's no as on: that answer only sets the start", async () => {
    const meta = fakeMeta();
    await saveFirstAdminChoice(meta, {
      requested: true,
      env: { NEXTLY_USAGE_DATA_START: "off" },
      now: AT,
    });
    expect(storedSwitch(meta)).toMatchObject({ enabled: true });
  });

  it.each([
    [{}, true],
    [{ NEXTLY_USAGE_DATA_START: "off" }, false],
  ])(
    "stores where the switch starts when no choice came (%j)",
    async (env, enabled) => {
      const meta = fakeMeta();
      await saveFirstAdminChoice(meta, { requested: undefined, env, now: AT });
      expect(storedSwitch(meta)).toMatchObject({ enabled });
    }
  );

  it.each([
    [{ NEXTLY_TELEMETRY_DISABLED: "1" }, true],
    [{ DO_NOT_TRACK: "1", NEXTLY_USAGE_DATA_START: "off" }, false],
  ])(
    "while locked (%j), stores where the switch starts, never the choice sent",
    async (env, enabled) => {
      const meta = fakeMeta();
      await saveFirstAdminChoice(meta, { requested: !enabled, env, now: AT });
      expect(storedSwitch(meta)).toMatchObject({ enabled });
    }
  );

  it("replaces a value stored before the first administrator", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        enabled: true,
        changedAt: "2026-01-01T00:00:00.000Z",
        changedBy: null,
        via: "settings",
      },
    });
    await saveFirstAdminChoice(meta, { requested: false, env: {}, now: AT });
    expect(storedSwitch(meta)).toMatchObject({
      enabled: false,
      via: "first-admin",
    });
  });

  it("can be taken back, leaving no switch where there was none", async () => {
    const meta = fakeMeta();
    const stored = await saveFirstAdminChoice(meta, {
      requested: false,
      env: {},
      now: AT,
    });
    expect(storedSwitch(meta)).toMatchObject({ enabled: false });
    await stored.undo();
    expect(storedSwitch(meta)).toBeUndefined();
  });

  it("can be taken back, leaving the switch that was there", async () => {
    const before = {
      changeId: "earlier",
      enabled: true,
      changedAt: "2026-01-01T00:00:00.000Z",
      changedBy: null,
      via: "settings",
    };
    const meta = fakeMeta({ [USAGE_META_KEYS.enabled]: before });
    const stored = await saveFirstAdminChoice(meta, {
      requested: false,
      env: {},
      now: AT,
    });
    await stored.undo();
    expect(storedSwitch(meta)).toEqual(before);
  });

  it.each([
    ["no switch before it", undefined],
    [
      "a switch before it",
      {
        changeId: "earlier",
        enabled: true,
        changedAt: "2026-01-01T00:00:00.000Z",
        changedBy: null,
        via: "settings",
      },
    ],
  ])(
    "taken back with %s, leaves a record someone else wrote since untouched",
    async (_, before) => {
      const meta = fakeMeta(
        before === undefined ? {} : { [USAGE_META_KEYS.enabled]: before }
      );
      const stored = await saveFirstAdminChoice(meta, {
        requested: false,
        env: {},
        now: AT,
      });
      const since = {
        changeId: "someone-else",
        enabled: true,
        changedAt: "2026-12-08T11:00:00.000Z",
        changedBy: null,
        via: "first-admin-headless",
      };
      meta.rows.set(USAGE_META_KEYS.enabled, JSON.stringify(since));
      await stored.undo();
      expect(storedSwitch(meta)).toEqual(since);
    }
  );

  it("is what the switch then reads", async () => {
    const meta = fakeMeta();
    await saveFirstAdminChoice(meta, { requested: false, env: {}, now: AT });
    expect(await readUsageSwitch(meta, {})).toEqual({
      enabled: false,
      lockedBy: null,
      changedAt: AT.toISOString(),
      via: "first-admin",
    });
  });
});
