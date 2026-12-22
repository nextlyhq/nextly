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

/** A meta store kept in a map, with the reads and writes the choices use. */
function memoryMeta() {
  const entries = new Map<string, unknown>();
  return {
    entries,
    getEntry: async <T>(key: string) =>
      entries.has(key)
        ? { present: true as const, value: entries.get(key) as T }
        : { present: false as const },
    upsert: async (key: string, value: unknown) => {
      entries.set(key, value);
    },
    delete: async (key: string) => {
      entries.delete(key);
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
