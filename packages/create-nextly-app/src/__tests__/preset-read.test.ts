/**
 * `--preset <name>` starts from a preset saved in the person's Nextly
 * settings folder, and `--preset <file>` from a team's preset file. Any
 * other flag wins over the preset's answer, and only what the preset leaves
 * out is asked (or, with no terminal, takes its default). The settings
 * folder is pointed at a temporary one.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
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
// The person's settings folder, pointed at a temporary one for each test.
const settings = vi.hoisted(() => ({ folder: "" }));
vi.mock("@nextlyhq/telemetry/settings-folder", () => ({
  nextlySettingsFolder: () => settings.folder,
}));
// The guided setup draws on a terminal of the test's own.
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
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
  dir = await makeWorkdir("nextly-preset-read-");
  work = path.join(dir, "work");
  await mkdir(work);
  settings.folder = path.join(dir, "settings");
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const SAVED = {
  version: 1,
  answers: {
    start: "blank",
    host: "server",
    db: "sqlite",
    features: ["seo"],
    images: "s3",
    agents: ["cursor"],
    agentRules: "no",
    packageManager: "bun",
    git: false,
  },
};

async function savePreset(name: string, preset: unknown): Promise<void> {
  const folder = path.join(settings.folder, "presets");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, `${name}.json`), JSON.stringify(preset));
}

describe("--preset with a saved name", () => {
  it("alone, without a terminal, makes the preset's plan", async () => {
    await savePreset("my-sites", SAVED);
    expect(
      await dryRunPlan(["my-app", "--preset", "my-sites"], { cwd: work })
    ).toEqual({ version: 1, languages: ["en"], ...SAVED.answers });
  });

  it("with --db, the flag wins and the rest is the preset's", async () => {
    await savePreset("my-sites", SAVED);
    const plan = await dryRunPlan(
      [
        "my-app",
        "--preset",
        "my-sites",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://localhost:5432/app",
      ],
      { cwd: work }
    );
    expect(plan).toEqual({
      version: 1,
      languages: ["en"],
      ...SAVED.answers,
      db: "postgres",
    });
  });

  it("asks, on a terminal, only what the preset leaves out", async () => {
    await savePreset("partial", {
      version: 1,
      answers: { start: "blank", db: "sqlite" },
    });
    freshTerminal();
    const driver = drive(
      [
        "Where will the site run?",
        "Features",
        "Where are uploaded images kept?",
        "Set up coding tools?",
        "Add their permission rules?",
        "Check your answers before anything is created",
      ].map(title => ({ on: `◆ ${title}`, keys: [KEYS.enter] }))
    );
    const result = await run(["my-app", "--preset", "partial", "--dry-run"], {
      cwd: work,
      tty: true,
    });
    await driver.done;
    expect(result.code, result.stderr).toBe(0);
    // No start or database question: the preset answered those.
    const asked = driver.screens.map(
      screen => screen.split("\n").findLast(line => line.startsWith("◆ ")) ?? ""
    );
    expect(asked).not.toContain("◆ How do you want to start?");
    expect(asked).not.toContain("◆ Database");
    expect(asked[0]).toBe("◆ Where will the site run?");
    expect(ui.asked).toEqual([]);
    expect(result.shown).toContain("start: blank");
  });

  it("that is not saved is refused, naming the saved ones", async () => {
    await savePreset("my-sites", SAVED);
    const result = await run(["my-app", "--preset", "my-site", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('"my-site"');
    expect(result.stderr).toContain("my-sites");
    expect(await readdir(work)).toEqual([]);
  });

  it("still needs the project's folder without a terminal", async () => {
    await savePreset("my-sites", SAVED);
    const result = await run(["--preset", "my-sites", "--dry-run"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(`${result.shown}\n${result.stderr}`).toContain("a project folder");
  });
});

describe("--preset with a team's file", () => {
  it("in a git repository makes the file's plan", async () => {
    const repo = path.join(dir, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    const { git: _git, ...answers } = SAVED.answers;
    await writeFile(
      path.join(repo, "team.json"),
      JSON.stringify({
        $schema:
          "https://unpkg.com/create-nextly-app/src/plan/preset.schema.json",
        version: 1,
        answers,
      })
    );
    const plan = await dryRunPlan(["site", "--preset", "./team.json"], {
      cwd: repo,
    });
    // Inside a repository, so no new one is made where the file leaves git out.
    expect(plan).toEqual({
      version: 1,
      languages: ["en"],
      ...answers,
      git: false,
    });
  });

  it("holding a key it doesn't know is refused, naming it, nothing written", async () => {
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({ version: 1, colour: "red", answers: {} })
    );
    const result = await run(
      ["my-app", "--preset", "./team.json", "--dry-run", "--json"],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("colour");
    expect(documentOf(result).errors[0]?.message).toContain(
      "holds a key it doesn't know: colour"
    );
    expect(await readdir(work)).toEqual(["team.json"]);
  });

  it("holding an answer it doesn't know is refused, naming it", async () => {
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({ version: 1, answers: { start: "blank", theme: "dark" } })
    );
    const result = await run(["my-app", "--preset", "team.json", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("theme");
    // The article follows the word it comes before: "an answer", not "a answer".
    expect(result.stderr).toContain("holds an answer it doesn't know: theme");
  });

  it("holding a connection string is refused: a preset never carries one", async () => {
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({
        version: 1,
        answers: { db: "postgres", databaseUrl: "postgresql://u:pw@h/db" },
      })
    );
    const result = await run(["my-app", "--preset", "./team.json", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("databaseUrl");
    expect(result.stderr).not.toContain("u:pw");
  });

  it("holding a value outside an answer's list is refused, naming it", async () => {
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({ version: 1, answers: { db: "oracle" } })
    );
    const result = await run(["my-app", "--preset", "./team.json", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("oracle");
  });

  it("holding a language that is not a string is refused, naming it", async () => {
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({
        version: 1,
        answers: { features: ["languages"], languages: [["fr"]] },
      })
    );
    const result = await run(
      ["my-app", "--preset", "./team.json", "--yes", "--dry-run", "--json"],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    expect(documentOf(result).errors[0]?.code).toBe("invalid-preset");
    expect(result.stderr).toContain('["fr"]');
  });

  it("that does not exist is refused, naming it", async () => {
    const result = await run(["my-app", "--preset", "./nope.json", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nope.json");
  });
});
