/**
 * The guided questions through the real program on a terminal, pressing
 * Enter at each: which questions a Website, a Blank and a Plugin run ask,
 * in order, under which section header, and for each answer to where the
 * site runs; that nothing else is ever asked (no email, sample content,
 * admin account, "How did you hear", usage data, package manager or git);
 * and that the answers reach the plan. Each run is a dry run, so nothing
 * is written.
 */
import { mkdir, readFile, readdir } from "node:fs/promises";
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
const connection = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async (_dialect: string, url: string) => {
    connection.calls.push(url);
    return { ok: true, server: "PostgreSQL 17.2", database: "app" };
  },
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  connection.calls.length = 0;
  freshTerminal();
  dir = await makeWorkdir("nextly-questions-flow-");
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

/** The question being asked on a screen, with the header above it. */
function asking(screen: string): string {
  const lines = screen.split("\n");
  const at = lines.findLastIndex(line => line.startsWith("◆ "));
  return `${lines[at - 1]} | ${lines[at]?.slice(2)}`;
}

/** Runs the installer with `args` on a terminal, pressing these steps. */
async function guidedRun(args: string[], steps: Step[]) {
  const driver = drive(steps);
  const result = await withDriver(
    run([...args, "--dry-run"], { cwd: work, tty: true }),
    driver
  );
  return { result, asked: driver.screens.map(asking), screens: driver.screens };
}

/** Enter at each of these questions, then Create project on the review. */
const enterAt = (...titles: string[]): Step[] => [
  ...titles.map(title => ({ on: `◆ ${title}`, keys: [KEYS.enter] })),
  { on: REVIEW, keys: [KEYS.enter] },
];

describe("a Website run", () => {
  it("asks the questions in order, each under its section, and nothing else", async () => {
    const { result, asked } = await guidedRun(
      [],
      enterAt(
        "Project name",
        "How do you want to start?",
        "Where will the site run?",
        "Database",
        "Features",
        "Where are uploaded images kept?",
        "Set up coding tools?",
        "Add their permission rules?"
      )
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked).toEqual([
      "PROJECT · 1/4 | Project name",
      "PROJECT · 1/4 | How do you want to start?",
      "HOSTING AND DATA · 2/4 | Where will the site run?",
      "HOSTING AND DATA · 2/4 | Database",
      "FEATURES · 3/4 | Features",
      "FEATURES · 3/4 | Where are uploaded images kept?",
      "CODING TOOLS · 4/4 | Set up coding tools?",
      "CODING TOOLS · 4/4 | Add their permission rules?",
      "REVIEW | Check your answers before anything is created",
    ]);
    // No other prompt of any kind was shown.
    expect(ui.asked).toEqual([]);
    expect(result.shown).toContain("start: website");
    expect(await readdir(work)).toEqual([]);
  });

  it("on Vercel, asks for the PostgreSQL connection string and tests it", async () => {
    const { result, asked } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.enter] },
        ...enterAt(
          "Database",
          "PostgreSQL connection string",
          "Features",
          "Where are uploaded images kept?",
          "Set up coding tools?",
          "Add their permission rules?"
        ),
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked.slice(2, 5)).toEqual([
      "HOSTING AND DATA · 2/4 | Where will the site run?",
      "HOSTING AND DATA · 2/4 | Database",
      "HOSTING AND DATA · 2/4 | PostgreSQL connection string",
    ]);
    expect(connection.calls).toEqual([
      "postgres://localhost:5432/my_nextly_site",
    ]);
    expect(result.shown).toContain("host: vercel");
    expect(result.shown).toContain("db: postgres");
    expect(result.shown).toContain("images: vercel-blob");
  });

  it("on my own server, asks the same questions as Not sure yet", async () => {
    const { result, asked } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        {
          on: "◆ Where will the site run?",
          keys: [KEYS.down, KEYS.down, KEYS.enter],
        },
        ...enterAt(
          "Database",
          "Features",
          "Where are uploaded images kept?",
          "Set up coding tools?",
          "Add their permission rules?"
        ),
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked).toHaveLength(9);
    expect(result.shown).toContain("host: server");
    expect(result.shown).toContain("db: sqlite");
    expect(result.shown).toContain("images: local");
  });

  it("asks the languages once More than one language is ticked, filtered by typing", async () => {
    const { result } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        ...["Where will the site run?", "Database"].map(title => ({
          on: `◆ ${title}`,
          keys: [KEYS.enter],
        })),
        {
          on: "◆ Features",
          keys: [KEYS.down, KEYS.down, KEYS.down, KEYS.space, KEYS.enter],
        },
        {
          on: "◆ Which languages?",
          keys: [..."french", KEYS.enter, KEYS.enter],
        },
        ...enterAt(
          "Where are uploaded images kept?",
          "Set up coding tools?",
          "Add their permission rules?"
        ),
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.shown).toContain(
      "features: page-builder, seo, forms, languages"
    );
    expect(result.shown).toContain("languages: en, fr");
  });
});

describe("a Blank run", () => {
  it("asks what a Website asks, with no feature ticked", async () => {
    const { result, asked } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
        ...enterAt(
          "Where will the site run?",
          "Database",
          "Features",
          "Where are uploaded images kept?",
          "Set up coding tools?",
          "Add their permission rules?"
        ),
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked).toHaveLength(9);
    expect(result.shown).toContain("start: blank");
    expect(result.shown).toContain("features: none");
  });
});

