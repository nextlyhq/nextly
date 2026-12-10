/**
 * The review's "Detected" rows through the real program: the package
 * manager the installer was launched with (npm, pnpm, Yarn, Bun), and git,
 * which says no new repository is made inside one; each changed from the
 * review into the plan. Each run is a dry run.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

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
  USER_AGENTS,
  makeWorkdir,
  removeWorkdir,
  type Manager,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  freshTerminal();
  dir = await makeWorkdir("nextly-review-detected-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

async function guidedRun(args: string[], steps: Step[], cwd = work) {
  const driver = drive(steps);
  const result = await withDriver(
    run([...args, "--dry-run"], { cwd, tty: true }),
    driver
  );
  return { result, screens: driver.screens };
}

const toReview: Step = { on: "◆ How do you want to start?", keys: [KEYS.tab] };
const create: Step = { on: REVIEW, keys: [KEYS.enter] };

describe("the package manager", () => {
  for (const manager of ["npm", "pnpm", "yarn", "bun"] as Manager[]) {
    it(`is the one the installer was launched with: ${manager}`, async () => {
      vi.stubEnv("npm_config_user_agent", USER_AGENTS[manager]);
      const { result, screens } = await guidedRun(
        ["my-app"],
        [toReview, create]
      );
      expect(result.code, result.stderr).toBe(0);
      expect(reviewOf(screens[1] ?? "")).toMatch(
        new RegExp(`Package manager +${manager} +Change`)
      );
      expect(result.shown).toContain(`package-manager: ${manager}`);
    });
  }

  it("changes on the review, into the plan", async () => {
    vi.stubEnv("npm_config_user_agent", USER_AGENTS.npm);
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        // From Create project: git is one up, the package manager two.
        { on: REVIEW, keys: [KEYS.up, KEYS.up, KEYS.enter] },
        {
          on: "◆ Package manager",
          keys: [KEYS.down, KEYS.down, KEYS.down, KEYS.enter],
        },
        create,
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[2]).toContain("DETECTED");
    expect(screens[2]).toContain("› ● npm  the one this was run with");
    expect(reviewOf(screens[3] ?? "")).toMatch(/Package manager +bun +Change/);
    expect(result.shown).toContain("package-manager: bun");
  });
});

describe("git", () => {
  beforeEach(() => {
    vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  });

  it("plans a repository outside one, saying it is set up in a later release", async () => {
    const { screens } = await guidedRun(["my-app"], [toReview, create]);
    expect(reviewOf(screens[1] ?? "")).toMatch(
      /Git repository +Yes \(set up in a later release\) +Change/
    );
  });

  it("says no new repository is made inside one", async () => {
    const repo = path.join(dir, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    const { result, screens } = await guidedRun(
      ["my-app"],
      [toReview, create],
      repo
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens[1] ?? "")).toMatch(
      /Git repository +No: this folder is already in a git repository +Change/
    );
    expect(result.shown).toContain("git: no");
  });

  it("offers no repository inside one, where none would be made", async () => {
    const repo = path.join(dir, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Git repository", keys: [KEYS.enter] },
        create,
      ],
      repo
    );
    expect(result.code, result.stderr).toBe(0);
    const question = screens[2] ?? "";
    expect(question).toContain(
      "No: this folder is already in a git repository"
    );
    expect(question).not.toContain("Yes");
  });

  it("changes on the review, into the plan", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Git repository", keys: [KEYS.down, KEYS.enter] },
        create,
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens[3] ?? "")).toMatch(/Git repository +No +Change/);
    expect(result.shown).toContain("git: no");
  });
});

/** Clears the name question's answer and types another. */
const typeName = (name: string): Step => ({
  on: "◆ Project name",
  keys: [
    ...Array.from({ length: 20 }, () => KEYS.backspace),
    ...name,
    KEYS.enter,
  ],
});

describe("a folder chosen by its name on the terminal", () => {
  beforeEach(() => {
    vi.stubEnv("npm_config_user_agent", USER_AGENTS.npm);
  });

  it("takes the review's git row into the plan: inside a repository, no repository", async () => {
    // The run starts outside any repository; the folder named is one.
    const repo = path.join(work, "inside-repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    const { result, screens } = await guidedRun(
      [],
      // A folder holding only .git counts as empty: no folder question.
      [typeName("inside-repo"), toReview, create]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens.at(-1) ?? "")).toMatch(
      /Git repository +No: this folder is already in a git repository/
    );
    expect(result.shown).toContain("git: no");
  });

  it("whose files are to be removed holds no package manager to a lockfile in them", async () => {
    const taken = path.join(work, "taken");
    await mkdir(taken);
    await writeFile(path.join(taken, "package-lock.json"), "{}\n");
    const { result } = await guidedRun(
      [],
      [
        typeName("taken"),
        // Remove existing files and continue.
        { on: "◆ Target directory", keys: [KEYS.down, KEYS.enter] },
        toReview,
        // The package manager, two up from Create project: pnpm.
        { on: REVIEW, keys: [KEYS.up, KEYS.up, KEYS.enter] },
        { on: "◆ Package manager", keys: [KEYS.down, KEYS.enter] },
        create,
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.shown).toContain("package-manager: pnpm");
  });
});
