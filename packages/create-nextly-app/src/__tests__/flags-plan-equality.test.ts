/**
 * One plan from every way in, through the real program: a run that asks
 * today's questions and is answered on a terminal, the same project given
 * as flags, and the same project read from a preset file all print the same
 * plan.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import { documentOf, dryRunPlan, run } from "./flags-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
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

/**
 * Answers each select question in turn, as a person would: clack-recorder
 * answers every question of a kind with one value, so this hands out the
 * next one from `values` each time the select answer is read.
 */
function selectInTurn(values: string[]): void {
  Object.defineProperty(ui.answers, "select", {
    get: () => values.shift(),
    enumerable: true,
    configurable: true,
  });
}

describe("one plan from every way in", () => {
  it("the questions, the flags and a preset file make the same plan", async () => {
    // On a terminal: the start, the database, the connection string and the
    // coding agents are asked, and answered as a person would.
    selectInTurn(["blank", "mysql"]);
    ui.answers.password = URL;
    ui.answers.confirm = false;
    const asked = await run(["my-app", ...NOT_ASKED, "--dry-run"], {
      cwd: work,
      tty: true,
    });
    expect(asked.code, asked.stderr).toBe(0);
    expect(ui.asked.map(question => question.split(":")[0])).toEqual([
      "select",
      "select",
      "password",
      "confirm",
    ]);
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
