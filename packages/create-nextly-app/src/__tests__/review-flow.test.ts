/**
 * The review screen through the real program on a terminal: what a Website,
 * a Blank and a Plugin run show there, Back to the last question, the
 * warnings it shows (SQLite with Vercel, a database that holds tables),
 * and the walk the "How to test" steps take: Back keeps an answer, a new
 * "where it runs" moves the database's default. Each run is a dry run.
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
  reviewOf,
  type Step,
  withDriver,
} from "./questions-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
const connection = vi.hoisted(() => ({
  tables: undefined as "nextly" | "other" | undefined,
}));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
    ...(connection.tables ? { existingTables: connection.tables } : {}),
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  connection.tables = undefined;
  freshTerminal();
  dir = await makeWorkdir("nextly-review-flow-");
  work = path.join(dir, "work");
  await mkdir(work);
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

async function guidedRun(args: string[], steps: Step[]) {
  const driver = drive(steps);
  const result = await withDriver(
    run([...args, "--dry-run"], { cwd: work, tty: true }),
    driver
  );
  return { result, screens: driver.screens };
}

/** Skip to review from the first question, then do `then` on the review. */
const skipThen = (first: string, ...then: Step[]): Step[] => [
  { on: `◆ ${first}`, keys: [KEYS.tab] },
  ...then,
];

const plain = (text: string) =>
  text
    .split("\n")
    .map(line => line.trimEnd())
    .join("\n");

describe("the review of each start", () => {
  it("Website: every answer, the email row, Detected and usage data (off: a dry run sends nothing)", async () => {
    const { result, screens } = await guidedRun(
      [],
      skipThen("Project name", { on: REVIEW, keys: [KEYS.enter] })
    );
    expect(result.code, result.stderr).toBe(0);
    expect(plain(reviewOf(screens[1] ?? ""))).toBe(
      [
        "REVIEW",
        "◆ Check your answers before anything is created",
        "  Project",
        "    Project name                     my-nextly-site                      Change",
        "    How do you want to start?        Website                             Change",
        "  Hosting and data",
        "    Where will the site run?         Not sure yet                        Change",
        "    Database                         SQLite                              Change",
        "  Features",
        "    Features                         Page Builder, SEO, Forms            Change",
        "    Where are uploaded images kept?  This project’s folder               Change",
        "  Coding tools",
        "    Set up coding tools?             Claude Code, Cursor, Codex          Change",
        "    Add their permission rules?      Yes                                 Change",
        "  Later, in the admin",
        "    Email                            Settings → Email, with a test send",
        "  Detected",
        "    Package manager                  pnpm                                Change",
        "    Git repository                   Yes (set up in a later release)     Change",
        "    Usage data: off for a dry run",
        "",
        "  › Create project    Back    Save as preset",
        "↑↓ move · enter choose · esc Back",
      ].join("\n")
    );
  });

  it("Blank: the same rows, Blank and no feature", async () => {
    const { screens } = await guidedRun(
      ["my-app", "--start", "blank"],
      skipThen("Where will the site run?", { on: REVIEW, keys: [KEYS.enter] })
    );
    const review = reviewOf(screens[1] ?? "");
    expect(review).toMatch(/How do you want to start\? +Blank +Change/);
    expect(review).toMatch(/Features +None +Change/);
    expect(review).toContain("Settings → Email, with a test send");
  });

  it("Plugin: the project and the coding tools, no site rows and no email", async () => {
    const { screens } = await guidedRun(
      ["my-plugin", "--start", "plugin"],
      skipThen("Set up coding tools?", { on: REVIEW, keys: [KEYS.enter] })
    );
    const review = reviewOf(screens[1] ?? "");
    expect(review).toMatch(/Project name +my-plugin +Change/);
    expect(review).toMatch(/How do you want to start\? +Plugin +Change/);
    expect(review).not.toContain("Where will the site run?");
    expect(review).not.toContain("Database");
    expect(review).not.toContain("Later, in the admin");
    expect(review).toContain("  Detected");
    expect(review).toContain("    Usage data: off for a dry run");
  });
});

describe("Back on the review", () => {
  it("returns to the last question, its answer kept, then to the review", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        // Create project, then Back.
        { on: REVIEW, keys: [KEYS.down, KEYS.enter] },
        { on: "◆ Add their permission rules?", keys: [KEYS.down, KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[2]).toContain("CODING TOOLS · 4/4");
    expect(reviewOf(screens[3] ?? "")).toMatch(
      /Add their permission rules\? +No +Change/
    );
    expect(result.shown).toContain("agent-rules: no");
  });

  it("Esc on the review is Back too", async () => {
    const { screens } = await guidedRun(
      ["my-app"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.esc] },
        { on: "◆ Add their permission rules?", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(screens).toHaveLength(4);
  });
});

describe("the warnings", () => {
  it("shows a database that already holds tables, from the connection test", async () => {
    connection.tables = "other";
    const { result, screens } = await guidedRun(
      [
        "my-app",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://localhost:5432/app",
      ],
      skipThen("How do you want to start?", { on: REVIEW, keys: [KEYS.enter] })
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens[1] ?? "")).toContain(
      "  ▲ This database already holds tables that don't look like a Nextly site."
    );
  });

  it("shows none for a plan that will work", async () => {
    const { screens } = await guidedRun(
      ["my-app"],
      skipThen("How do you want to start?", { on: REVIEW, keys: [KEYS.enter] })
    );
    expect(reviewOf(screens[1] ?? "")).not.toContain("▲");
  });
});

describe("the walk the How to test steps take", () => {
  it("Back keeps Vercel, and Not sure yet moves the database back to SQLite", async () => {
    const { result, screens } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.enter] },
        // PostgreSQL pre-selected on Vercel: go back.
        { on: "◆ Database", keys: [KEYS.esc] },
        // Vercel is still chosen: pick Not sure yet.
        { on: "◆ Where will the site run?", keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Database", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[3]).toContain("On Vercel, SQLite cannot keep your data");
    expect(screens[3]).toContain("› ● PostgreSQL");
    expect(screens[4]).toContain("› ● Vercel");
    expect(screens[5]).toContain("› ● SQLite");
    expect(screens[5]).not.toContain("On Vercel");
    expect(result.shown).toContain("db: sqlite");
    expect(await readdir(work)).toEqual([]);
  });
});
