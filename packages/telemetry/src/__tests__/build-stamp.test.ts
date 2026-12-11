import { describe, expect, it } from "vitest";

import { openToolsUsage } from "../index.js";

import { MACHINE_ID, recordingFetch } from "./usage-helpers.js";

// Where an unreleased build's usage data goes. This source is the workspace's
// own, which no release's publish step has stamped, so it is the unreleased
// build every checkout, packed tarball and linked app runs. What a stamped
// build does is proven on the stamped text itself, by the publish step's
// tests (scripts/release/stamp-usage-build.test.mjs).

async function projectFor(env: Record<string, string | undefined>) {
  const recorder = recordingFetch();
  const session = openToolsUsage({
    source: "cli",
    nextlyVersion: "1.2.3",
    distinctId: MACHINE_ID,
    machineEnabled: true,
    env,
    fetch: recorder.fetch,
  });
  session.capture("command_run", {
    command: "schema pull",
    alias: false,
    environment: "local",
  });
  await session.flush();
  return (recorder.calls[0]?.body as { project: string }).project;
}

describe("an unreleased build's usage data", () => {
  it("goes to the test project with no variable set", async () => {
    expect(await projectFor({})).toBe("test");
  });

  it("goes to the test project whatever NEXTLY_TELEMETRY_PROJECT says", async () => {
    for (const value of ["production", "PRODUCTION", "", "release"]) {
      expect(await projectFor({ NEXTLY_TELEMETRY_PROJECT: value })).toBe(
        "test"
      );
    }
  });
});
