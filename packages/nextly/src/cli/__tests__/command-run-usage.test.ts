/**
 * Every `nextly` run sends one `command_run`, as real processes show it:
 *
 * - under the command's own name (an alias under the name it stands for, with
 *   the alias flag), a content command by its generic shape, a plugin's by its
 *   package name only for Nextly's own plugins, a mistyped word as `unknown`,
 *   and never a string a project chose, a flag or a value;
 * - with its duration, its exit code (each of 0, 1, 2, 3, 4, 5 and 130), its
 *   stable error code when it failed, a person or an agent, and the
 *   environment of the database it used;
 * - on every ending: a command's own `process.exit`, ending on its own, a
 *   thrown failure, a refusal of the words typed, a stopped command's exit and
 *   Ctrl+C, each reaching a receiver before the process is gone, and within 2
 *   seconds of the end when the receiver never answers;
 * - never while any off rule holds, and never from `nextly telemetry`;
 * - after the notice, once per notice version on a machine.
 *
 * The runs use a test entry point (`helpers/usage-fixture-cli.ts`) that goes
 * through the CLI's own `runCli` with commands added that end each way. Each
 * run's settings folder is the test's own: HOME and every platform's base
 * are moved, so nothing here can write this machine's own setting.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CI_MARKERS,
  DEPLOY_BUILD_MARKERS,
  TOOLS_NOTICE_VERSION,
  markMachineNoticeShown,
} from "@nextlyhq/telemetry";
import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asPerson } from "./helpers/person-environment";
import { ENTRY_ENV, NEXTLY_RUN_TIMEOUT, entryArgs } from "./helpers/run-nextly";
import { MARKER } from "./helpers/usage-fixture-marker";

const FIXTURE = fileURLToPath(
  new URL("./helpers/usage-fixture-cli.ts", import.meta.url)
);
const NEXTLY = fileURLToPath(new URL("../nextly.ts", import.meta.url));
const PRELOAD = pathToFileURL(
  fileURLToPath(
    new URL("./helpers/usage-receiver-preload.mjs", import.meta.url)
  )
).href;

/** The start of each line debug mode prints, whichever project it names. */
const DEBUG_PREFIX =
  /^nextly usage data \(debug, not sent, project (?:test|production)\): /;

/** The base properties every CLI event carries, beside its own. */
const BASE = [
  "source",
  "catalog_version",
  "nextly_version",
  "run_by",
  "os",
  "arch",
  "package_manager",
  "node_major",
];

let dir: string;
let home: string;

/** The folders a run's settings live under, all moved into the test's own. */
function settingsEnv(): Record<string, string> {
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
  };
}

/**
 * The environment a run starts from: this process's, with the settings
 * folders moved, nothing that turns usage data off or marks an agent, no
 * database, and the receiver redirect loaded.
 */
function baseEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...ENTRY_ENV,
    ...settingsEnv(),
    NODE_OPTIONS: `--import=${PRELOAD}`,
    NODE_ENV: undefined,
    DO_NOT_TRACK: undefined,
    NEXTLY_TELEMETRY_DISABLED: undefined,
    NEXTLY_TELEMETRY_DEBUG: undefined,
    NEXTLY_TELEMETRY_PROJECT: undefined,
    NEXTLY_TEST_USAGE_RECEIVER: undefined,
    NEXTLY_ENV: undefined,
    DATABASE_URL: undefined,
    DB_DIALECT: undefined,
    npm_config_user_agent: undefined,
  };
  for (const names of [
    ...Object.values(CI_MARKERS),
    ...Object.values(DEPLOY_BUILD_MARKERS),
  ]) {
    for (const name of names) env[name] = undefined;
  }
  const person = asPerson(process.env);
  for (const name of Object.keys(process.env)) {
    if (!(name in person)) env[name] = undefined;
  }
  return env;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** When the process was gone (`Date.now()`). */
  closedAt: number;
  /** When standard error said the line Ctrl+C waited for, where one did. */
  interruptedAt?: number;
}

