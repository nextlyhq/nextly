/**
 * The installer as its own process, as an agent or a script runs it: no
 * terminal, both streams piped, the person's settings folder moved into the
 * test's, and debug mode on, so each event is printed on standard error
 * where it would have been sent and nothing leaves the machine. The notice
 * comes first on standard error and standard output holds only the JSON
 * document; `--no-telemetry` prints no event; Ctrl+C during the dependency
 * install records the cancel and exits with the interrupted code.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runChild } from "./flags-harness";
import {
  HERMETIC,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
} from "./scaffold-harness";
import { startReceiver } from "./usage-harness";

let dir: string;
let work: string;
let env: Record<string, string>;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-usage-child-");
  work = path.join(dir, "work");
  const home = path.join(dir, "home");
  await mkdir(work);
  await mkdir(home);
  await installFakeManagers(dir);
  env = {
    // The settings folder is the test's: every platform's base moved.
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    APPDATA: path.join(home, "AppData"),
    // On, whatever runs the tests: no CI marker, no off switch.
    CI: "",
    GITHUB_ACTIONS: "",
    DO_NOT_TRACK: "",
    NEXTLY_TELEMETRY_DISABLED: "",
    NEXTLY_TELEMETRY_DEBUG: "1",
    npm_config_user_agent: "pnpm/10.18.0 npm/? node/v24.21.0 linux x64",
  };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** The start of each line debug mode prints, whichever project it names. */
const DEBUG =
  /^nextly usage data \(debug, not sent, project (?:test|production)\): /;
const YES = ["my-site", "--yes", "--start", "blank", ...HERMETIC];

/** The events debug mode printed, in order. */
function printedEvents(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter(line => DEBUG.test(line))
    .map(line => line.replace(DEBUG, "").split(" ")[0] ?? "");
}

