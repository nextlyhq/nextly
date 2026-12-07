/**
 * One plan from every way in, through the real program: a run that asks
 * the guided questions and is answered on a terminal, the same project given
 * as flags, and the same project read from a preset file all print the same
 * plan.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { documentOf, dryRunPlan, run } from "./flags-harness";
import { drive, freshTerminal } from "./questions-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// The guided setup draws on a terminal of the test's own.
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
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

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  dir = await makeWorkdir("nextly-plan-equality-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

// The answers today's questions don't ask yet, given as flags in every run.
const NOT_ASKED = [
  "--host",
  "vercel",
  "--features",
  "page-builder,seo,languages",
  "--languages",
  "ar",
  "--images",
  "vercel-blob",
  "--agent-rules",
  "no",
  "--package-manager",
  "pnpm",
  "--git",
];
// Each question is answered away from its default, so an answer lost on
// the way to the plan would show.
const URL = "mysql://localhost:3306/app";

/** The plan a text dry run printed, one `answer: value` line each. */
function printedPlan(shown: string): string {
  const plan = shown.split("\n").filter(line => /^[a-z-]+: /.test(line));
  expect(plan.length).toBeGreaterThan(0);
  return plan.join("\n");
}

describe("one plan from every way in", () => {
  it("the questions, the flags and a preset file make the same plan", async () => {
    // On a terminal: the start, the database, the connection string and the
    // coding tools are asked, and answered as a person would; the rest come
    // from the flags and are not asked.
    freshTerminal();
    const driver = drive([
      { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
      // PostgreSQL is pre-selected on Vercel; MySQL is one down.
      { on: "◆ Database", keys: [KEYS.down, KEYS.enter] },
      {
        on: "◆ MySQL connection string",
        keys: [
          ...Array.from({ length: 60 }, () => KEYS.backspace),
          ...URL,
          KEYS.enter,
        ],
      },
      {
        on: "◆ Set up coding tools?",
        keys: [
          KEYS.space,
          KEYS.down,
          KEYS.space,
          KEYS.down,
          KEYS.space,
          KEYS.enter,
        ],
      },
      {
        on: "◆ Check your answers before anything is created",
        keys: [KEYS.enter],
      },
    ]);
    const asked = await run(["my-app", ...NOT_ASKED, "--dry-run"], {
      cwd: work,
      tty: true,
    });
    await driver.done;
    expect(asked.code, asked.stderr).toBe(0);
    // Only the guided questions asked; no other prompt.
    expect(ui.asked).toEqual([]);
    const fromQuestions = printedPlan(asked.shown);

    // The same answers as flags, without a terminal.
    const fromFlags = await run(
      [
        "my-app",
        ...NOT_ASKED,
        "--start",
        "blank",
        "--db",
        "mysql",
        "--database-url",
        URL,
        "--agents",
        "none",
        "--dry-run",
      ],
      { cwd: work }
    );
    expect(fromFlags.code, fromFlags.stderr).toBe(0);

    // The same answers as a preset file, the connection string beside it.
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({
        version: 1,
        answers: {
          start: "blank",
          host: "vercel",
          db: "mysql",
          features: ["languages", "seo", "page-builder"],
          languages: ["ar"],
          images: "vercel-blob",
          agents: [],
          agentRules: "no",
          packageManager: "pnpm",
          git: true,
        },
      })
    );
    const fromPreset = await run(
      ["my-app", "--preset", "./team.json", "--database-url", URL, "--dry-run"],
      { cwd: work }
    );
    expect(fromPreset.code, fromPreset.stderr).toBe(0);

    expect(printedPlan(fromFlags.shown)).toBe(fromQuestions);
    expect(printedPlan(fromPreset.shown)).toBe(fromQuestions);
    expect(fromQuestions).toContain("start: blank");
    expect(fromQuestions).toContain("db: mysql");
    expect(fromQuestions).toContain("agents: none");
  });

  it("--languages alone ticks the languages feature beside the start's own", async () => {
    expect(
      await dryRunPlan(["my-app", "--yes", "--languages", "fr"], { cwd: work })
    ).toMatchObject({
      features: ["page-builder", "seo", "forms", "languages"],
      languages: ["en", "fr"],
    });
  });

  it("--languages beside --features without languages is left out, saying so", async () => {
    const result = await run(
      [
        "my-app",
        "--yes",
        "--features",
        "seo",
        "--languages",
        "fr",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.plan).toMatchObject({
      features: ["seo"],
      languages: ["en"],
    });
    expect(result.stderr).toContain("--languages");
    expect(result.stderr).toContain("--features");
  });
});
