/**
 * The installer's usage data through the real program, run in-process with
 * fake package managers, against a fetch or a receiver of the test's own and
 * a settings folder of its own: the line said first, each event, each way a
 * run ends, each way it is turned off, the install ID and the "no" in the
 * new project's `.env`, and what an unreachable address does (nothing, and
 * no longer than 2 seconds). The environment the run's usage data reads is
 * empty unless a case sets it, so the test runner's `CI` decides nothing.
 */
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import * as telemetry from "@nextlyhq/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { debugMode } from "../usage-data/run";

import { ui } from "./clack-recorder";
import { documentOf, run } from "./flags-harness";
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
// A failure a test asks for, at the dependency install or the env files.
const fail = vi.hoisted(() => ({
  install: undefined as Error | undefined,
  env: undefined as Error | undefined,
  /** How long the dependency install takes, failing or not. */
  installMs: 0,
}));
vi.mock("../installers/dependencies", async importOriginal => {
  const real =
    await importOriginal<typeof import("../installers/dependencies")>();
  return {
    ...real,
    installDependencies: (
      ...args: Parameters<typeof real.installDependencies>
    ) =>
      new Promise(resolve => setTimeout(resolve, fail.installMs)).then(() =>
        fail.install
          ? Promise.reject(fail.install)
          : real.installDependencies(...args)
      ),
  };
});
vi.mock("../generators/env", async importOriginal => {
  const real = await importOriginal<typeof import("../generators/env")>();
  return {
    ...real,
    generateEnv: (...args: Parameters<typeof real.generateEnv>) =>
      fail.env ? Promise.reject(fail.env) : real.generateEnv(...args),
  };
});

let dir: string;
let work: string;
let settings: string;
let network: RecordingFetch;

