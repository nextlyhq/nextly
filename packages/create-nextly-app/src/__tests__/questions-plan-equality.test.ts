/**
 * One plan from every way in, now through the real questions: pressing
 * Enter at every question gives the plan `--yes` gives; the questions
 * answered away from every default, the same answers as flags, and the
 * same answers in a preset file give one plan; and a run that presses Enter
 * throughout makes the project.
 */
import { access, mkdir, writeFile } from "node:fs/promises";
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
  TEMPLATES,
  USER_AGENTS,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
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
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "MySQL 8.4",
    database: "app",
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  freshTerminal();
  dir = await makeWorkdir("nextly-questions-equality-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/**
 * The plan a text dry run printed, one `answer: value` line each. The
 * recorder writes a note's title after its text, so it comes off.
 */
function printedPlan(shown: string): string {
  const plan = shown
    .split("\n")
    .filter(line => /^[a-z-]+: /.test(line))
    .map(line => line.replace(/ Plan$/, ""));
  expect(plan.length).toBeGreaterThan(0);
  return plan.join("\n");
}

const ENTER_THROUGHOUT: Step[] = [
  "Project name",
  "How do you want to start?",
  "Where will the site run?",
  "Database",
  "Features",
  "Where are uploaded images kept?",
  "Set up coding tools?",
  "Add their permission rules?",
].map(title => ({ on: `◆ ${title}`, keys: [KEYS.enter] }));

async function guidedRun(args: string[], steps: Step[]) {
  const driver = drive(steps);
  const result = await withDriver(run(args, { cwd: work, tty: true }), driver);
  return result;
}

const URL = "mysql://localhost:3306/app";

describe("Enter at every question", () => {
  it("gives the plan --yes gives", async () => {
    const asked = await guidedRun(
      ["--dry-run"],
      [...ENTER_THROUGHOUT, { on: REVIEW, keys: [KEYS.enter] }]
    );
    expect(asked.code, asked.stderr).toBe(0);
    const yes = await run(["--yes", "--dry-run"], { cwd: work });
    expect(yes.code, yes.stderr).toBe(0);
    expect(printedPlan(asked.shown)).toBe(printedPlan(yes.shown));
  });

  it("makes the project", async () => {
    await installFakeManagers(dir);
    const made = await guidedRun(
      ["--local-template", TEMPLATES],
      [...ENTER_THROUGHOUT, { on: REVIEW, keys: [KEYS.enter] }]
    );
    expect(made.code, made.stderr).toBe(0);
    const project = path.join(work, "my-nextly-site");
    await access(path.join(project, "package.json"));
    await access(path.join(project, "nextly.config.ts"));
  });
});

describe("the questions, the flags and a preset", () => {
  it("make the same plan from the same answers", async () => {
    const away = 60;
    const fromQuestions = await guidedRun(
      ["my-app", "--dry-run"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.enter] },
        // PostgreSQL is pre-selected on Vercel; MySQL is one down.
        { on: "◆ Database", keys: [KEYS.down, KEYS.enter] },
        {
          on: "◆ MySQL connection string",
          keys: [
            ...Array.from({ length: away }, () => KEYS.backspace),
            ...URL,
            KEYS.enter,
          ],
        },
        {
          on: "◆ Features",
          keys: [
            KEYS.down,
            KEYS.space,
            KEYS.down,
            KEYS.down,
            KEYS.space,
            KEYS.enter,
          ],
        },
        {
          on: "◆ Which languages?",
          keys: [..."arabic", KEYS.enter, KEYS.enter],
        },
        // Vercel Blob is pre-selected on Vercel; Amazon S3 is one down.
        {
          on: "◆ Where are uploaded images kept?",
          keys: [KEYS.down, KEYS.enter],
        },
        {
          on: "◆ Set up coding tools?",
          keys: [KEYS.down, KEYS.down, KEYS.space, KEYS.enter],
        },
        { on: "◆ Add their permission rules?", keys: [KEYS.down, KEYS.enter] },
        // Git, one up from Create project: No.
        { on: REVIEW, keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Git repository", keys: [KEYS.down, KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(fromQuestions.code, fromQuestions.stderr).toBe(0);
    const plan = printedPlan(fromQuestions.shown);
    expect(plan).toBe(
      [
        "start: blank",
        "host: vercel",
        "db: mysql",
        "features: seo, languages",
        "languages: en, ar",
        "images: s3",
        "agents: claude-code, cursor",
        "agent-rules: no",
        "package-manager: pnpm",
        "git: no",
      ].join("\n")
    );

    const fromFlags = await run(
      [
        "my-app",
        "--start",
        "blank",
        "--host",
        "vercel",
        "--db",
        "mysql",
        "--database-url",
        URL,
        "--features",
        "seo,languages",
        "--languages",
        "ar",
        "--images",
        "s3",
        "--agents",
        "claude-code,cursor",
        "--agent-rules",
        "no",
        "--package-manager",
        "pnpm",
        "--no-git",
        "--dry-run",
      ],
      { cwd: work }
    );
    expect(fromFlags.code, fromFlags.stderr).toBe(0);
    expect(printedPlan(fromFlags.shown)).toBe(plan);

    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({
        version: 1,
        answers: {
          start: "blank",
          host: "vercel",
          db: "mysql",
          features: ["seo", "languages"],
          languages: ["en", "ar"],
          images: "s3",
          agents: ["claude-code", "cursor"],
          agentRules: "no",
          packageManager: "pnpm",
          git: false,
        },
      })
    );
    const fromPreset = await run(
      ["my-app", "--preset", "./team.json", "--database-url", URL, "--dry-run"],
      { cwd: work }
    );
    expect(fromPreset.code, fromPreset.stderr).toBe(0);
    expect(printedPlan(fromPreset.shown)).toBe(plan);
  });
});