/**
 * Runs `args` through `entry` (the test entry point unless said) in the
 * test's folder with `env` over the base. With `interruptOn`, sends Ctrl+C's
 * signal once standard error says it.
 */
function run(
  args: string[],
  env: Record<string, string | undefined> = {},
  options: { entry?: string; interruptOn?: string } = {}
): Promise<Run> {
  // This process's own, with every variable the base or the test names set
  // or, given as `undefined`, removed.
  const merged: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries({ ...baseEnv(), ...env })) {
    if (value === undefined) delete merged[name];
    else merged[name] = value;
  }
  return new Promise(settle => {
    const child = spawn(
      process.execPath,
      [...entryArgs(options.entry ?? FIXTURE), ...args],
      {
        cwd: dir,
        env: merged,
        timeout: NEXTLY_RUN_TIMEOUT,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    let stdout = "";
    let stderr = "";
    let interruptedAt: number | undefined;
    child.stdout.setEncoding("utf8").on("data", chunk => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
      if (
        options.interruptOn &&
        interruptedAt === undefined &&
        stderr.includes(options.interruptOn)
      ) {
        interruptedAt = Date.now();
        child.kill("SIGINT");
      }
    });
    child.on("close", status =>
      settle({ status, stdout, stderr, closedAt: Date.now(), interruptedAt })
    );
  });
}

/** Each `command_run` debug mode printed, in order. */
function printedEvents(stderr: string): Record<string, unknown>[] {
  return stderr
    .split("\n")
    .filter(line => DEBUG_PREFIX.test(line))
    .map(line => line.replace(DEBUG_PREFIX, ""))
    .filter(event => event.startsWith("command_run "))
    .map(
      event =>
        JSON.parse(event.slice("command_run ".length)) as Record<
          string,
          unknown
        >
    );
}

/** The one `command_run` a debug run printed. */
async function debugRun(
  args: string[],
  env: Record<string, string | undefined> = {},
  options: { entry?: string; interruptOn?: string } = {}
): Promise<{ result: Run; event: Record<string, unknown> }> {
  const result = await run(
    args,
    { NEXTLY_TELEMETRY_DEBUG: "1", ...env },
    options
  );
  const events = printedEvents(result.stderr);
  expect(events, result.stderr).toHaveLength(1);
  return { result, event: events[0] ?? {} };
}

interface Receiver {
  endpoint: string;
  connections(): number;
  /** Each `command_run` received, with when its request arrived whole. */
  events(): { at: number; properties: Record<string, unknown> }[];
  close(): Promise<void>;
}

/**
 * A receiver on this machine for the ingest address; `silent` never answers,
 * and `stallFirst` neither reads nor answers its first request, as a
 * connection that has not got through yet, and counts nothing from it.
 */
