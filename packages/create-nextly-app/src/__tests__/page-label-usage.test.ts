/**
 * `--from <label>` through the real program, with the run's usage data sent
 * to a fetch or a receiver of the test's own: a listed label arrives as
 * itself, anything else as `other`, none as `none`, and only ever on
 * `install_started`. What was typed never reaches a request.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import { run } from "./flags-harness";
import {
  HERMETIC,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
} from "./scaffold-harness";
import {
  names,
  recordingFetch,
  settingsIn,
  startReceiver,
  usageDeps,
  type RecordingFetch,
  type SentEvent,
} from "./usage-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);

let dir: string;
let work: string;
let settings: string;
let network: RecordingFetch;

beforeEach(async () => {
  ui.reset();
  dir = await makeWorkdir("nextly-page-label-usage-");
  work = path.join(dir, "work");
  execFileSync("mkdir", ["-p", work]);
  settings = await settingsIn(dir);
  network = recordingFetch();
  await installFakeManagers(dir);
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv(
    "npm_config_user_agent",
    "pnpm/10.18.0 npm/? node/v24.21.0 linux x64"
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** A `--yes` run of a new project. */
const YES = ["my-site", "--yes", "--start", "blank", ...HERMETIC];

/** Runs the installer with `args`, its requests going to the recording fetch. */
function runWith(args: string[], options: { endpoint?: string } = {}) {
  return run(args, {
    cwd: work,
    usage: usageDeps({
      settingsFolder: settings,
      ...(options.endpoint
        ? { endpoint: options.endpoint }
        : { fetch: network.fetch }),
    }),
  });
}

/** The page label `install_started` carried, failing unless it was sent once. */
function sentLabel(events: readonly SentEvent[]): unknown {
  const started = events.filter(sent => sent.event === "install_started");
  expect(started, names(events).join(", ")).toHaveLength(1);
  return started[0]?.properties.from;
}

describe("the label install_started carries", () => {
  it("is a listed label as given", async () => {
    const result = await runWith([...YES, "--from", "quickstart"]);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel(network.events())).toBe("quickstart");
  });

  it("is the same when the flag is written --from=label", async () => {
    const result = await runWith([...YES, "--from=readme"]);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel(network.events())).toBe("readme");
  });

  it("is other for a label not on the list", async () => {
    const result = await runWith([...YES, "--from", "pricing"]);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel(network.events())).toBe("other");
    expect(network.bodies.join("\n")).not.toContain("pricing");
  });

  it("is other for an email address, which reaches no request", async () => {
    const receiver = await startReceiver();
    try {
      const result = await runWith([...YES, "--from", "someone@example.com"], {
        endpoint: receiver.endpoint,
      });
      expect(result.code, result.stderr).toBe(0);
      const events = receiver.events();
      expect(names(events)).toContain("install_completed");
      expect(sentLabel(events)).toBe("other");
      const sent = JSON.stringify(events);
      for (const part of ["someone@example.com", "someone", "example.com"]) {
        expect(sent).not.toContain(part);
      }
    } finally {
      await receiver.close();
    }
  });

  it("is none when no --from is given", async () => {
    const result = await runWith(YES);
    expect(result.code, result.stderr).toBe(0);
    expect(sentLabel(network.events())).toBe("none");
  });
});

describe("only install_started carries it", () => {
  it("sends the label with no other event", async () => {
    const result = await runWith([...YES, "--from", "quickstart"]);
    expect(result.code, result.stderr).toBe(0);
    const events = network.events();
    expect(names(events)).toEqual([
      "install_started",
      "install_step",
      "install_step",
      "install_step",
      "install_step",
      "install_completed",
    ]);
    for (const sent of events.slice(1)) {
      expect(sent.properties, sent.event).not.toHaveProperty("from");
      expect(JSON.stringify(sent.properties), sent.event).not.toContain(
        "quickstart"
      );
    }
  });

  it("is never sent from a run that sends nothing", async () => {
    // The dry run first: --no-telemetry saves "off" on this machine.
    for (const flag of ["--dry-run", "--no-telemetry"]) {
      const result = await runWith([...YES, flag, "--from", "quickstart"]);
      expect(result.code, `${flag}: ${result.stderr}`).toBe(0);
    }
    expect(network.bodies).toEqual([]);
  });
});
