/**
 * Where the new project's "Share anonymous usage data" switch starts: off
 * for each way a person says no, on for a run that was off only because it
 * ran in CI or a deploy build. Each case is the guard's own decision for
 * that environment, read through the run the installer opens.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { saveMachineUsageOff } from "@nextlyhq/telemetry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startInstall } from "../usage-data/run";
import { switchStartsOff } from "../usage-data/start-switch";

import { recordingFetch, usageDeps } from "./usage-harness";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nextly-start-switch-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The run the installer opens with `env` and the flag, and its .env lines. */
function runWith(env: Record<string, string>, noTelemetry = false) {
  const network = recordingFetch();
  const usage = startInstall(
    { version: "0.0.2-alpha.84", noTelemetry, terminal: false, asks: false },
    {
      ...usageDeps({
        settingsFolder: dir,
        env,
        fetch: network.fetch,
        said: [],
      }),
    }
  );
  void usage.end();
  return { usage, startsOff: switchStartsOff(usage.state), network };
}

describe("a person's no starts the switch off", () => {
  for (const [name, env] of [
    ["DO_NOT_TRACK=1", { DO_NOT_TRACK: "1" }],
    ["NEXTLY_TELEMETRY_DISABLED=true", { NEXTLY_TELEMETRY_DISABLED: "true" }],
    ["DO_NOT_TRACK in CI", { DO_NOT_TRACK: "1", CI: "true" }],
  ] as const) {
    it(name, () => {
      const run = runWith(env);
      expect(run.startsOff).toBe(true);
      // The install ID is kept beside the "no", as for every project.
      expect(run.usage.envLines()).toEqual({
        installId: run.usage.installId,
        startOff: true,
      });
    });
  }

  it("the machine's own setting", () => {
    saveMachineUsageOff({ cwd: dir });
    const run = runWith({});
    expect(run.usage.state).toMatchObject({ reason: "machine-setting" });
    expect(run.startsOff).toBe(true);
  });

  it("--no-telemetry", () => {
    const run = runWith({}, true);
    expect(run.usage.state).toMatchObject({ reason: "no-telemetry" });
    expect(run.startsOff).toBe(true);
    expect(run.usage.envLines()).toEqual({
      installId: run.usage.installId,
      startOff: true,
    });
    expect(run.usage.installId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("the review's row turned off", () => {
    const run = runWith({});
    expect(run.startsOff).toBe(false);
    run.usage.turnOff();
    expect(switchStartsOff(run.usage.state)).toBe(true);
    // The install ID is kept all the same; nothing more is sent with it.
    expect(run.usage.envLines()).toEqual({
      installId: run.usage.installId,
      startOff: true,
    });
  });
});

describe("off only because of where it ran leaves the switch on", () => {
  for (const [name, env] of [
    ["CI", { CI: "true" }],
    ["GitHub Actions", { GITHUB_ACTIONS: "true" }],
    ["a Vercel build", { VERCEL: "1" }],
  ] as const) {
    it(name, () => {
      const run = runWith(env);
      expect(run.usage.state.on).toBe(false);
      expect(run.startsOff).toBe(false);
      // The install ID alone: no one said no.
      expect(run.usage.envLines()).toEqual({
        installId: run.usage.installId,
        startOff: false,
      });
    });
  }

  it("and a run that is on keeps its install ID alone too", () => {
    const run = runWith({});
    expect(run.usage.state.on).toBe(true);
    expect(run.startsOff).toBe(false);
    expect(run.usage.envLines()).toEqual({
      installId: run.usage.installId,
      startOff: false,
    });
    expect(run.usage.installId).toMatch(/^[0-9a-f]{32}$/);
  });
});
