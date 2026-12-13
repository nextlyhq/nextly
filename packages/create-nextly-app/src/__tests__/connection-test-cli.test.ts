/**
 * The connection test as a run without questions meets it, with nothing
 * mocked: a PostgreSQL string whose server is not there (port 1 on this
 * machine, where nothing listens) stops the run with exit code 1, the folder
 * untouched, and no user name, password or query in anything printed. A run
 * given no string reads DATABASE_URL and tests that.
 */
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui, usage } from "./clack-recorder";
import {
  type FakeRun,
  HERMETIC,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  printed,
  removeWorkdir,
  runCli,
} from "./scaffold-harness";
import { settingsIn, usageDeps } from "./usage-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
// Every usage event the run sends is recorded, to check none carries the string.
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

const USER = "ct_user";
const PASSWORD = "Ct-S3cr3t-Pw";
const QUERY_SECRET = "Ct-Qu3ry-S3cret";
const UNREACHABLE = `postgresql://${USER}:${PASSWORD}@127.0.0.1:1/site?password=${QUERY_SECRET}`;

let dir: string;
let work: string;
let fakes: FakeRun;
let settings: string;

beforeEach(async () => {
  ui.reset();
  usage.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-conn-cli-");
  work = path.join(dir, "work");
  await mkdir(work);
  fakes = await installFakeManagers(dir);
  settings = await settingsIn(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const allOutput = () => [...ui.out, ...printed].join("\n");

/**
 * The run's usage data on this test's own settings folder and an empty
 * environment. Left to the defaults, the run reads the machine's real
 * settings folder and the test runner's own environment before the mocked
 * session opens: under CI, with no setting saved on the machine, it then has
 * no machine id, and the session drops every event, so the failure these
 * tests look for is never recorded.
 */
const hermeticUsage = () => usageDeps({ settingsFolder: settings });

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  );
}

function holdsNoSecret(text: string) {
  // The usage events too: the run sent at least its failure.
  expect(usage.events.map(sent => sent.event)).toContain("install_failed");
  const everything = [text, JSON.stringify(usage.events)].join("\n");
  for (const secret of [USER, PASSWORD, QUERY_SECRET]) {
    expect(everything).not.toContain(secret);
  }
}

describe("the connection test before anything is written", () => {
  it("stops a --yes run whose server can't be reached: exit 1, no folder, no secret printed", async () => {
    const code = await runCli(
      [
        "my-app",
        "-t",
        "blank",
        "-d",
        "postgresql",
        "--yes",
        "--database-url",
        UNREACHABLE,
        ...HERMETIC,
      ],
      { cwd: work, tty: true, usage: hermeticUsage() }
    );
    expect(code).toBe(1);
    expect(allOutput()).toContain(
      "Can't reach the PostgreSQL server at 127.0.0.1:1."
    );
    expect(await exists(path.join(work, "my-app"))).toBe(false);
    expect(await fakes.calls()).toEqual([]);
    holdsNoSecret(allOutput());
  });

  it("keeps a non-empty folder the person chose to clear when the connection then fails", async () => {
    const target = path.join(work, "my-app");
    await mkdir(target);
    await writeFile(path.join(target, "keep.txt"), "the person's file");
    // "Remove existing files and continue", asked at a terminal.
    ui.answers.select = "remove";
    const code = await runCli(
      [
        "my-app",
        "-t",
        "blank",
        "-d",
        "postgresql",
        "--yes",
        "--database-url",
        UNREACHABLE,
        ...HERMETIC,
      ],
      { cwd: work, tty: true, usage: hermeticUsage() }
    );
    expect(code).toBe(1);
    expect(ui.asked.join("\n")).toContain("is not empty");
    expect(await readFile(path.join(target, "keep.txt"), "utf8")).toBe(
      "the person's file"
    );
  });

  it("keeps that folder too when a later step refuses before anything is written", async () => {
    const target = path.join(work, "my-app");
    await mkdir(target);
    await writeFile(path.join(target, "keep.txt"), "the person's file");
    ui.answers.select = "remove";
    // SQLite, so no connection test: the template that cannot be found is
    // the refusal, and it comes after the conflict was answered.
    const code = await runCli(
      [
        "my-app",
        "-t",
        "blank",
        "-d",
        "sqlite",
        "--yes",
        "--no-skills",
        "--local-template",
        path.join(dir, "no-templates-here"),
      ],
      { cwd: work, tty: true, usage: hermeticUsage() }
    );
    expect(code).not.toBe(0);
    expect(ui.asked.join("\n")).toContain("is not empty");
    expect(await readFile(path.join(target, "keep.txt"), "utf8")).toBe(
      "the person's file"
    );
  });

  it("without a terminal and no --database-url, reads DATABASE_URL and tests it", async () => {
    vi.stubEnv("DATABASE_URL", UNREACHABLE);
    const code = await runCli(
      ["my-app", "-t", "blank", "-d", "postgresql", ...HERMETIC],
      { cwd: work, usage: hermeticUsage() }
    );
    expect(code).toBe(1);
    // Tested, not refused as a missing --database-url.
    expect(allOutput()).not.toContain("--database-url <url>");
    expect(allOutput()).toContain(
      "Can't reach the PostgreSQL server at 127.0.0.1:1."
    );
    expect(await exists(path.join(work, "my-app"))).toBe(false);
    holdsNoSecret(allOutput());
  });

  it("leaves a DATABASE_URL for another database unused, saying so, rather than refusing for it", async () => {
    vi.stubEnv("DATABASE_URL", "file:./dev.db");
    const code = await runCli(
      ["my-app", "-t", "blank", "-d", "postgresql", ...HERMETIC],
      { cwd: work, usage: hermeticUsage() }
    );
    expect(code).toBe(1);
    expect(allOutput()).toContain(
      "DATABASE_URL is not a PostgreSQL connection string, so it was not used."
    );
    // Refused as before, for the string this run was not given.
    expect(allOutput()).toContain("--database-url <url>");
    expect(allOutput()).not.toContain("but --database is postgresql");
    expect(await exists(path.join(work, "my-app"))).toBe(false);
  });
});
