/**
 * The "Share anonymous usage data" switch: where it starts, when a server
 * variable locks it, how it reads, and how a change is made and recorded.
 *
 * The lock is the usage-data package's own reading of the two variables, so
 * the cases that must NOT lock (a test runner, CI, a `0`) are as much the
 * property as the ones that must: a second reading that counted `CI` would
 * lock every site built in CI.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { USAGE_META_KEYS } from "../keys";
import {
  changeUsageSwitch,
  readUsageSwitch,
  usageLock,
  usageSwitchStart,
} from "../switch";
import { fakeMeta, type FakeMeta } from "./fake-meta";

const TX = { the: "transaction" };
const PERSON = { type: "user" as const, id: "user-1" };
const AT = new Date("2026-12-08T10:00:00.000Z");

/**
 * The switch's dependencies over `meta`. The transaction is a plain generic
 * function, counted by hand, because a mock's call signature drops the type
 * parameter the dependency declares.
 */
function depsFor(meta: FakeMeta) {
  const opened = { transactions: 0 };
  return {
    meta,
    opened,
    transaction: async <T>(
      work: (executor: unknown) => Promise<T>
    ): Promise<T> => {
      opened.transactions += 1;
      return work(TX);
    },
    recordChange: vi.fn(async (_actor: unknown, _executor: unknown) => {}),
  };
}

const storedSwitch = (meta: FakeMeta) => {
  const raw = meta.rows.get(USAGE_META_KEYS.enabled);
  return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
};

describe("usageSwitchStart", () => {
  it.each(["off", "OFF", " off\n"])(
    "starts off when the installer wrote %j",
    value => {
      expect(usageSwitchStart({ NEXTLY_USAGE_DATA_START: value })).toBe(false);
    }
  );

  it.each([undefined, "", "on", "no", "false", "0"])(
    "starts on for %j",
    value => {
      expect(usageSwitchStart({ NEXTLY_USAGE_DATA_START: value })).toBe(true);
    }
  );
});

describe("usageLock", () => {
  it.each([
    [{ DO_NOT_TRACK: "1" }, "DO_NOT_TRACK"],
    [{ DO_NOT_TRACK: "true" }, "DO_NOT_TRACK"],
    [{ NEXTLY_TELEMETRY_DISABLED: "1" }, "NEXTLY_TELEMETRY_DISABLED"],
    [{ NEXTLY_TELEMETRY_DISABLED: "TRUE" }, "NEXTLY_TELEMETRY_DISABLED"],
    // Both set: the usage-data package's guard names DO_NOT_TRACK.
    [{ DO_NOT_TRACK: "1", NEXTLY_TELEMETRY_DISABLED: "1" }, "DO_NOT_TRACK"],
  ])("locks on %j, naming %s", async (env, variable) => {
    expect(await usageLock(env)).toBe(variable);
  });

  it.each([
    {},
    { NEXTLY_TELEMETRY_DISABLED: "0" },
    { DO_NOT_TRACK: "false" },
    { NEXTLY_TELEMETRY_DISABLED: "" },
    { CI: "1" },
    { NODE_ENV: "test" },
    { VITEST: "true" },
    // The installer's answer sets where the switch starts, and never locks it.
    { NEXTLY_USAGE_DATA_START: "off" },
  ])("does not lock on %j", async env => {
    expect(await usageLock(env)).toBeNull();
  });
});

describe("readUsageSwitch", () => {
  it("reads an unset switch as on, never changed", async () => {
    expect(await readUsageSwitch(fakeMeta(), {})).toEqual({
      enabled: true,
      lockedBy: null,
      changedAt: null,
      via: null,
    });
  });

  it("reads an unset switch as off where the installer said no", async () => {
    const read = await readUsageSwitch(fakeMeta(), {
      NEXTLY_USAGE_DATA_START: "off",
    });
    expect(read.enabled).toBe(false);
  });

  it("reads the stored switch, with when and how it changed and no one's id", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        changeId: "seeded",
        enabled: false,
        changedAt: AT.toISOString(),
        changedBy: PERSON,
        via: "settings",
      },
    });
    const read = await readUsageSwitch(meta, {});
    expect(read).toEqual({
      enabled: false,
      lockedBy: null,
      changedAt: AT.toISOString(),
      via: "settings",
    });
  });

  it("reports a lock beside the stored choice, never folded into it", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        changeId: "seeded",
        enabled: true,
        changedAt: AT.toISOString(),
        changedBy: PERSON,
        via: "settings",
      },
    });
    const read = await readUsageSwitch(meta, { DO_NOT_TRACK: "1" });
    expect(read.enabled).toBe(true);
    expect(read.lockedBy).toBe("DO_NOT_TRACK");
  });

  it("reads a stored value it does not recognise as never changed", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.enabled]: "yes" });
    expect(await readUsageSwitch(meta, {})).toMatchObject({
      enabled: true,
      changedAt: null,
    });
  });
});

