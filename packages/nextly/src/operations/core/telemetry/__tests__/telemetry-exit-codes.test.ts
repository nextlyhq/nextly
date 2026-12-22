/**
 * The exit codes the telemetry group ends with, one case each, run through the real program: 0
 * when it did its work, 1 when it could not run (this machine's setting can't be written, or the
 * input is not one it takes), and 2 when refused on a door it does not run on (`--site`). Each is
 * in the group's declarations: the shared codes, and none of its own.
 *
 * What would separate a correct group from a plausible broken one: a setting that could not be
 * written reported as done (exit 0); a refused door read as a failure (exit 1) or let through to
 * the setting; a code a run ends with that no declaration names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHARED_EXIT_CODES } from "../../../definition";
import { runProgram } from "../../__tests__/run-program";
import { TELEMETRY_OPERATIONS } from "../index";

/** Every call that writes the machine's store, by name, and whether writing it fails. */
const store = vi.hoisted(() => ({ calls: [] as string[], fails: false }));

vi.mock("@nextlyhq/telemetry", () => {
  const write = (name: string) => () => {
    store.calls.push(name);
    if (store.fails) throw new Error("EACCES: permission denied");
  };
  return {
    readMachineUsage: () => ({
      enabled: true,
      anonymousId: "",
      noticeVersion: 0,
    }),
    resolveToolsUsage: () => ({ on: true }),
    saveMachineUsageOn: write("saveMachineUsageOn"),
    saveMachineUsageOff: write("saveMachineUsageOff"),
    resetMachineUsage: write("resetMachineUsage"),
    openToolsUsage: () => {},
    // Every run here is a person's.
    detectAgent: () => ({ run_by: "person" }),
  };
});

beforeEach(() => {
  store.calls = [];
  store.fails = false;
});
afterEach(() => vi.restoreAllMocks());

const VERBS = ["status", "enable", "disable", "reset"] as const;

describe("the telemetry group's exit codes", () => {
  it.each(VERBS)("telemetry %s ends with 0 once done", async verb => {
    const run = await runProgram(["telemetry", verb]);
    expect(run.code, run.stderr).toBe(0);
  });

  it.each(["enable", "disable", "reset"] as const)(
    "telemetry %s ends with 1 where this machine's setting can't be written, in text and in the document",
    async verb => {
      store.fails = true;

      const text = await runProgram(["telemetry", verb]);
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("EACCES");

      const json = await runProgram(["telemetry", verb, "--json"]);
      expect(json.code).toBe(1);
      const document = JSON.parse(json.stdout) as { ok: boolean };
      expect(document.ok).toBe(false);
    }
  );

  it.each(VERBS)(
    "telemetry %s ends with 1 for input it does not take, writing nothing",
    async verb => {
      const run = await runProgram(["telemetry", verb, "--data", "[]"]);
      expect(run.code).toBe(1);
      expect(store.calls).toEqual([]);
    }
  );

  it.each(VERBS)(
    "telemetry %s refuses --site, since it is this machine's own setting: 2, writing nothing",
    async verb => {
      const run = await runProgram(["telemetry", verb, "--site", "shop"]);
      expect(run.code).toBe(2);
      expect(store.calls).toEqual([]);
    }
  );

  it.each(TELEMETRY_OPERATIONS.map(op => [op.id, op] as const))(
    "%s declares each code it ends with",
    (_id, op) => {
      const declared = new Set([
        ...Object.keys(SHARED_EXIT_CODES).map(Number),
        ...op.exitCodes.map(code => code.code),
      ]);
      expect([0, 1, 2].filter(code => !declared.has(code))).toEqual([]);
    }
  );
});
