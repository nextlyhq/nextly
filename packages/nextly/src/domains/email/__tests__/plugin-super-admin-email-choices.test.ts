/**
 * The owners' choice to turn a plugin's email to them off: on by default,
 * one key per event turned off (so one plugin's or event's choice never
 * touches another's), and a change that moves nothing reported as such.
 */
import { describe, expect, it } from "vitest";

import {
  setSuperAdminEmailEnabled,
  superAdminEmailTurnedOff,
  turnedOffKey,
} from "../plugin-super-admin-email-choices";

/**
 * A meta store kept in a map, with the reads and writes the choices use. Each
 * call yields before it acts, as a database round trip does, so two choices
 * made at once interleave.
 */
function memoryMeta() {
  const entries = new Map<string, unknown>();
  const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  return {
    entries,
    getEntry: async <T>(key: string) => {
      await tick();
      return entries.has(key)
        ? { present: true as const, value: entries.get(key) as T }
        : { present: false as const };
    },
    upsert: async (key: string, value: unknown) => {
      await tick();
      entries.set(key, value);
    },
    insertIfAbsent: async (key: string, value: unknown) => {
      await tick();
      if (!entries.has(key)) entries.set(key, value);
    },
    delete: async (key: string) => {
      await tick();
      entries.delete(key);
    },
    deleteIfEquals: async (key: string, expected: unknown) => {
      await tick();
      if (
        !entries.has(key) ||
        JSON.stringify(entries.get(key)) !== JSON.stringify(expected)
      ) {
        return false;
      }
      entries.delete(key);
      return true;
    },
  };
}

describe("turning a plugin's email to the owners off", () => {
  it("is on until turned off, and on again once turned back on", async () => {
    const meta = memoryMeta();
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "changed")).toBe(
      false
    );
    expect(
      await setSuperAdminEmailEnabled(meta, {
        plugin: "@acme/ai",
        event: "changed",
        enabled: false,
      })
    ).toBe(true);
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "changed")).toBe(
      true
    );
    expect(
      await setSuperAdminEmailEnabled(meta, {
        plugin: "@acme/ai",
        event: "changed",
        enabled: true,
      })
    ).toBe(true);
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "changed")).toBe(
      false
    );
    expect(meta.entries.size).toBe(0);
  });

  it("turns off one plugin's one event, never another's", async () => {
    const meta = memoryMeta();
    await setSuperAdminEmailEnabled(meta, {
      plugin: "@acme/ai",
      event: "changed",
      enabled: false,
    });
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "rotated")).toBe(
      false
    );
    expect(await superAdminEmailTurnedOff(meta, "@acme/other", "changed")).toBe(
      false
    );
    // A name and event that join to the same text are still two keys.
    expect(turnedOffKey("a", "b-c")).not.toBe(turnedOffKey("a-b", "c"));
  });

  it("reports one change for two owners making the same choice at once", async () => {
    const meta = memoryMeta();
    const off = { plugin: "@acme/ai", event: "changed", enabled: false };
    const [first, second] = await Promise.all([
      setSuperAdminEmailEnabled(meta, off),
      setSuperAdminEmailEnabled(meta, off),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "changed")).toBe(
      true
    );
    const on = { ...off, enabled: true };
    const [third, fourth] = await Promise.all([
      setSuperAdminEmailEnabled(meta, on),
      setSuperAdminEmailEnabled(meta, on),
    ]);
    expect([third, fourth].filter(Boolean)).toHaveLength(1);
    expect(await superAdminEmailTurnedOff(meta, "@acme/ai", "changed")).toBe(
      false
    );
  });

  it("reports a choice that moves nothing", async () => {
    const meta = memoryMeta();
    expect(
      await setSuperAdminEmailEnabled(meta, {
        plugin: "@acme/ai",
        event: "changed",
        enabled: true,
      })
    ).toBe(false);
  });

  it("keeps a key short whatever the plugin's name", () => {
    expect(turnedOffKey("@acme/" + "x".repeat(200), "changed").length).toBe(
      "plugin-super-admin-email-off:".length + 64
    );
  });
});