beforeEach(async () => {
  ui.reset();
  fail.install = undefined;
  fail.installMs = 0;
  fail.env = undefined;
  dir = await makeWorkdir("nextly-usage-installer-");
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

/** A `--yes` run of a new project, its usage data on this machine. */
const YES = ["my-site", "--yes", "--start", "blank", ...HERMETIC];

/**
 * Runs the installer with its usage data on this machine: requests go to
 * `fetch` (the recording one unless given), or, given a receiver's
 * `endpoint` and no fetch, over a real socket to that receiver.
 */
function runWith(
  args: string[],
  options: {
    env?: Record<string, string>;
    tty?: boolean;
    fetch?: typeof fetch;
    endpoint?: string;
  } = {}
) {
  const fetch = options.fetch ?? (options.endpoint ? undefined : network.fetch);
  return run(args, {
    cwd: work,
    ...(options.tty ? { tty: true } : {}),
    usage: usageDeps({
      settingsFolder: settings,
      ...(fetch ? { fetch } : {}),
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      ...(options.env ? { env: options.env } : {}),
    }),
  });
}

/** The single event named, failing if it is not there once. */
function only(events: readonly SentEvent[], event: string): SentEvent {
  const found = events.filter(sent => sent.event === event);
  expect(found, names(events).join(", ")).toHaveLength(1);
  return found[0] as SentEvent;
}

describe("a run that finishes", () => {
  it("says the line first, then sends install_started, each section and install_completed", async () => {
    const said: string[] = [];
    let saidAtFirstRequest: string[] | undefined;
    network.onRequest = () => {
      saidAtFirstRequest ??= [...said];
    };
    const result = await run(YES, {
      cwd: work,
      usage: usageDeps({
        settingsFolder: settings,
        fetch: network.fetch,
        said,
      }),
    });
    expect(result.code, result.stderr).toBe(0);
    // The line was said before anything was sent.
    expect(saidAtFirstRequest).toEqual([
      "Nextly sends anonymous usage data. Turn it off: --no-telemetry or NEXTLY_TELEMETRY_DISABLED=1",
    ]);
    const events = network.events();
    expect(names(events)).toEqual([
      "install_started",
      "install_step",
      "install_step",
      "install_step",
      "install_step",
      "install_completed",
    ]);
    expect(events[0]?.properties).toMatchObject({
      source: "installer",
      from: "none",
      terminal: false,
      run_by: "person",
    });
    expect(events.slice(1, 5).map(sent => sent.properties.section)).toEqual([
      "project",
      "hosting_and_data",
      "features",
      "coding_tools",
    ]);
    expect(only(events, "install_completed").properties).toMatchObject({
      start: "blank",
      host: "not_sure",
      database: "sqlite",
      coding_tools: [],
    });
  });

  it("sends the install ID with every event, keeps it in .env and in no file git tracks", async () => {
    const result = await runWith(YES);
    expect(result.code, result.stderr).toBe(0);
    const ids = new Set(
      network.events().map(sent => sent.properties.install_id)
    );
    expect(ids.size).toBe(1);
    const [id] = [...ids] as string[];
    expect(id).toMatch(/^[0-9a-f]{32}$/);

    const project = path.join(work, "my-site");
    const env = await readFile(path.join(project, ".env"), "utf8");
    expect(env).toContain(`NEXTLY_INSTALL_ID=${id}`);
    // A run that was on leaves the switch where it starts: no "no".
    expect(env).not.toContain("NEXTLY_USAGE_DATA_START");
    expect(env).not.toContain("NEXTLY_TELEMETRY_DISABLED");
    expect(
      await readFile(path.join(project, ".env.example"), "utf8")
    ).not.toContain(id as string);
    // Everything git would commit from the new project holds no ID.
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: project, encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    const tracked = git("ls-files").split("\n").filter(Boolean);
    expect(tracked).toContain(".env.example");
    expect(tracked).not.toContain(".env");
    for (const file of tracked) {
      expect(
        await readFile(path.join(project, file), "utf8"),
        file
      ).not.toContain(id as string);
    }
  });

  it("names the project's own off switch on the done screen, and says on in --json", async () => {
    const result = await runWith([...YES, "--json"]);
    expect(result.code, result.stderr).toBe(0);
    const document = documentOf(result);
    expect(document.result?.usageData).toBe("on");
    expect(document.result?.next).toContain(
      "Anonymous usage data is on. Turn it off: npx nextly telemetry disable"
    );
  });

  it("never sends the project's name, a language or a connection string", async () => {
    const result = await runWith([
      "zq-name-marker",
      "--yes",
      "--start",
      "blank",
      "--features",
      "languages",
      "--languages",
      "zu",
      ...HERMETIC,
    ]);
    expect(result.code, result.stderr).toBe(0);
    const sent = network.bodies.join("\n");
    expect(network.events().length).toBeGreaterThan(0);
    expect(sent).not.toContain("zq-name-marker");
    expect(sent).not.toContain('"zu"');
    expect(
      only(network.events(), "install_completed").properties.features
    ).toEqual(["languages"]);
  });
});

describe("a run that stops sends install_failed, before it exits", () => {
  /** The closing event, checked to have been sent before process.exit was called. */
  function closing(): SentEvent {
    const events = network.events();
    expect(names(events).at(-1)).toBe("install_failed");
    expect(names(events)).not.toContain("install_completed");
    return events.at(-1) as SentEvent;
  }
  /**
   * A fetch that answers each request a moment later, recording when it
   * answers: the exit must wait for the closing event's answer, not only
   * start sending it.
   */
  function slowFetch() {
    const answered = vi.fn();
    const sends = (async (url: URL | RequestInfo, init?: RequestInit) => {
      const response = await network.fetch(url, init);
      await new Promise(resolve => setTimeout(resolve, 50));
      answered();
      return response;
    }) as typeof fetch;
    return { sends, answered };
  }

  /** Every request was answered before process.exit was called. */
  function sentBeforeExit(answered: ReturnType<typeof vi.fn>): void {
    const exit = vi.mocked(process.exit).mock.invocationCallOrder[0];
    expect(exit).toBeDefined();
    expect(answered.mock.invocationCallOrder.length).toBe(
      network.bodies.length
    );
    expect(Math.max(...answered.mock.invocationCallOrder)).toBeLessThan(
      exit as number
    );
  }

  for (const [name, error, code] of [
    ["a failed install", new Error("install failed"), "install_failed"],
    [
      "no network",
      Object.assign(new Error("x"), { code: "ETIMEDOUT" }),
      "install_network",
    ],
    [
      "no permission",
      Object.assign(new Error("x"), { code: "EACCES" }),
      "install_permission",
    ],
    [
      "a full disk",
      Object.assign(new Error("x"), { code: "ENOSPC" }),
      "install_disk_full",
    ],
  ] as const) {
    it(`${name} at the dependency install: ${code}`, async () => {
      fail.install = error;
      const { sends, answered } = slowFetch();
      const result = await runWith(
        [
          "my-site",
          "--yes",
          "--start",
          "blank",
          "--local-template",
          HERMETIC[1] as string,
          "--no-skills",
        ],
        { fetch: sends }
      );
      expect(result.code).toBe(1);
      expect(closing().properties).toMatchObject({
        step: "install_dependencies",
        error_code: code,
      });
      expect(closing().properties.duration_ms).toEqual(expect.any(Number));
      sentBeforeExit(answered);
    });
  }

  it("the env files can't be written: create_files, config_generation_failed", async () => {
    fail.env = new Error("disk said no");
    const { sends, answered } = slowFetch();
    const result = await runWith(YES, { fetch: sends });
    expect(result.code).toBe(1);
    expect(closing().properties).toMatchObject({
      step: "create_files",
      error_code: "config_generation_failed",
    });
    sentBeforeExit(answered);
  });

  it("the start can't be copied: create_files", async () => {
    const { sends, answered } = slowFetch();
    const result = await runWith(
      [
        "my-site",
        "--yes",
        "--start",
        "blank",
        "--local-template",
        path.join(dir, "none"),
        "--no-skills",
      ],
      { fetch: sends }
    );
    expect(result.code).toBe(1);
    expect(closing().properties).toMatchObject({
      step: "create_files",
      error_code: "unknown",
    });
    sentBeforeExit(answered);
  });

  it("the database can't be reached: set_up_database, and no part of the string is sent", async () => {
    const { sends, answered } = slowFetch();
    const result = await runWith(
      [
        ...YES,
        "--db",
        "postgres",
        "--database-url",
        "postgresql://zq_user:zq-secret@127.0.0.1:1/zq_db",
      ],
      { fetch: sends }
    );
    expect(result.code).toBe(1);
    expect(closing().properties).toMatchObject({
      step: "set_up_database",
      error_code: "db_connection_failed",
    });
    expect(network.bodies.join("\n")).not.toMatch(/zq/);
    sentBeforeExit(answered);
  });

  it("a refusal after the line (answers missing with no terminal): review", async () => {
    const { sends, answered } = slowFetch();
    const result = await runWith(["my-site"], { fetch: sends });
    expect(result.code).toBe(1);
    expect(names(network.events())).toEqual([
      "install_started",
      "install_failed",
    ]);
    expect(closing().properties).toMatchObject({
      step: "review",
      error_code: "unknown",
    });
    sentBeforeExit(answered);
  });

  it("a refusal before the line (a bad flag) says and sends nothing", async () => {
    const said: string[] = [];
    const result = await run(["my-site", "--start", "nope"], {
      cwd: work,
      usage: usageDeps({
        settingsFolder: settings,
        fetch: network.fetch,
        said,
      }),
    });
    expect(result.code).toBe(1);
    expect(said).toEqual([]);
    expect(network.bodies).toEqual([]);
  });
});

describe("each rule that turns usage data off opens no connection", () => {
  const RULES: [string, string[], Record<string, string>][] = [
    ["DO_NOT_TRACK=1", [], { DO_NOT_TRACK: "1" }],
    [
      "NEXTLY_TELEMETRY_DISABLED=true",
      [],
      { NEXTLY_TELEMETRY_DISABLED: "true" },
    ],
    ["NEXTLY_TELEMETRY_DISABLED=1", [], { NEXTLY_TELEMETRY_DISABLED: "1" }],
    ["CI", [], { CI: "true" }],
    ["a Vercel build", [], { VERCEL: "1" }],
    ["--no-telemetry", ["--no-telemetry"], {}],
    ["--dry-run", ["--dry-run"], {}],
    // Debug mode prints each event and sends none.
    ["NEXTLY_TELEMETRY_DEBUG=1", [], { NEXTLY_TELEMETRY_DEBUG: "1" }],
  ];
  for (const [name, flags, env] of RULES) {
    it(name, async () => {
      const receiver = await startReceiver();
      const global = vi.spyOn(globalThis, "fetch");
      try {
        const result = await runWith([...YES, ...flags, "--json"], {
          env,
          endpoint: receiver.endpoint,
        });
        expect(result.code, result.stderr).toBe(0);
        expect(receiver.connections()).toBe(0);
        expect(global).not.toHaveBeenCalled();
        const debug = name.startsWith("NEXTLY_TELEMETRY_DEBUG");
        expect(documentOf(result).result?.usageData).toBe(debug ? "on" : "off");
        if (debug) {
          expect(result.stderr).toContain(
            "nextly usage data (debug, not sent): install_completed"
          );
        }
      } finally {
        await receiver.close();
      }
    });
  }

  it("an off run writes no machine setting; only --no-telemetry saves one", async () => {
    for (const env of [
      { DO_NOT_TRACK: "1" },
      { NEXTLY_TELEMETRY_DISABLED: "1" },
      { CI: "1" },
    ]) {
      const result = await runWith([...YES, "--dry-run"], { env });
      expect(result.code).toBe(0);
      const real = await runWith(
        ["other", "--yes", "--start", "blank", ...HERMETIC],
        { env }
      );
      expect(real.code, real.stderr).toBe(0);
      expect(await readdir(settings), JSON.stringify(env)).toEqual([]);
      await removeWorkdir(path.join(work, "other"));
    }
    const result = await runWith([...YES, "--no-telemetry"]);
    expect(result.code).toBe(0);
    expect(telemetry.readMachineUsage({ cwd: settings }).enabled).toBe(false);
  });
});

/**
 * The install ID in the new project's `.env`, failing unless there is
 * exactly one, and checked to be in no file git would commit.
 */
async function keptInstallId(project: string): Promise<string> {
  const env = await readFile(path.join(project, ".env"), "utf8");
  const ids = [...env.matchAll(/^NEXTLY_INSTALL_ID=([0-9a-f]{32})$/gm)];
  expect(ids, env).toHaveLength(1);
  const id = ids[0]?.[1] as string;
  expect(
    await readFile(path.join(project, ".env.example"), "utf8")
  ).not.toContain(id);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: project, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  const tracked = git("ls-files").split("\n").filter(Boolean);
  expect(tracked).toContain(".env.example");
  expect(tracked).not.toContain(".env");
  for (const file of tracked) {
    expect(
      await readFile(path.join(project, file), "utf8"),
      file
    ).not.toContain(id);
  }
  return id;
}

describe("every new project keeps its install ID in .env, outside git", () => {
  // Each way a run can go: on, a person's "no" (which adds the off answer
  // beside the ID), off only because of CI (no one's "no"), and debug mode.
  const RUNS: [
    string,
    string[],
    Record<string, string>,
    "on" | "no" | "off",
  ][] = [
    ["usage data on", [], {}, "on"],
    ["--no-telemetry", ["--no-telemetry"], {}, "no"],
    ["DO_NOT_TRACK=1", [], { DO_NOT_TRACK: "1" }, "no"],
    ["CI", [], { CI: "true" }, "off"],
    ["NEXTLY_TELEMETRY_DEBUG=1", [], { NEXTLY_TELEMETRY_DEBUG: "1" }, "off"],
  ];
  for (const [name, flags, env, kind] of RUNS) {
    it(name, async () => {
      const global = vi.spyOn(globalThis, "fetch");
      const result = await runWith([...YES, ...flags], { env });
      expect(result.code, result.stderr).toBe(0);
      const project = path.join(work, "my-site");
      const id = await keptInstallId(project);
      const text = await readFile(path.join(project, ".env"), "utf8");
      if (kind === "no") expect(text).toContain("NEXTLY_USAGE_DATA_START=off");
      else expect(text).not.toContain("NEXTLY_USAGE_DATA_START");
      if (kind === "on") {
        // Sent with every event while on, and the same ID as kept.
        const sent = new Set(
          network.events().map(event => event.properties.install_id)
        );
        expect([...sent]).toEqual([id]);
      } else {
        // An off run, debug mode included, sends nothing at all.
        expect(network.bodies).toEqual([]);
        expect(global).not.toHaveBeenCalled();
      }
    });
  }
});

describe("debug mode prints and sends nothing, all the way", () => {
  it("keeps its install ID in .env, and the done screen says nothing was sent", async () => {
    const result = await runWith([...YES, "--json"], {
      env: { NEXTLY_TELEMETRY_DEBUG: "1" },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(network.bodies).toEqual([]);
    const env = await readFile(path.join(work, "my-site", ".env"), "utf8");
    expect(env).toMatch(/^NEXTLY_INSTALL_ID=[0-9a-f]{32}$/m);
    const next = documentOf(result).result?.next ?? [];
    expect(next).toContain(
      "Usage data was printed, not sent (NEXTLY_TELEMETRY_DEBUG is set)."
    );
    expect(next.join("\n")).not.toContain("Anonymous usage data is on");
  });

  it("is read as the session reads it: on for 1 and true, off for anything else", () => {
    for (const value of ["1", "true", "TRUE", " 1 ", "0", "false", "yes", ""]) {
      const lines: string[] = [];
      const session = telemetry.openToolsUsage({
        source: "installer",
        nextlyVersion: "0.0.2-alpha.84",
        distinctId: "a".repeat(64),
        machineEnabled: true,
        env: { NEXTLY_TELEMETRY_DEBUG: value },
        fetch: network.fetch,
        debugWrite: line => lines.push(line),
      });
      session.capture("install_started", { from: "none", terminal: false });
      expect(debugMode({ NEXTLY_TELEMETRY_DEBUG: value }), value).toBe(
        lines.length === 1
      );
    }
  });
});

describe("--no-telemetry", () => {
  it("sends nothing, saves off on this machine, says so once, and the project starts off", async () => {
    const result = await runWith([...YES, "--no-telemetry", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(network.bodies).toEqual([]);
    expect(
      result.stderr.match(/Usage data is off, and saved off on this machine/g)
    ).toHaveLength(1);
    expect(result.stderr).not.toContain("Nextly sends anonymous usage data");
    expect(documentOf(result).result?.usageData).toBe("off");
    expect(documentOf(result).result?.next.join("\n")).not.toContain(
      "telemetry disable"
    );

    const env = await readFile(path.join(work, "my-site", ".env"), "utf8");
    expect(env).toContain("NEXTLY_USAGE_DATA_START=off");
    expect(env).toMatch(/^NEXTLY_INSTALL_ID=[0-9a-f]{32}$/m);
    expect(env).not.toContain("NEXTLY_TELEMETRY_DISABLED");
  });

  it("keeps the next `nextly` command off on the same machine: neither client makes a request", async () => {
    await runWith([...YES, "--no-telemetry"]);
    const machine = telemetry.readMachineUsage({ cwd: settings });
    expect(machine.enabled).toBe(false);
    // Every request either client could make goes through the global fetch
    // (posthog-node, which today's `nextly` sends through, calls it too),
    // answered here so nothing leaves the machine.
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}"));
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    /** One `nextly` command's usage data, as each client sends it. */
    async function nextlyCommand(folder: string): Promise<void> {
      const stored = telemetry.readMachineUsage({ cwd: folder });
      const cli = telemetry.openToolsUsage({
        source: "cli",
        nextlyVersion: "0.0.2-alpha.84",
        distinctId: stored.anonymousId,
        machineEnabled: stored.enabled,
        env: {},
      });
      cli.capture("command_run", {
        command: "dev",
        alias: false,
        role: "none",
      });
      await cli.flush();
      await telemetry.init({
        cliName: "nextly",
        cliVersion: "0.0.2-alpha.84",
        env: {},
        isTty: true,
        cwdOverride: folder,
      });
      telemetry.capture("command_started", { command: "dev", flags_count: 0 });
      await telemetry.shutdown();
    }

    await nextlyCommand(settings);
    expect(requests).not.toHaveBeenCalled();

    // The control: the same command on a machine left on reaches the network
    // through both clients, so the zero above is the setting's doing.
    await nextlyCommand(await settingsIn(path.join(dir, "elsewhere")));
    const hosts = requests.mock.calls.map(([url]) => new URL(String(url)).host);
    // One request from each client at least.
    expect(hosts.length).toBeGreaterThanOrEqual(2);
  });
});

describe("after `nextly telemetry disable` on this machine", () => {
  it("the installer stays off until `nextly telemetry enable`", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    // What `nextly telemetry disable` runs, on the same settings folder.
    await telemetry.init({
      cliName: "nextly",
      cliVersion: "0.0.2-alpha.84",
      env: {},
      isTty: true,
      cwdOverride: settings,
    });
    telemetry.setEnabled(false);
    vi.mocked(process.stderr.write).mockRestore();

    const off = await runWith([...YES, "--json"]);
    expect(off.code, off.stderr).toBe(0);
    expect(network.bodies).toEqual([]);
    expect(documentOf(off).result?.usageData).toBe("off");
    // A person's "no": the new project's switch starts off.
    expect(
      await readFile(path.join(work, "my-site", ".env"), "utf8")
    ).toContain("NEXTLY_USAGE_DATA_START=off");

    telemetry.setEnabled(true);
    const on = await runWith([
      "again",
      "--yes",
      "--start",
      "blank",
      ...HERMETIC,
      "--json",
    ]);
    expect(on.code, on.stderr).toBe(0);
    expect(names(network.events())).toContain("install_completed");
  });
});

describe("a slow address", () => {
  /** How long the same run takes with usage data off. */
  async function baselineMs(args: string[]): Promise<number> {
    const started = performance.now();
    await runWith(args, { env: { DO_NOT_TRACK: "1" } });
    return performance.now() - started;
  }

  for (const delayMs of [150, 450, 700]) {
    for (const ending of ["finishes", "fails at the install"] as const) {
      it(`answering in ${delayMs} ms: a run that ${ending} still sends its closing event, adding at most 2 s`, async () => {
        const failing = ending !== "finishes";
        if (failing) fail.install = new Error("install failed");
        // A long install: the sends made as the run went have all been
        // answered, and charged whatever they charge, before the end.
        fail.installMs = 2500;
        const off = await baselineMs(YES);
        await removeWorkdir(path.join(work, "my-site"));
        const receiver = await startReceiver({ delayMs });
        try {
          const started = performance.now();
          const result = await runWith(YES, { endpoint: receiver.endpoint });
          const added = performance.now() - started - off;
          expect(result.code).toBe(failing ? 1 : 0);
          const received = names(receiver.events());
          expect(received[0]).toBe("install_started");
          expect(received).toContain(
            failing ? "install_failed" : "install_completed"
          );
          expect(received.filter(name => name === "install_step")).toHaveLength(
            4
          );
          expect(added).toBeLessThan(2000);
        } finally {
          await receiver.close();
        }
      }, 30_000);
    }
  }
});

describe("a slow first connection", () => {
  it("is not cut off while the run goes on: install_started taking 1.8 s still arrives", async () => {
    // The run is still going when the first request goes out.
    fail.installMs = 2500;
    const receiver = await startReceiver();
    try {
      // The first request waits 1.8 s before it is sent, as a cold
      // connection (DNS, TLS) does; an abort before then sends nothing,
      // as it would part-way through a real handshake.
      let first = true;
      const slowFirst = (async (url: URL | RequestInfo, init?: RequestInit) => {
        if (first) {
          first = false;
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 1800);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("aborted", "AbortError"));
            });
          });
        }
        return fetch(url, init);
      }) as typeof fetch;
      const result = await runWith(YES, {
        fetch: slowFirst,
        endpoint: receiver.endpoint,
      });
      expect(result.code, result.stderr).toBe(0);
      const received = names(receiver.events());
      expect(received).toContain("install_started");
      expect(received).toContain("install_completed");
      expect(received.filter(event => event === "install_step")).toHaveLength(
        4
      );
    } finally {
      await receiver.close();
    }
  }, 30_000);
});

