/**
 * `nextly telemetry status` says whether usage data is on for a command run
 * here, and which rule decided, in text and as the one JSON document
 * (`nextly.telemetry.status/1`): each rule, and on. Run through the real
 * program, as the operation the list builds it from. The machine's setting is
 * the test's own (HOME and every platform's base moved), so nothing here reads
 * or writes this machine's.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { saveMachineUsageOff } from "@nextlyhq/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runProgram } from "../../__tests__/run-program";

let home: string;

/** No rule on: every off variable, CI and deploy marker the runner may set, removed. */
const CLEAR = {
  DO_NOT_TRACK: undefined,
  NEXTLY_TELEMETRY_DISABLED: undefined,
  NEXTLY_OUTPUT: undefined,
  CI: undefined,
  CONTINUOUS_INTEGRATION: undefined,
  GITHUB_ACTIONS: undefined,
  VERCEL: undefined,
} as const;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-telemetry-status-"));
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    ...CLEAR,
  })) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const CASES = [
  {
    rule: "on",
    set: () => {},
    text: "Telemetry is on: no rule turns it off. What is sent: https://nextlyhq.com/docs/telemetry",
    result: { on: true, reason: null, because: null },
  },
  {
    rule: "DO_NOT_TRACK",
    set: () => vi.stubEnv("DO_NOT_TRACK", "1"),
    text: "Telemetry is off: DO_NOT_TRACK is set.",
    result: {
      on: false,
      reason: "DO_NOT_TRACK",
      because: "DO_NOT_TRACK is set",
    },
  },
  {
    rule: "NEXTLY_TELEMETRY_DISABLED",
    set: () => vi.stubEnv("NEXTLY_TELEMETRY_DISABLED", "true"),
    text: "Telemetry is off: NEXTLY_TELEMETRY_DISABLED is set.",
    result: {
      on: false,
      reason: "NEXTLY_TELEMETRY_DISABLED",
      because: "NEXTLY_TELEMETRY_DISABLED is set",
    },
  },
  {
    rule: "the machine's own setting",
    set: () => saveMachineUsageOff(),
    text: "Telemetry is off: it is turned off on this machine (nextly telemetry enable turns it on).",
    result: {
      on: false,
      reason: "machine-setting",
      because:
        "it is turned off on this machine (nextly telemetry enable turns it on)",
    },
  },
  {
    rule: "CI",
    set: () => vi.stubEnv("GITHUB_ACTIONS", "true"),
    text: "Telemetry is off: this run is in CI.",
    result: { on: false, reason: "ci", because: "this run is in CI" },
  },
  {
    rule: "a deploy build",
    set: () => vi.stubEnv("VERCEL", "1"),
    text: "Telemetry is off: this run is a deploy build on a hosting platform.",
    result: {
      on: false,
      reason: "deploy-build",
      because: "this run is a deploy build on a hosting platform",
    },
  },
];

/** The lines `nextly <args>` wrote to standard output. */
async function printed(args: readonly string[]): Promise<string[]> {
  const run = await runProgram(args);
  expect(run.code).toBe(0);
  return run.stdout.split("\n").filter(line => line !== "");
}

describe("nextly telemetry status", () => {
  it.each(CASES)("$rule, in text", async ({ set, text }) => {
    set();
    expect(await printed(["telemetry", "status"])).toEqual([text]);
  });

  it.each(CASES)("$rule, as JSON", async ({ set, result }) => {
    set();
    const lines = await printed(["telemetry", "status", "--json"]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      schema: "nextly.telemetry.status/1",
      command: "telemetry status",
      ok: true,
      exitCode: 0,
      result,
      errors: [],
    });
  });

  it("answers as JSON under NEXTLY_OUTPUT=json too", async () => {
    vi.stubEnv("NEXTLY_OUTPUT", "json");
    const lines = await printed(["telemetry", "status"]);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      result: { on: true },
    });
  });

  it("names a person's rule before where the run is", async () => {
    vi.stubEnv("CI", "1");
    vi.stubEnv("DO_NOT_TRACK", "1");
    expect(await printed(["telemetry", "status"])).toEqual([
      "Telemetry is off: DO_NOT_TRACK is set.",
    ]);
  });
});
