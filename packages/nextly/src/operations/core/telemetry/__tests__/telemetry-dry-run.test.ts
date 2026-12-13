/**
 * `nextly telemetry enable|disable|reset --dry-run` names the user-level
 * setting it would change and its new value, and leaves the setting alone:
 * the machine's store is neither opened nor written. Without the flag, each
 * makes its change and says so. None of them sends anything, which
 * `command-run-usage.test.ts` shows against a receiver. Run through the real
 * program, as the operations the list builds them from.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runProgram } from "../../__tests__/run-program";

// Every call that opens or writes the machine's store, or opens usage data, by name.
const store = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@nextlyhq/telemetry", () => ({
  readMachineUsage: () => {
    store.calls.push("readMachineUsage");
    return { enabled: true, anonymousId: "", noticeVersion: 0 };
  },
  resolveToolsUsage: () => ({ on: true }),
  saveMachineUsageOn: () => void store.calls.push("saveMachineUsageOn"),
  saveMachineUsageOff: () => void store.calls.push("saveMachineUsageOff"),
  resetMachineUsage: () => void store.calls.push("resetMachineUsage"),
  openToolsUsage: () => void store.calls.push("openToolsUsage"),
  // The run's defaults read agent detection from this module too; every run here is a person's,
  // and reading it opens no consent store.
  detectAgent: () => ({ run_by: "person" }),
}));

beforeEach(() => {
  store.calls = [];
});
afterEach(() => vi.restoreAllMocks());

describe("nextly telemetry --dry-run", () => {
  it.each([
    {
      name: "enable",
      steps: ["Set telemetry to enabled for this user"],
      done: "Telemetry enabled. Thanks for helping improve Nextly.",
      real: ["saveMachineUsageOn"],
    },
    {
      name: "disable",
      steps: ["Set telemetry to disabled for this user"],
      done: "Telemetry disabled.",
      real: ["saveMachineUsageOff"],
    },
    {
      name: "reset",
      steps: [
        "Set a new anonymous telemetry ID for this user",
        "Set telemetry to enabled for this user",
        "Set the first-run telemetry notice to show again",
      ],
      done: "Telemetry consent reset. The first-run notice will show again.",
      real: ["resetMachineUsage"],
    },
  ])(
    "$name names the setting it would change and leaves the store alone",
    async ({ name, steps, done, real }) => {
      const dry = await runProgram(["telemetry", name, "--dry-run"]);
      expect(dry.code).toBe(0);
      expect(store.calls).toEqual([]);
      const lines = dry.stdout.split("\n");
      expect(lines[0]).toBe("Dry run: nothing was changed.");
      expect(lines.filter(line => line.startsWith("  - "))).toEqual(
        steps.map(step => `  - ${step}`)
      );

      // Without the flag, the same command makes its change, and says it once done.
      const ran = await runProgram(["telemetry", name]);
      expect(ran.code).toBe(0);
      expect(store.calls).toEqual(real);
      expect(ran.stdout).toBe(`${done}\n`);
    }
  );

  it.each([
    ["enable", "change"],
    ["disable", "change"],
    // Undo can't bring the old anonymous ID back.
    ["reset", "critical"],
  ])(
    "%s --dry-run --json writes one document holding its %s plan, and opens no store",
    async (name, level) => {
      const run = await runProgram(["telemetry", name, "--dry-run", "--json"]);
      expect(run.code).toBe(0);
      expect(store.calls).toEqual([]);
      const document = JSON.parse(run.stdout) as {
        operation: string;
        plan: { level: string; steps: string[] } | null;
      };
      expect(document.operation).toBe(`telemetry.${name}`);
      expect(document.plan?.level).toBe(level);
      expect(document.plan?.steps.length).toBeGreaterThan(0);
    }
  );
});