describe("an address that can't be reached", () => {
  /** The same run with usage data off: its code, its streams and its time. */
  async function baseline(args: string[]) {
    const started = performance.now();
    const result = await runWith(args, { env: { DO_NOT_TRACK: "1" } });
    return { result, ms: performance.now() - started };
  }
  const withoutLine = (text: string) =>
    text.replace(/Nextly sends anonymous usage data[^\n]*\n/, "");

  for (const [name, ending] of [
    ["a finished run", YES],
    [
      "a failed run",
      [
        "my-site",
        "--yes",
        "--start",
        "blank",
        "--local-template",
        "/nonexistent-zq",
        "--no-skills",
      ],
    ],
  ] as const) {
    it(`a receiver that never answers: ${name} ends within 2 s more, says nothing, keeps its code`, async () => {
      const off = await baseline([...ending, "--json"]);
      await removeWorkdir(path.join(work, "my-site"));
      const receiver = await startReceiver({ silent: true });
      try {
        const started = performance.now();
        const result = await runWith([...ending, "--json"], {
          endpoint: receiver.endpoint,
        });
        const ms = performance.now() - started;
        expect(receiver.connections()).toBeGreaterThan(0);
        expect(result.code).toBe(off.result.code);
        expect(ms - off.ms).toBeLessThan(2500);
        // Nothing said about it, on either stream.
        expect(
          withoutLine(result.stderr).replace(/"path": "[^"]*"/g, "")
        ).not.toMatch(/fetch|ECONN|abort|PostHog|Error while/i);
        expect(
          result.stdout.replace(/"usageData": "on"/, "").length
        ).toBeGreaterThan(0);
        expect(result.shown).not.toMatch(/fetch|ECONN|abort|PostHog/i);
      } finally {
        await receiver.close();
      }
    });
  }

  it("no network at all: nothing said, the run's own code", async () => {
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const result = await runWith(YES, { fetch: offline });
    expect(result.code).toBe(0);
    expect(withoutLine(result.stderr)).not.toMatch(
      /fetch failed|TypeError|Error/
    );
    expect(result.shown).not.toMatch(/fetch failed|TypeError/);
  });
});