describe("a Plugin run", () => {
  it("skips where it runs, the database, features, languages and images", async () => {
    const { result, asked } = await guidedRun(
      [],
      [
        { on: "◆ Project name", keys: [KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.down] },
        { on: "PROJECT · 1/2", keys: [KEYS.enter] },
        ...enterAt("Set up coding tools?", "Add their permission rules?"),
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked).toEqual([
      "PROJECT · 1/4 | Project name",
      "PROJECT · 1/4 | How do you want to start?",
      // Redrawn as the cursor moves: with Plugin under it, two sections.
      "PROJECT · 1/2 | How do you want to start?",
      "CODING TOOLS · 2/2 | Set up coding tools?",
      "CODING TOOLS · 2/2 | Add their permission rules?",
      "REVIEW | Check your answers before anything is created",
    ]);
    expect(ui.asked).toEqual([]);
    expect(result.shown).toContain("start: plugin");
  });
});

describe("answers given by flags", () => {
  it("are not asked; only what remains is", async () => {
    const { result, asked } = await guidedRun(
      ["my-app", "--start", "blank", "--host", "server", "--db", "sqlite"],
      enterAt(
        "Features",
        "Where are uploaded images kept?",
        "Set up coding tools?",
        "Add their permission rules?"
      )
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked[0]).toBe("FEATURES · 3/4 | Features");
    expect(result.shown).toContain("start: blank");
    expect(result.shown).toContain("host: server");
  });
});

describe("the project's folder", () => {
  const typeName = (name: string): Step => ({
    on: "◆ Project name",
    keys: [
      ...Array.from({ length: 20 }, () => KEYS.backspace),
      ...name,
      KEYS.enter,
    ],
  });

  it("asks today's folder question after a name whose folder has files", async () => {
    await mkdir(path.join(work, "taken", "src"), { recursive: true });
    const { result, asked } = await guidedRun(
      [],
      [
        typeName("taken"),
        // Cancel operation, Remove existing files, Ignore files.
        { on: "◆ Target directory", keys: [KEYS.down, KEYS.down, KEYS.enter] },
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(asked[1]).toBe(
      'PROJECT · 1/4 | Target directory "taken" is not empty. How would you like to proceed?'
    );
    expect(ui.asked).toEqual([]);
  });

  it("goes back to the name, as typed, on Esc at the folder question", async () => {
    await mkdir(path.join(work, "taken", "src"), { recursive: true });
    const { result, screens } = await guidedRun(
      [],
      [
        typeName("taken"),
        { on: "◆ Target directory", keys: [KEYS.esc] },
        typeName("fresh"),
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[2]).toContain("◆ Project name");
    expect(screens[2]).toContain("  taken");
    expect(screens.at(-1)).toMatch(/Project name +fresh +Change/);
  });

  it("ends the run on Cancel operation", async () => {
    await mkdir(path.join(work, "taken", "src"), { recursive: true });
    const { result } = await guidedRun(
      [],
      [typeName("taken"), { on: "◆ Target directory", keys: [KEYS.enter] }]
    );
    expect(result.code).toBe(130);
  });
});

describe("cancel", () => {
  it("at a question writes nothing and exits interrupted", async () => {
    const { result } = await guidedRun(
      [],
      [{ on: "◆ Project name", keys: [KEYS.ctrlC] }]
    );
    expect(result.code).toBe(130);
    expect(await readdir(work)).toEqual([]);
  });
});

describe("a SQLite connection string given by flag", () => {
  it("is kept: the project's .env holds it", async () => {
    await installFakeManagers(dir);
    const driver = drive([
      { on: "◆ How do you want to start?", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.enter] },
    ]);
    const result = await withDriver(
      run(
        [
          "my-app",
          "--db",
          "sqlite",
          "--database-url",
          "file:./data/custom.db",
          "--agents",
          "none",
          "--local-template",
          TEMPLATES,
        ],
        { cwd: work, tty: true }
      ),
      driver
    );
    expect(result.code, result.stderr).toBe(0);
    const env = await readFile(path.join(work, "my-app", ".env"), "utf8");
    expect(env).toContain("file:./data/custom.db");
    expect(env).not.toContain("file:./data/nextly.db");
  });
});

describe("a direct createNextly call on a terminal", () => {
  it("shows and plans the package manager it was given", async () => {
    vi.stubEnv("npm_config_user_agent", "npm/10.9.0 node/v24.21.0 linux x64");
    const { createNextly } = await import("../create-nextly");
    let asked: Record<string, unknown> = {};
    const driver = drive([
      { on: "◆ Project name", keys: [KEYS.tab] },
      { on: REVIEW, keys: [KEYS.enter] },
    ]);
    await withDriver(
      createNextly({
        cwd: work,
        interactive: true,
        packageManager: "pnpm",
        dryRun: true,
        onAnswered: answers => {
          asked = { ...answers };
        },
      }),
      driver
    );
    expect(driver.screens[1]).toMatch(/Package manager +pnpm +Change/);
    expect(asked.packageManager).toBe("pnpm");
  });
});