async function startReceiver(
  silent = false,
  stallFirst = false
): Promise<Receiver> {
  const received: { at: number; body: string }[] = [];
  let connections = 0;
  let requests = 0;
  const server: Server = createServer((req, res) => {
    requests += 1;
    if (stallFirst && requests === 1) return;
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      received.push({ at: Date.now(), body: raw });
      if (!silent) res.end("{}");
    });
  });
  server.on("connection", () => (connections += 1));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/`,
    connections: () => connections,
    events: () =>
      received.flatMap(({ at, body }) =>
        (
          JSON.parse(body) as {
            batch: { event: string; properties: Record<string, unknown> }[];
          }
        ).batch
          .filter(each => each.event === "command_run")
          .map(each => ({ at, properties: each.properties }))
      ),
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Marks this test's machine as having seen the current notice, as the run reads it. */
function noticeAlreadySeen(): void {
  for (const [name, value] of Object.entries(settingsEnv())) {
    vi.stubEnv(name, value);
  }
  markMachineNoticeShown(TOOLS_NOTICE_VERSION);
  vi.unstubAllEnvs();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-command-run-"));
  home = join(dir, "home");
  mkdirSync(home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// A test can only send Ctrl+C where the platform has POSIX signals. On
// Windows, Node's `child.kill("SIGINT")` ends the child at once with no exit
// code, and a real Ctrl+C comes from the console, which a test cannot
// produce; those cases run on Linux and macOS.
const CAN_SEND_CTRL_C = process.platform !== "win32";

describe("the event's name, and what it never carries", () => {
  it(
    "names a command as registered, carries only the catalog's properties, and no flag",
    async () => {
      const { event, result } = await debugRun([
        "--verbose",
        "--cwd",
        dir,
        "exit-with",
        "0",
      ]);
      expect(result.status).toBe(0);
      expect(event).toMatchObject({
        command: "exit-with",
        alias: false,
        environment: "none",
        exit_code: 0,
        run_by: "person",
        source: "cli",
      });
      expect(Object.keys(event).sort()).toEqual(
        [
          ...BASE,
          "command",
          "alias",
          "environment",
          "duration_ms",
          "exit_code",
        ].sort()
      );
      expect(typeof event.duration_ms).toBe("number");
      // No folder given on the command line, and none of the earlier properties.
      expect(JSON.stringify(event)).not.toContain(dir);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "names an alias by the command it stands for, with the alias flag",
    async () => {
      const { event } = await debugRun(["sync", "--dry-run"]);
      expect(event).toMatchObject({ command: "db:sync", alias: true });
      const { event: own } = await debugRun(["db:sync", "--dry-run"]);
      expect(own).toMatchObject({ command: "db:sync", alias: false });
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a renamed command by its new name, with the alias flag, when its old name runs",
    async () => {
      const { event } = await debugRun(["widgets:list"]);
      expect(event).toMatchObject({ command: "widgets list", alias: true });
      const { event: own } = await debugRun(["widgets", "list"]);
      expect(own).toMatchObject({ command: "widgets list", alias: false });
    },
    2 * NEXTLY_RUN_TIMEOUT
  );

  it(
    "names a content command by its shape, and plugins' commands by Nextly's own package names only",
    async () => {
      const runs = await Promise.all([
        debugRun(["content", MARKER, "create"]),
        debugRun(["seo", "audit"]),
        debugRun([MARKER, "list"]),
      ]);
      expect(runs.map(({ event }) => event.command)).toEqual([
        "content create",
        "@nextlyhq/plugin-seo",
        "plugin command",
      ]);
      for (const { result } of runs) {
        const line = result.stderr
          .split("\n")
          .find(each => DEBUG_PREFIX.test(each));
        expect(line).not.toContain(MARKER);
      }
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each([
    ["", undefined],
    // Its configuration is read for a collection of that name before the word is refused.
    [" inside a project", "export default { collections: [] };\n"],
  ])(
    "names a mistyped word unknown, without the word%s",
    async (_where, config) => {
      if (config !== undefined) {
        writeFileSync(join(dir, "nextly.config.ts"), config);
      }
      const { event, result } = await debugRun(
        ["migrat"],
        {},
        { entry: NEXTLY }
      );
      expect(result.status).toBe(1);
      expect(event).toMatchObject({
        command: "unknown",
        alias: false,
        exit_code: 1,
        error_code: "UNKNOWN_COMMAND",
      });
      expect(JSON.stringify(event)).not.toContain("migrat");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "sends a failure's stable code, never its message",
    async () => {
      const { event, result } = await debugRun(["throw"]);
      expect(result.status).toBe(1);
      expect(event).toMatchObject({
        command: "throw",
        exit_code: 1,
        error_code: "UNEXPECTED_ERROR",
      });
      expect(JSON.stringify(event)).not.toContain(MARKER);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "marks an agent's run, and names the agent",
    async () => {
      const { event } = await debugRun(["exit-with", "0"], {
        AI_AGENT: "claude",
      });
      expect(event).toMatchObject({ run_by: "agent", agent: "claude" });
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("the exit code", () => {
  it.each([0, 1, 2, 3, 4, 5, 130])(
    "%i, from a command's own process.exit",
    async code => {
      const { event, result } = await debugRun(["exit-with", String(code)]);
      expect(result.status).toBe(code);
      expect(event.exit_code).toBe(code);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "a code a command set before ending on its own",
    async () => {
      const { event, result } = await debugRun(["end-with", "3"]);
      expect(result.status).toBe(3);
      expect(event.exit_code).toBe(3);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(!CAN_SEND_CTRL_C)(
    "130 for Ctrl+C",
    async () => {
      const { event, result } = await debugRun(
        ["wait"],
        {},
        { interruptOn: "fixture: running" }
      );
      expect(result.status).toBe(130);
      expect(event).toMatchObject({ command: "wait", exit_code: 130 });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "130 for a stopped command's own exit",
    async () => {
      const { event, result } = await debugRun(["stopped"]);
      expect(result.status).toBe(130);
      expect(event).toMatchObject({ command: "stopped", exit_code: 130 });
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "2 for a run refused before it opens a database, with the refusal's code",
    async () => {
      const { event, result } = await debugRun(
        ["migrate:status"],
        {
          DB_DIALECT: "postgresql",
          DATABASE_URL: "file:./data/nextly.db",
        },
        { entry: NEXTLY }
      );
      expect(result.status).toBe(2);
      expect(event).toMatchObject({
        command: "migrate:status",
        exit_code: 2,
      });
      expect(event.error_code).toMatch(/^[A-Z_]+$/);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a failure answered as JSON", () => {
  it(
    "still sends the failure's stable code",
    async () => {
      const { event, result } = await debugRun(
        ["migrate:status", "--json"],
        {
          DB_DIALECT: "postgresql",
          DATABASE_URL: "file:./data/nextly.db",
        },
        { entry: NEXTLY }
      );
      expect(result.status).toBe(2);
      expect(() => JSON.parse(result.stdout) as unknown).not.toThrow();
      expect(event).toMatchObject({ command: "migrate:status", exit_code: 2 });
      expect(event.error_code).toMatch(/^[A-Z_]+$/);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("the environment of the command's target", () => {
  it.each([
    [{ DATABASE_URL: "file:./data/nextly.db" }, "local"],
    [
      { DATABASE_URL: "file:./data/nextly.db", NEXTLY_ENV: "staging" },
      "staging",
    ],
    [
      {
        DATABASE_URL: "postgresql://db.invalid:5432/shop",
        DB_DIALECT: "postgresql",
      },
      "production",
    ],
  ] as const)(
    "%o is %s",
    async (env, environment) => {
      // The run fails on its missing configuration once its first line has
      // named the database, which is the database the run reached.
      const { event } = await debugRun(["migrate:status"], env, {
        entry: NEXTLY,
      });
      expect(event.environment).toBe(environment);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a run that prints only its errors", () => {
  it(
    "reports the environment of the database it used",
    async () => {
      const { event } = await debugRun(
        ["--quiet", "migrate:status"],
        { DATABASE_URL: "file:./data/nextly.db" },
        { entry: NEXTLY }
      );
      expect(event.environment).toBe("local");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "reports it for a watcher's start too",
    async () => {
      const { event } = await debugRun(
        ["--quiet", "db:sync", "--watch"],
        { DATABASE_URL: "file:./data/nextly.db" },
        { entry: NEXTLY }
      );
      expect(event).toMatchObject({
        command: "db:sync",
        environment: "local",
      });
      expect(event).not.toHaveProperty("exit_code");
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a command that runs until it is stopped", () => {
  it.skipIf(!CAN_SEND_CTRL_C)(
    "sends its event when it starts, without an exit code, and nothing when stopped",
    async () => {
      const { event, result } = await debugRun(
        ["serve"],
        {},
        { interruptOn: "fixture: running" }
      );
      expect(result.status).toBe(130);
      expect(event).toMatchObject({ command: "serve", alias: false });
      expect(event).not.toHaveProperty("exit_code");
      expect(event).not.toHaveProperty("duration_ms");
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("every ending sends before the process is gone", () => {
  let receiver: Receiver;
  afterEach(async () => {
    await receiver.close();
  });

  it.each(
    (
      [
        ["a command's own process.exit", ["exit-with", "1"], {}, 1],
        ["ending on its own", ["end-with", "0"], {}, 0],
        ["a thrown failure", ["throw"], {}, 1],
        ["a refusal of the words typed", ["migrat"], { entry: NEXTLY }, 1],
        ["a stopped command's exit", ["stopped"], {}, 130],
        ["Ctrl+C", ["wait"], { interruptOn: "fixture: running" }, 130],
      ] as const
    ).filter(([name]) => CAN_SEND_CTRL_C || name !== "Ctrl+C")
  )(
    "%s",
    async (_name, args, options, code) => {
      receiver = await startReceiver();
      noticeAlreadySeen();
      const result = await run(
        [...args],
        { NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint },
        options
      );
      expect(result.status, result.stderr).toBe(code);
      const events = receiver.events();
      expect(events).toHaveLength(1);
      expect(events[0]?.properties.exit_code).toBe(code);
      expect(events[0]?.at).toBeLessThanOrEqual(result.closedAt);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.each([
    ["a command's own process.exit", ["exit-with", "1"], 1],
    ["ending on its own", ["end-with", "0"], 0],
  ] as const)(
    "%s ends within 2 seconds of sending when the receiver never answers, saying nothing",
    async (_name, args, code) => {
      receiver = await startReceiver(true);
      noticeAlreadySeen();
      const result = await run([...args], {
        NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
      });
      expect(result.status).toBe(code);
      const events = receiver.events();
      expect(events).toHaveLength(1);
      expect(result.closedAt - (events[0]?.at ?? 0)).toBeLessThan(2500);
      expect(result.stderr).not.toMatch(/usage|telemetry|fetch/i);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "ends with its own code and says nothing with no network",
    async () => {
      receiver = await startReceiver();
      noticeAlreadySeen();
      const result = await run(["exit-with", "3"], {
        NEXTLY_TEST_USAGE_RECEIVER: "offline",
      });
      expect(result.status).toBe(3);
      expect(result.stderr).not.toMatch(/usage|telemetry|fetch/i);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a command that runs until it is stopped, sending", () => {
  let receiver: Receiver;
  afterEach(async () => {
    await receiver.close();
  });

  it.skipIf(!CAN_SEND_CTRL_C)(
    "has sent its event before it runs, so stopping it leaves no send half done",
    async () => {
      receiver = await startReceiver();
      noticeAlreadySeen();
      const result = await run(
        ["serve"],
        { NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint },
        { interruptOn: "fixture: running" }
      );
      expect(result.status).toBe(130);
      const events = receiver.events();
      expect(events).toHaveLength(1);
      expect(events[0]?.properties).toMatchObject({ command: "serve" });
      expect(events[0]?.properties).not.toHaveProperty("exit_code");
      expect(events[0]?.at).toBeLessThanOrEqual(result.interruptedAt ?? 0);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it.skipIf(!CAN_SEND_CTRL_C)(
    "still runs when its event cannot get through, and never sends it twice",
    async () => {
      receiver = await startReceiver(false, true);
      noticeAlreadySeen();
      const result = await run(
        ["serve"],
        { NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint },
        { interruptOn: "fixture: running" }
      );
      expect(result.status).toBe(130);
      expect(receiver.events()).toEqual([]);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("off means no connection at all", () => {
  let receiver: Receiver;
  beforeEach(async () => {
    receiver = await startReceiver();
  });
  afterEach(async () => {
    await receiver.close();
  });

  it.each([
    ["DO_NOT_TRACK", { DO_NOT_TRACK: "1" }],
    ["NEXTLY_TELEMETRY_DISABLED", { NEXTLY_TELEMETRY_DISABLED: "true" }],
    ["a CI run", { CI: "1" }],
    ["a deploy build", { VERCEL: "1" }],
  ] as const)(
    "%s",
    async (_name, env) => {
      const result = await run(["exit-with", "1"], {
        ...env,
        NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
      });
      expect(result.status).toBe(1);
      expect(receiver.connections()).toBe(0);
      expect(result.stderr).not.toContain("Anonymous usage data");
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "the project's own environment files, for a mistyped command too",
    async () => {
      writeFileSync(join(dir, ".env"), "DO_NOT_TRACK=1\n");
      const result = await run(
        ["migrat"],
        {
          NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
        },
        { entry: NEXTLY }
      );
      expect(result.status).toBe(1);
      const command = await run(["exit-with", "1"], {
        NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
      });
      expect(command.status).toBe(1);
      expect(receiver.connections()).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "this machine's own setting, after `nextly telemetry disable`",
    async () => {
      const disabled = await run(["telemetry", "disable"], {
        NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
      });
      expect(disabled.stdout).toContain("Telemetry disabled.");
      const result = await run(["exit-with", "1"], {
        NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
      });
      expect(result.status).toBe(1);
      expect(receiver.connections()).toBe(0);
      const status = await run(["telemetry", "status"]);
      expect(status.stdout).toContain(
        "Telemetry is off: it is turned off on this machine"
      );
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "never from `nextly telemetry`, whose enable, disable and reset send no last event, refused or not",
    async () => {
      // On for every run here until the last, `disable`; the refused runs
      // come while it is still on, so only their being silent keeps them quiet.
      for (const [words, code] of [
        [["telemetry", "status"], 0],
        [["telemetry", "status", "--json"], 0],
        [["telemetry", "enable"], 0],
        [["telemetry", "reset"], 0],
        // Refused by Commander before any action: a flag it does not take (every command takes
        // `--json`).
        [["telemetry", "disable", "--no-such-flag"], 1],
        [["telemetry", "enabel"], 1],
        [["telemetry", "disable"], 0],
      ] as const) {
        const result = await run([...words], {
          NEXTLY_TEST_USAGE_RECEIVER: receiver.endpoint,
        });
        expect(result.status, result.stderr).toBe(code);
      }
      expect(receiver.connections()).toBe(0);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("the notice", () => {
  it(
    "is shown once on a machine that saw version 1, on standard error, before the event",
    async () => {
      // The settings file a release from before notice versions left once its
      // notice was shown: a time, and no version.
      for (const [name, value] of Object.entries(settingsEnv())) {
        vi.stubEnv(name, value);
      }
      const folder = nextlySettingsFolder();
      vi.unstubAllEnvs();
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "config.json"),
        JSON.stringify({
          telemetry: {
            anonymousId: "e".repeat(64),
            salt: "f".repeat(32),
            enabled: true,
            notifiedAt: 1_764_000_000_000,
          },
        })
      );

      const first = await run(["exit-with", "0"], {
        NEXTLY_TELEMETRY_DEBUG: "1",
      });
      expect(first.stdout).not.toContain("Anonymous usage data");
      const lines = first.stderr.split("\n");
      const notice = lines.indexOf("Anonymous usage data");
      const event = lines.findIndex(line => DEBUG_PREFIX.test(line));
      expect(notice, first.stderr).toBeGreaterThanOrEqual(0);
      expect(event).toBeGreaterThan(notice);
      expect(
        lines.filter(line => line === "Anonymous usage data")
      ).toHaveLength(1);

      const second = await run(["exit-with", "0"], {
        NEXTLY_TELEMETRY_DEBUG: "1",
      });
      expect(second.stderr).not.toContain("Anonymous usage data");
      expect(printedEvents(second.stderr)).toHaveLength(1);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