describe("changeUsageSwitch", () => {
  it.each([
    [{ DO_NOT_TRACK: "1" }, true],
    [{ DO_NOT_TRACK: "1" }, false],
    [{ NEXTLY_TELEMETRY_DISABLED: "true" }, true],
    [{ NEXTLY_TELEMETRY_DISABLED: "true" }, false],
  ])(
    "refuses while %j locks it, turning it to %s, before any write",
    async (env, enabled) => {
      const meta = fakeMeta();
      const deps = depsFor(meta);
      const refusal = await changeUsageSwitch(deps, {
        enabled,
        actor: PERSON,
        env,
        now: AT,
      }).catch((error: unknown) => error);
      expect(NextlyError.is(refusal)).toBe(true);
      expect((refusal as NextlyError).code).toBe("CONFLICT");
      expect((refusal as NextlyError).publicMessage).toContain(
        Object.keys(env)[0]
      );
      expect(deps.opened.transactions).toBe(0);
      expect(storedSwitch(meta)).toBeUndefined();
      expect(deps.recordChange).not.toHaveBeenCalled();
    }
  );

  it("turns it off, storing when, by whom and how, and records the change in the same transaction", async () => {
    const meta = fakeMeta();
    const deps = depsFor(meta);
    const result = await changeUsageSwitch(deps, {
      enabled: false,
      actor: PERSON,
      env: {},
      now: AT,
    });
    expect(result).toEqual({
      changed: true,
      state: {
        enabled: false,
        lockedBy: null,
        changedAt: AT.toISOString(),
        via: "settings",
      },
    });
    expect(storedSwitch(meta)).toEqual({
      changeId: expect.any(String),
      enabled: false,
      changedAt: AT.toISOString(),
      changedBy: { type: "user", id: "user-1" },
      via: "settings",
    });
    expect(deps.recordChange).toHaveBeenCalledTimes(1);
    expect(deps.recordChange).toHaveBeenCalledWith(PERSON, TX);
    // Every read and write ran on the transaction.
    expect(meta.executors.every(executor => executor === TX)).toBe(true);
  });

  it("turns a stored switch back on, from the value it read", async () => {
    const meta = fakeMeta();
    const deps = depsFor(meta);
    await changeUsageSwitch(deps, {
      enabled: false,
      actor: PERSON,
      env: {},
      now: AT,
    });
    const later = new Date("2026-12-09T10:00:00.000Z");
    const result = await changeUsageSwitch(deps, {
      enabled: true,
      actor: { type: "user", id: "user-2" },
      env: {},
      now: later,
    });
    expect(result.changed).toBe(true);
    expect(storedSwitch(meta)).toMatchObject({
      enabled: true,
      changedAt: later.toISOString(),
      changedBy: { type: "user", id: "user-2" },
    });
    expect(meta.compareAndSet).toHaveBeenCalledTimes(1);
    expect(deps.recordChange).toHaveBeenCalledTimes(2);
  });

  it("changes and records nothing when the switch already reads as asked", async () => {
    const meta = fakeMeta();
    const deps = depsFor(meta);
    // Unset reads as on.
    const result = await changeUsageSwitch(deps, {
      enabled: true,
      actor: PERSON,
      env: {},
      now: AT,
    });
    expect(result).toEqual({
      changed: false,
      state: { enabled: true, lockedBy: null, changedAt: null, via: null },
    });
    expect(storedSwitch(meta)).toBeUndefined();
    expect(deps.recordChange).not.toHaveBeenCalled();
  });

  it("changes nothing when another request moved it the same way first", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        changeId: "seeded",
        enabled: true,
        changedAt: AT.toISOString(),
        changedBy: PERSON,
        via: "settings",
      },
    });
    const deps = depsFor(meta);
    // The other request's write lands between this one's read and its own.
    meta.compareAndSet.mockImplementationOnce(async (key: string) => {
      meta.rows.set(
        key,
        JSON.stringify({
          changeId: "other",
          enabled: false,
          changedAt: AT.toISOString(),
          changedBy: { type: "user", id: "other" },
          via: "settings",
        })
      );
      return false;
    });
    const result = await changeUsageSwitch(deps, {
      enabled: false,
      actor: PERSON,
      env: {},
      now: AT,
    });
    expect(result.changed).toBe(false);
    expect(deps.recordChange).not.toHaveBeenCalled();
  });

  it("records one change when two first changes of an unset switch race in the same instant", async () => {
    // Nothing to lock while the row is absent, and the same clock reading
    // gives both the same record: whether a request's own insert landed must
    // not be judged by the stored value matching what it meant to write.
    const meta = fakeMeta();
    const deps = depsFor(meta);
    const change = () =>
      changeUsageSwitch(deps, {
        enabled: false,
        actor: PERSON,
        env: {},
        now: AT,
      });
    const results = await Promise.all([change(), change()]);
    expect(meta.insertIfAbsent).toHaveBeenCalledTimes(2);
    expect(results.filter(result => result.changed)).toHaveLength(1);
    expect(deps.recordChange).toHaveBeenCalledTimes(1);
    expect(storedSwitch(meta)).toMatchObject({ enabled: false });
  });

  it("refuses when another request moved it the other way first", async () => {
    const meta = fakeMeta({
      [USAGE_META_KEYS.enabled]: {
        changeId: "seeded",
        enabled: true,
        changedAt: AT.toISOString(),
        changedBy: PERSON,
        via: "settings",
      },
    });
    const deps = depsFor(meta);
    meta.compareAndSet.mockImplementationOnce(async (key: string) => {
      meta.rows.set(key, JSON.stringify({ moved: "elsewhere" }));
      return false;
    });
    const refusal = await changeUsageSwitch(deps, {
      enabled: false,
      actor: PERSON,
      env: {},
      now: AT,
    }).catch((error: unknown) => error);
    expect((refusal as NextlyError).code).toBe("CONFLICT");
    expect(deps.recordChange).not.toHaveBeenCalled();
  });
});
