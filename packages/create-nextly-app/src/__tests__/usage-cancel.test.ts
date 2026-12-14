/**
 * The guided setup's ways of stopping before anything is created, through
 * the real program on a fake terminal: usage data turned off on the review
 * and then a cancel or a failed create sends nothing more, its closing
 * `install_failed` included; a cancel at the review writes no project
 * folder and sends what a cancel sends; and a cancel with `--no-telemetry`
 * writes no folder and makes no request at all.
 */
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { run } from "./flags-harness";
import {
  REVIEW,
  drive,
  freshTerminal,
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
  startReceiver,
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
  dir = await makeWorkdir("nextly-usage-cancel-");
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
 * A guided run (not a dry run, which sends nothing) on the test's terminal,
 * its requests going to the recording fetch unless a receiver's `endpoint`
 * is given, in which case they go over a real socket to it.
 */
async function guidedRun(args: string[], steps: Step[], endpoint?: string) {
  const driver = drive(steps);
  const result = await withDriver(
    run(args, {
      cwd: work,
      tty: true,
      usage: usageDeps({
        settingsFolder: settings,
        ...(endpoint ? { endpoint } : { fetch: network.fetch }),
      }),
    }),
    driver
  );
  return { result, screens: driver.screens };
}

/** The first question a new blank site with its name given asks. */
const FIRST = "◆ Where will the site run?";
/** What the review says once its usage row has been turned off. */
const TURNED_OFF =
  "Usage data: off, saved on this machine. Turn it back on: npx nextly telemetry enable";
/** The events sent before the review: the start and each of the four sections. */
const BEFORE_REVIEW = [
  "install_started",
  "install_step",
  "install_step",
  "install_step",
  "install_step",
];

describe("usage data turned off on the review, then the run stops", () => {
  // The two ways a run stops after the review: a cancel there (Ctrl+C,
  // exit 130), and Create project with a start that can't be copied (exit
  // 1). Either way the closing install_failed is the one event the off
  // switch has to hold back, since it is captured after the "change".
  const ENDINGS: [string, string[], string, number][] = [
    ["a cancel at the review", HERMETIC, KEYS.ctrlC, 130],
    [
      "a failed create",
      ["--local-template", "/nonexistent-zq", "--no-skills"],
      KEYS.enter,
      1,
    ],
  ];
  for (const [name, flags, key, code] of ENDINGS) {
    it(`${name}: no install_failed, and no request once it is off`, async () => {
      const screensAtRequest: string[] = [];
      network.onRequest = () => {
        screensAtRequest.push(term.screen());
      };
      const { result } = await guidedRun(
        ["my-site", "--start", "blank", ...flags],
        [
          { on: FIRST, keys: [KEYS.tab] },
          { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
          { on: TURNED_OFF, keys: [key] },
        ]
      );
      expect(result.code, result.stderr).toBe(code);
      // What was sent before the "change" stays sent; nothing after it.
      expect(names(network.events())).toEqual(BEFORE_REVIEW);
      for (const screen of screensAtRequest) {
        expect(screen).not.toContain(TURNED_OFF);
      }
    });
  }
});

describe("a failed create with usage data left on", () => {
  // The control for the off case above: the same start that can't be copied,
  // with no "change", does send the closing install_failed, at create_files.
  // So the off case's silence comes from the switch, not from a create
  // failure that never reports.
  it("sends install_failed at create_files", async () => {
    const { result } = await guidedRun(
      [
        "my-site",
        "--start",
        "blank",
        "--local-template",
        "/nonexistent-zq",
        "--no-skills",
      ],
      [
        { on: FIRST, keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(1);
    const events = network.events();
    expect(names(events)).toEqual([...BEFORE_REVIEW, "install_failed"]);
    expect(events.at(-1)?.properties).toMatchObject({ step: "create_files" });
  });
});

describe("a cancel at the review", () => {
  // Nothing is created until Create project: the review's cancel leaves the
  // working folder as it was, ends with the interrupted code, and sends
  // the start, every section and one install_failed for the cancel.
  it("writes no project folder, exits 130 and sends install_failed cancelled once", async () => {
    const { result } = await guidedRun(
      ["my-site", "--start", "blank", ...HERMETIC],
      [
        { on: FIRST, keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.ctrlC] },
      ]
    );
    expect(result.code, result.stderr).toBe(130);
    expect(await readdir(work)).toEqual([]);
    // The events of a cancel at the review are pinned in the guided usage
    // tests; here the closing one is enough to tie the empty folder to it.
    expect(network.events().at(-1)?.properties).toMatchObject({
      step: "review",
      error_code: "cancelled",
    });
  });

  // --no-telemetry opens no session, so a cancel has nothing to send: a
  // receiver on this machine sees no connection, the global fetch is never
  // called, and the working folder is left as it was.
  it("with --no-telemetry writes no project folder and makes no request at all", async () => {
    const receiver = await startReceiver();
    // Refused rather than passed through, so a broken switch fails here
    // without a request ever leaving the machine.
    const global = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("no network in tests"));
    try {
      const { result } = await guidedRun(
        ["my-site", "--start", "blank", "--no-telemetry", ...HERMETIC],
        [
          { on: FIRST, keys: [KEYS.tab] },
          { on: REVIEW, keys: [KEYS.ctrlC] },
        ],
        receiver.endpoint
      );
      expect(result.code, result.stderr).toBe(130);
      expect(await readdir(work)).toEqual([]);
      // The receiver is where a session opened by mistake would send; the
      // global fetch is the sender's fallback when none is given.
      expect(receiver.connections()).toBe(0);
      expect(global).not.toHaveBeenCalled();
    } finally {
      await receiver.close();
    }
  });
});
