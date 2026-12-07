/**
 * Usage data in the guided setup on a terminal, through the real program:
 * the start line before the first question and before any request, each
 * section sent as it is answered, a cancel at each question in turn and at
 * the review, the review's usage row ("Usage data: on · change"), reached
 * with Up from Create project, turning it off for the rest of the run, and
 * an address that can't be reached saying nothing on the screen.
 */
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { readMachineUsage } from "@nextlyhq/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { run } from "./flags-harness";
import {
  REVIEW,
  drive,
  freshTerminal,
  reviewOf,
  type Step,
  withDriver,
} from "./questions-harness";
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
  usageDeps,
  type RecordingFetch,
} from "./usage-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);

let dir: string;
let work: string;
let settings: string;
let network: RecordingFetch;
let term: ReturnType<typeof freshTerminal>;

beforeEach(async () => {
  ui.reset();
  term = freshTerminal();
  dir = await makeWorkdir("nextly-usage-guided-");
  work = path.join(dir, "work");
  await mkdir(work);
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

/**
 * A guided run (not a dry run, which sends nothing) on the test's terminal.
 * The lines said about usage data are drawn on that terminal too, so their
 * place among the questions can be read.
 */
async function guidedRun(
  args: string[],
  steps: Step[],
  fetch: typeof globalThis.fetch = network.fetch
) {
  const driver = drive(steps);
  const result = await withDriver(
    run(args, {
      cwd: work,
      tty: true,
      usage: {
        ...usageDeps({ settingsFolder: settings, fetch }),
        say: line => term.output.write(`${line}\n`),
      },
    }),
    driver
  );
  return { result, screens: driver.screens };
}

const enter = (title: string): Step => ({
  on: `◆ ${title}`,
  keys: [KEYS.enter],
});

/** The questions a Website run with one coding tool asks, and each one's section. */
const WEBSITE: [string, string][] = [
  ["Project name", "project"],
  ["How do you want to start?", "project"],
  ["Where will the site run?", "hosting_and_data"],
  ["Database", "hosting_and_data"],
  ["Features", "features"],
  ["Where are uploaded images kept?", "features"],
  ["Add their permission rules?", "coding_tools"],
];
const ONE_TOOL = ["--agents", "claude-code"];

describe("the start line", () => {
  it("is the first thing on screen, before the first question and any request", async () => {
    let screenAtFirstRequest: string | undefined;
    network.onRequest = () => {
      screenAtFirstRequest ??= term.screen();
    };
    const { result, screens } = await guidedRun(ONE_TOOL, [
      { on: "◆ Project name", keys: [KEYS.ctrlC] },
    ]);
    expect(result.code).toBe(130);
    const first = screens[0]?.split("\n") ?? [];
    expect(first[0]).toBe(
      "Nextly sends anonymous usage data. Turn it off: --no-telemetry"
    );
    expect(first.findIndex(line => line.startsWith("◆ "))).toBeGreaterThan(0);
    // The first request went out with the line already on screen, and
    // before the first question was drawn.
    expect(screenAtFirstRequest?.split("\n")[0]).toBe(first[0]);
    expect(screenAtFirstRequest).not.toContain("◆ Project name");
  });
});

describe("a cancel at each question in turn", () => {
  WEBSITE.forEach(([title, section], index) => {
    it(`at "${title}": the sections finished before it, then install_failed cancelled`, async () => {
      const { result } = await guidedRun(ONE_TOOL, [
        ...WEBSITE.slice(0, index).map(([before]) => enter(before)),
        { on: `◆ ${title}`, keys: [KEYS.ctrlC] },
      ]);
      expect(result.code).toBe(130);
      const finished = [
        ...new Set(WEBSITE.slice(0, index).map(([, done]) => done)),
      ].filter(done => done !== section);
      const events = network.events();
      expect(names(events)).toEqual([
        "install_started",
        ...finished.map(() => "install_step"),
        "install_failed",
      ]);
      expect(events.slice(1, -1).map(sent => sent.properties.section)).toEqual(
        finished
      );
      expect(events.at(-1)?.properties).toMatchObject({
        step: section,
        error_code: "cancelled",
      });
    });
  });

  it("a Plugin: its two sections, and a cancel at its last question", async () => {
    const { result } = await guidedRun(
      ["my-plugin", "--start", "plugin", ...ONE_TOOL],
      [{ on: "◆ Add their permission rules?", keys: [KEYS.ctrlC] }]
    );
    expect(result.code).toBe(130);
    const events = network.events();
    expect(names(events)).toEqual([
      "install_started",
      "install_step",
      "install_failed",
    ]);
    expect(events[1]?.properties).toMatchObject({
      section: "project",
      start: "plugin",
    });
    expect(events[2]?.properties).toMatchObject({
      step: "coding_tools",
      error_code: "cancelled",
    });
  });

  it("at the review: every section, then install_failed at review", async () => {
    const { result } = await guidedRun(ONE_TOOL, [
      ...WEBSITE.map(([title]) => enter(title)),
      { on: REVIEW, keys: [KEYS.ctrlC] },
    ]);
    expect(result.code).toBe(130);
    const events = network.events();
    expect(names(events)).toEqual([
      "install_started",
      "install_step",
      "install_step",
      "install_step",
      "install_step",
      "install_failed",
    ]);
    expect(events.at(-1)?.properties).toMatchObject({
      step: "review",
      error_code: "cancelled",
    });
  });

  it("Skip to review sends the sections left on their defaults when the review opens", async () => {
    const { result } = await guidedRun(ONE_TOOL, [
      { on: "◆ Project name", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.ctrlC] },
    ]);
    expect(result.code).toBe(130);
    expect(
      network
        .events()
        .filter(sent => sent.event === "install_step")
        .map(sent => sent.properties.section)
    ).toEqual(["project", "hosting_and_data", "features", "coding_tools"]);
  });
});

describe("the review's usage row", () => {
  it("reads 'Usage data: on · change' with what usage data is, and Up from Create project reaches it", async () => {
    const { screens } = await guidedRun(ONE_TOOL, [
      { on: "◆ Project name", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.up] },
      { on: "› Usage data: on · change", keys: [KEYS.ctrlC] },
    ]);
    const review = reviewOf(screens[1] ?? "").split("\n");
    const row = review.findIndex(line => line.includes("Usage data: on"));
    expect(review[row]).toBe("    Usage data: on · change");
    expect(review[row + 1]).toBe(
      "      Anonymous: never your name, code, file paths or secrets. https://nextlyhq.com/docs/telemetry"
    );
    expect(reviewOf(screens[2] ?? "")).toContain("  › Usage data: on · change");
  });

  it("'change' turns usage data off for the rest of the run, saved on this machine and in the project", async () => {
    const { result, screens } = await guidedRun(
      ["my-site", "--start", "blank", ...HERMETIC],
      [
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        { on: "◆ Database", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
        {
          on: "Usage data: off, saved on this machine. Turn it back on: npx nextly telemetry enable",
          keys: [KEYS.enter],
        },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[3]).toContain(
      "◇ Usage data is off for the rest of this run, and saved off on this machine."
    );
    // Not focusable any more: the focus moves over the actions only.
    expect(reviewOf(screens[3] ?? "")).not.toContain("· change");
    // What was sent before the "no" stays sent; nothing after it.
    const events = network.events();
    expect(names(events)).toEqual([
      "install_started",
      "install_step",
      "install_step",
      "install_step",
      "install_step",
    ]);
    expect(readMachineUsage({ cwd: settings }).enabled).toBe(false);
    const env = await readFile(path.join(work, "my-site", ".env"), "utf8");
    expect(env).toContain("NEXTLY_USAGE_DATA_START=off");
    // The install ID is kept all the same: the one the events before the
    // "no" carried, and sent with nothing after it.
    const kept = env.match(/^NEXTLY_INSTALL_ID=([0-9a-f]{32})$/m)?.[1];
    expect(kept).toBeDefined();
    expect(new Set(events.map(sent => sent.properties.install_id))).toEqual(
      new Set([kept])
    );
    expect(
      await readFile(path.join(work, "my-site", ".env.example"), "utf8")
    ).not.toContain(kept as string);
    // The done screen names no off switch: it is off already.
    expect(ui.out.join("\n")).not.toContain("telemetry disable");
  });

  it("left on, the run ends with install_completed and the done screen names the project's off switch", async () => {
    const { result } = await guidedRun(
      ["my-site", "--start", "blank", ...HERMETIC],
      [
        { on: "◆ Where will the site run?", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(names(network.events()).at(-1)).toBe("install_completed");
    expect(ui.out.join("\n")).toContain(
      "Anonymous usage data is on. Turn it off: npx nextly telemetry disable"
    );
  });
});

describe("keys pressed as the last question closes reach the review", () => {
  /**
   * A fetch that answers each request 1.5 s late, so a send is in flight
   * while the review opens, and records each one.
   */
  function slowSend(): typeof fetch {
    return (async (url: URL | RequestInfo, init?: RequestInit) => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return network.fetch(url, init);
    }) as typeof fetch;
  }
  const LAST = "◆ Where will the site run?";
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  /** Fails, rather than hanging the suite, when the review never reads a key. */
  const within = <T>(running: Promise<T>) =>
    Promise.race([
      running,
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () =>
            reject(new Error(`no key reached the review:\n${term.screen()}`)),
          8000
        )
      ),
    ]);

  // A terminal hands over keys pressed while the process was busy in one
  // read: the answer and the next key arrive together.
  it("Ctrl+C in the same read as the last answer cancels at the review", async () => {
    const { result } = await within(
      guidedRun(
        ["my-site", "--start", "blank", ...HERMETIC],
        [{ on: LAST, keys: [KEYS.tab + KEYS.ctrlC] }],
        slowSend()
      )
    );
    expect(result.code).toBe(130);
    expect(names(network.events()).at(-1)).toBe("install_failed");
    expect(network.events().at(-1)?.properties).toMatchObject({
      step: "review",
      error_code: "cancelled",
    });
  }, 15_000);

  it("Enter in the same read as the last answer creates the project from the review", async () => {
    const { result } = await within(
      guidedRun(
        ["my-site", "--start", "blank", ...HERMETIC],
        [{ on: LAST, keys: [KEYS.tab + KEYS.enter] }],
        slowSend()
      )
    );
    expect(result.code, result.stderr).toBe(0);
    expect(names(network.events()).at(-1)).toBe("install_completed");
  }, 15_000);

  it("Ctrl+C pressed a moment after the last answer, not on the screen, cancels at the review", async () => {
    const running = guidedRun(
      ["my-site", "--start", "blank", ...HERMETIC],
      [{ on: LAST, keys: [KEYS.tab] }],
      slowSend()
    );
    // Pressed 150 ms after the question showed, while the first sends are
    // still in flight, whatever the screen shows by then.
    const pressed = (async () => {
      while (!term.screen().includes(LAST)) await pause(5);
      await pause(150);
      term.input.write(KEYS.ctrlC);
    })();
    const { result } = await within(running);
    await pressed;
    expect(result.code).toBe(130);
    expect(network.events().at(-1)?.properties).toMatchObject({
      step: "review",
      error_code: "cancelled",
    });
  }, 15_000);
});

describe("an address that can't be reached", () => {
  it("draws nothing over the questions, the review, the install or the end", async () => {
    const offline = (async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    }) as typeof fetch;
    const { result, screens } = await guidedRun(
      ["my-site", "--start", "blank", ...HERMETIC],
      [
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        { on: "◆ Database", keys: [KEYS.enter] },
        { on: "◆ Features", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ],
      offline
    );
    expect(result.code, result.stderr).toBe(0);
    const everything = [
      ...screens,
      term.screen(),
      result.stdout,
      result.stderr,
      result.shown,
    ].join("\n");
    expect(everything).not.toMatch(
      /fetch failed|ECONNREFUSED|TypeError|PostHog|stack/i
    );
  });
});
