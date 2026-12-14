import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createConsentStore } from "../consent.js";
import {
  markMachineNoticeShown,
  readMachineUsage,
  resetMachineUsage,
  resolveToolsUsage,
  saveMachineUsageOff,
  saveMachineUsageOn,
} from "../index.js";

// The machine's own setting, kept in the same store `nextly telemetry`
// uses. Each test gets a store of its own in a temporary folder.

let cwd = "";
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "nextly-machine-usage-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("the machine's usage-data setting", () => {
  it("starts on, with a random machine id", () => {
    const machine = readMachineUsage({ cwd });
    expect(machine.enabled).toBe(true);
    expect(machine.anonymousId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps the same machine id between runs", () => {
    expect(readMachineUsage({ cwd }).anonymousId).toBe(
      readMachineUsage({ cwd }).anonymousId
    );
  });

  it("saves off, and the next run reads it as a person's no", () => {
    const before = readMachineUsage({ cwd });
    saveMachineUsageOff({ cwd });
    const after = readMachineUsage({ cwd });
    expect(after).toEqual({
      enabled: false,
      anonymousId: before.anonymousId,
      noticeVersion: 0,
    });
    expect(
      resolveToolsUsage({ env: {}, machineEnabled: after.enabled })
    ).toEqual({ on: false, reason: "machine-setting", personSaidNo: true });
  });

  it("saves on again, keeping the machine id", () => {
    const before = readMachineUsage({ cwd });
    saveMachineUsageOff({ cwd });
    saveMachineUsageOn({ cwd });
    expect(readMachineUsage({ cwd })).toMatchObject({
      enabled: true,
      anonymousId: before.anonymousId,
    });
  });

  it("starts afresh on reset: a new id, on, and no notice shown", () => {
    const before = readMachineUsage({ cwd });
    saveMachineUsageOff({ cwd });
    markMachineNoticeShown(2, { cwd });
    resetMachineUsage({ cwd });
    const after = readMachineUsage({ cwd });
    expect(after.anonymousId).not.toBe(before.anonymousId);
    expect(after).toMatchObject({ enabled: true, noticeVersion: 0 });
  });
});

describe("the notice version a machine has seen", () => {
  it("is 0 on a new machine", () => {
    expect(readMachineUsage({ cwd }).noticeVersion).toBe(0);
  });

  it("is 1 on a machine that saw only the first notice, which had no version", () => {
    // As the first notice left the store: a time, and no version.
    const store = createConsentStore({ cwd });
    store.writeRaw(
      JSON.stringify({
        telemetry: {
          anonymousId: "c".repeat(64),
          salt: "d".repeat(32),
          enabled: true,
          notifiedAt: 1_764_000_000_000,
        },
      })
    );
    expect(readMachineUsage({ cwd })).toEqual({
      enabled: true,
      anonymousId: "c".repeat(64),
      noticeVersion: 1,
    });
  });

  it("is the version last marked shown", () => {
    markMachineNoticeShown(2, { cwd });
    expect(readMachineUsage({ cwd }).noticeVersion).toBe(2);
  });
});