describe("with no terminal", () => {
  it("says the notice on standard error before the first event; standard output is the JSON document", async () => {
    const result = await runChild([...YES, "--json"], { cwd: work, env });
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stderr.split("\n");
    const notice = lines.indexOf(
      "Nextly sends anonymous usage data. Turn it off: --no-telemetry or NEXTLY_TELEMETRY_DISABLED=1"
    );
    const firstEvent = lines.findIndex(line => DEBUG.test(line));
    expect(notice).toBeGreaterThanOrEqual(0);
    expect(firstEvent).toBeGreaterThan(notice);
    expect(printedEvents(result.stderr)).toEqual([
      "install_started",
      "install_step",
      "install_step",
      "install_step",
      "install_step",
      "install_completed",
    ]);
    const document = JSON.parse(result.stdout) as {
      result: { usageData: string };
    };
    expect(document.result.usageData).toBe("on");
  }, 60_000);

  it("--no-telemetry prints no event at all, and says it is off", async () => {
    const result = await runChild([...YES, "--no-telemetry", "--json"], {
      cwd: work,
      env,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).not.toMatch(/nextly usage data \(debug/);
    expect(result.stderr).toContain(
      "Usage data is off, and saved off on this machine."
    );
    expect(
      (JSON.parse(result.stdout) as { result: { usageData: string } }).result
        .usageData
    ).toBe("off");
  }, 60_000);
});

/** The properties of the one `install_failed` debug mode printed. */
function failedProperties(stderr: string): Record<string, unknown> {
  const failed = stderr
    .split("\n")
    .filter(line => DEBUG.test(line))
    .map(line => line.replace(DEBUG, ""))
    .filter(event => event.startsWith("install_failed "));
  expect(failed, stderr).toHaveLength(1);
  const json = (failed[0] ?? "").slice("install_failed ".length);
  return JSON.parse(json) as Record<string, unknown>;
}

describe("a stop with no terminal", () => {
  it("records a refusal for missing answers as answers_missing at the review, not as a failure", async () => {
    // No --start, --db or --agents, and no --yes: the run cannot ask for
    // them, so it refuses before anything is written.
    const result = await runChild(["my-site", ...HERMETIC], {
      cwd: work,
      env,
    });
    expect(result.code).toBe(1);
    // The refusal itself, so the event below is the one it recorded.
    expect(`${result.stdout}${result.stderr}`).toContain(
      "There is no terminal to ask on, and these answers were not given:"
    );
    expect(failedProperties(result.stderr)).toMatchObject({
      step: "review",
      error_code: "answers_missing",
    });
    expect(printedEvents(result.stderr)).not.toContain("install_completed");
  }, 60_000);

  it("still records a failed dependency install with its own code", async () => {
    const result = await runChild(YES, {
      cwd: work,
      env: { ...env, FAKE_PM_FAIL_WITH: "no registry" },
    });
    expect(result.code).toBe(1);
    expect(failedProperties(result.stderr)).toMatchObject({
      step: "install_dependencies",
      error_code: "install_failed",
    });
  }, 60_000);
});

describe("Ctrl+C while the dependencies install", () => {
  // Node cannot send a child SIGINT on Windows: `child.kill("SIGINT")` there
  // ends the process at once, as SIGKILL would, so the installer's own Ctrl+C
  // handler never runs and the process has no exit code to report. This runs
  // only where a signal reaches that handler.
  it.skipIf(process.platform === "win32")(
    "records the cancel at that step, then exits with 130",
    async () => {
      let interrupted = false;
      const result = await runChild(
        ["my-site", "--yes", "--start", "blank", ...HERMETIC],
        {
          cwd: work,
          env: { ...env, FAKE_PM_HANG_MS: "8000" },
          onOutput: (text, child) => {
            if (!interrupted && text.includes("Installing dependencies")) {
              interrupted = true;
              child.kill("SIGINT");
            }
          },
        }
      );
      expect(interrupted).toBe(true);
      expect(result.code).toBe(130);
      const failed = result.stderr
        .split("\n")
        .find(
          line =>
            DEBUG.test(line) &&
            line.replace(DEBUG, "").startsWith("install_failed")
        );
      expect(failed).toContain('"step":"install_dependencies"');
      expect(failed).toContain('"error_code":"cancelled"');
      expect(printedEvents(result.stderr)).not.toContain("install_completed");
    },
    60_000
  );
});

/**
 * Every request the child makes to Nextly's ingest address goes to the
 * receiver this names instead, through the child's own global fetch, which
 * the sender calls: no usage data leaves the machine. Anything else the run
 * fetches goes where it was going.
 */
const TO_RECEIVER = `
const receiver = new URL(process.env.NEXTLY_TEST_RECEIVER);
const send = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const to = new URL(String(url instanceof Request ? url.url : url));
  if (to.host !== "telemetry.nextlyhq.com") return send(url, init);
  to.protocol = receiver.protocol;
  to.host = receiver.host;
  return send(to, init);
};
`;

describe("Ctrl+C while the dependencies install, sending for real", () => {
  // Not on Windows, for the reason given in the Ctrl+C run above.
  it.skipIf(process.platform === "win32")(
    "the cancel reaches the address before the process exits with 130",
    async () => {
      const receiver = await startReceiver();
      try {
        let interrupted = false;
        const { NEXTLY_TELEMETRY_DEBUG: _debug, ...sending } = env;
        const result = await runChild(
          ["my-site", "--yes", "--start", "blank", ...HERMETIC],
          {
            cwd: work,
            env: {
              ...sending,
              NEXTLY_TELEMETRY_DEBUG: "",
              NEXTLY_TEST_RECEIVER: receiver.endpoint,
              FAKE_PM_HANG_MS: "8000",
            },
            preload: TO_RECEIVER,
            onOutput: (text, child) => {
              if (!interrupted && text.includes("Installing dependencies")) {
                interrupted = true;
                child.kill("SIGINT");
              }
            },
          }
        );
        const exitedAt = Date.now();
        expect(interrupted).toBe(true);
        expect(result.code).toBe(130);
        expect(result.stderr).not.toMatch(/nextly usage data \(debug/);
        const failed = receiver
          .arrivals()
          .find(({ event }) => event === "install_failed");
        expect(failed?.at).toBeLessThanOrEqual(exitedAt);
        expect(
          receiver.events().find(sent => sent.event === "install_failed")
            ?.properties
        ).toMatchObject({
          step: "install_dependencies",
          error_code: "cancelled",
        });
        expect(receiver.events().map(sent => sent.event)).not.toContain(
          "install_completed"
        );
      } finally {
        await receiver.close();
      }
    },
    60_000
  );
});

describe("a receiver that never answers, sending for real", () => {
  it("the process still ends by itself about 2 s after its closing event, with its own code", async () => {
    const receiver = await startReceiver({ silent: true });
    try {
      const { NEXTLY_TELEMETRY_DEBUG: _debug, ...sending } = env;
      const result = await runChild(YES, {
        cwd: work,
        env: {
          ...sending,
          NEXTLY_TELEMETRY_DEBUG: "",
          NEXTLY_TEST_RECEIVER: receiver.endpoint,
        },
        preload: TO_RECEIVER,
      });
      const exitedAt = Date.now();
      expect(result.code, result.stderr).toBe(0);
      // Every send reached the receiver and none was answered. The end
      // waited its 2 seconds from the closing event, then gave up on them all
      // rather than leaving their sockets to hold the process open.
      const closing = receiver
        .arrivals()
        .find(({ event }) => event === "install_completed");
      expect(closing, JSON.stringify(receiver.arrivals())).toBeDefined();
      expect(exitedAt - (closing?.at ?? 0)).toBeLessThan(3500);
    } finally {
      await receiver.close();
    }
  }, 60_000);
});
