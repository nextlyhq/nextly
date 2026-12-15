/**
 * A new project outside a git repository gets one, with a first commit that
 * holds every file its `.gitignore` admits and never the env file with the
 * generated secret or the connection string. Inside a repository, or with
 * `--no-git`, none is made. Where git is missing or cannot commit, the run
 * leaves no repository, says why, names the commands that make the first
 * commit, and still exits 0: the project builds and deploys without one.
 *
 * Through the real command line, the fake package managers and the real git,
 * with a git identity of the test's own.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import {
  HERMETIC,
  USER_AGENTS,
  captureConsole,
  git,
  installFakeManagers,
  makeWorkdir,
  printed,
  removeWorkdir,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// The server the URL names is not there: the test before writing answers
// "connected". What it does with a real server is connection-test*'s.
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

const PASSWORD = "Fir5t-C0mmit-Pa55";
const URL_WITH_PASSWORD = `postgresql://app_user:${PASSWORD}@db.example.com:5432/app`;

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-first-commit-");
  work = path.join(dir, "work");
  await mkdir(work);
  await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  vi.stubEnv("DATABASE_URL", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const said = () => [...ui.out, ...printed].join("\n");

/** The first commit's commands, as the run names them. */
const GIT_COMMANDS = [
  "git init",
  "git add -A",
  'git commit -m "Initial commit from create-nextly-app"',
];

/** Every file under `root`, relative to it, outside `.git` and node_modules. */
async function filesIn(root: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(path.join(root, prefix))) {
    const relative = prefix ? `${prefix}/${entry}` : entry;
    if (relative === ".git" || relative === "node_modules") continue;
    if ((await stat(path.join(root, relative))).isDirectory()) {
      found.push(...(await filesIn(root, relative)));
    } else {
      found.push(relative);
    }
  }
  return found;
}

const BLANK = [
  "my-app",
  "--yes",
  "--start",
  "blank",
  "--package-manager",
  "pnpm",
  ...HERMETIC,
];

describe("a new project's first commit", () => {
  it("outside a repository with a password in the connection string: the commit holds every file but the ignored ones, and no committed file holds the secret or the password", async () => {
    const code = await runCli(
      [...BLANK, "--db", "postgres", "--database-url", URL_WITH_PASSWORD],
      { cwd: work }
    );
    expect(code, said()).toBe(0);
    const project = path.join(work, "my-app");

    // One commit, and nothing left out of it but what .gitignore ignores.
    expect(git(["rev-list", "--count", "HEAD"], project)).toBe("1");
    expect(
      git(["status", "--porcelain", "--untracked-files=all"], project)
    ).toBe("");
    const committed = git(["ls-files"], project).split("\n").sort();
    const ignored = git(
      ["ls-files", "--others", "--ignored", "--exclude-standard"],
      project
    )
      .split("\n")
      .filter(Boolean);
    const written = (await filesIn(project)).sort();
    expect(committed).toEqual(written.filter(file => !ignored.includes(file)));
    // The files that make the project are in it; the env file is not.
    expect(committed).toEqual(
      expect.arrayContaining(["package.json", "nextly.config.ts", ".gitignore"])
    );
    expect(committed).toContain(".env.example");
    expect(committed).not.toContain(".env");

    // Neither the generated secret nor the password is in any committed file.
    const env = await readFile(path.join(project, ".env"), "utf-8");
    const secret = /^NEXTLY_SECRET=(.+)$/m.exec(env)?.[1];
    expect(secret).toBeTruthy();
    expect(env).toContain(PASSWORD);
    for (const file of committed) {
      const text = git(["show", `HEAD:${file}`], project);
      expect(text, file).not.toContain(PASSWORD);
      expect(text, file).not.toContain(secret);
    }
    expect(said()).not.toContain(PASSWORD);
  });

  it("on SQLite: the local database and its journal files stay out of the commit", async () => {
    // A feature's nextly plugins add opens the SQLite database, which
    // creates the file, as the first dev start does.
    vi.stubEnv(
      "FAKE_NEXTLY_WRITES",
      JSON.stringify([
        "data/nextly.db",
        "data/nextly.db-wal",
        "data/nextly.db-shm",
      ])
    );
    const code = await runCli(
      [...BLANK, "--db", "sqlite", "--features", "seo"],
      { cwd: work }
    );
    expect(code, said()).toBe(0);
    const project = path.join(work, "my-app");

    expect(existsSync(path.join(project, "data", "nextly.db"))).toBe(true);
    const committed = git(["ls-files"], project).split("\n");
    expect(committed.filter(file => file.startsWith("data/"))).toEqual([]);
    expect(
      git(["status", "--porcelain", "--untracked-files=all"], project)
    ).toBe("");
  });

  it("inside a repository: neither a repository nor a commit", async () => {
    git(["init"], work);
    await writeFile(path.join(work, "README.md"), "outer\n");
    git(["add", "-A"], work);
    git(["commit", "-m", "outer"], work);
    const before = git(["rev-parse", "HEAD"], work);

    const code = await runCli([...BLANK, "--db", "sqlite"], { cwd: work });

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expect(git(["rev-parse", "HEAD"], work)).toBe(before);
    expect(git(["rev-list", "--count", "HEAD"], work)).toBe("1");
    expect(said()).not.toContain("git init");
  });

  it("with --no-git: no repository, and no git command named", async () => {
    const code = await runCli([...BLANK, "--db", "sqlite", "--no-git"], {
      cwd: work,
    });

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expect(said()).not.toContain("git init");
  });

  it("git absent from PATH: exit 0, no repository, and the message", async () => {
    // Only the fake managers are left to run: no git anywhere on PATH.
    vi.stubEnv("PATH", path.join(dir, "fake-bin"));

    const code = await runCli([...BLANK, "--db", "sqlite"], { cwd: work });

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expect(said()).toContain("git is not installed");
    for (const command of GIT_COMMANDS) expect(said()).toContain(command);
  });

  it("no git identity: exit 0, no repository, and the message", async () => {
    // A machine where git has no name and email to commit with, and is told
    // not to guess one from the host.
    const settings = path.join(dir, "no-identity");
    await writeFile(settings, "[user]\n\tuseConfigOnly = true\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
    for (const name of [
      "GIT_AUTHOR_NAME",
      "GIT_AUTHOR_EMAIL",
      "GIT_COMMITTER_NAME",
      "GIT_COMMITTER_EMAIL",
      "EMAIL",
    ]) {
      vi.stubEnv(name, undefined);
    }

    const code = await runCli([...BLANK, "--db", "sqlite"], { cwd: work });

    expect(code, said()).toBe(0);
    expect(existsSync(path.join(work, "my-app", ".git"))).toBe(false);
    expect(said()).toContain("No git repository was made");
    expect(said()).toMatch(/user\.name|user\.email|identity/i);
    for (const command of GIT_COMMANDS) expect(said()).toContain(command);
  });
});
