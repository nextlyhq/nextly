/**
 * "Change" on the review, through the real program on a terminal: the
 * question asked again with its answer filled in, then each question that
 * now depends on it on its new default, then the review again. Changes to
 * the start, where the site runs and the database; Esc that keeps the
 * answer. Each run is a dry run.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { maskConnectionString } from "../prompts/connection-question";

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
  calls: [] as string[],
  dialects: [] as string[],
}));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async (dialect: string, url: string) => {
    connection.calls.push(url);
    connection.dialects.push(dialect);
    // A string naming an unreachable host fails, as a real server would.
    if (url.includes("unreachable")) {
      return {
        ok: false,
        cause: "unreachable",
        message: "Can't reach the PostgreSQL server.",
        canCreate: false,
      };
    }
    return { ok: true, server: "PostgreSQL 17.2", database: "app" };
  },
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  connection.calls.length = 0;
  connection.dialects.length = 0;
  freshTerminal();
  dir = await makeWorkdir("nextly-review-change-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/**
 * From Create project, how many rows up each "Change" of a Website review
 * is (name, start, host, db, features, images, agents, rules, then the
 * package manager and git).
 */
const UP_TO = {
  git: 1,
  packageManager: 2,
  agentRules: 3,
  agents: 4,
  images: 5,
  features: 6,
  db: 7,
  host: 8,
  start: 9,
} as const;

const changeAt = (row: keyof typeof UP_TO): Step => ({
  on: REVIEW,
  keys: [...Array.from({ length: UP_TO[row] }, () => KEYS.up), KEYS.enter],
});

/** The titles asked between two reviews, in order. */
function askedTitles(screens: string[]): string[] {
  return screens
    .map(screen => {
      const lines = screen.split("\n");
      return lines.findLast(line => line.startsWith("◆ "))?.slice(2) ?? "";
    })
    .filter(title => !title.startsWith("Check your answers"));
}

async function guidedRun(args: string[], steps: Step[]) {
  const driver = drive(steps);
  const result = await withDriver(
    run([...args, "--dry-run"], { cwd: work, tty: true }),
    driver
  );
  return { result, screens: driver.screens };
}

const toReview: Step = { on: "◆ How do you want to start?", keys: [KEYS.tab] };

describe("Change on where the site runs", () => {
  it("asks it, then the database and images on Vercel's defaults, then the review with the warning", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.tab] },
        changeAt("host"),
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.enter] },
        // PostgreSQL is pre-selected for Vercel; keep SQLite.
        { on: "◆ Database", keys: [KEYS.up, KEYS.enter] },
        { on: "◆ Where are uploaded images kept?", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(askedTitles(screens)).toEqual([
      "How do you want to start?",
      "Where will the site run?",
      "Where will the site run?",
      "Database",
      "Where are uploaded images kept?",
    ]);
    // Each asked with its answer filled in, then on the new default.
    expect(screens[3]).toContain("› ● Not sure yet");
    expect(screens[4]).toContain("› ● PostgreSQL");
    expect(screens[5]).toContain("› ● Vercel Blob");
    // Every answered line stays on screen: the first run's, and the change's.
    expect(screens[5]).toContain("◇ How do you want to start? · Website");
    expect(screens[5]).toContain("◇ Where will the site run? · Vercel");
    expect(screens[5]).toContain("◇ Database · SQLite");
    const review = reviewOf(screens[6] ?? "");
    expect(review).toMatch(/Where will the site run\? +Vercel +Change/);
    expect(review).toContain(
      "  ▲ SQLite on Vercel loses data on every deploy. Pick PostgreSQL or MySQL."
    );
    expect(result.shown).toContain("host: vercel");
    expect(result.shown).toContain("db: sqlite");
    expect(result.shown).toContain("images: vercel-blob");
  });

  it("leaves everything as it was on Esc", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        changeAt("host"),
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.esc] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens[3] ?? "")).toMatch(
      /Where will the site run\? +Not sure yet +Change/
    );
    expect(result.shown).toContain("host: unsure");
  });
});

describe("Change on the start", () => {
  it("Website to Blank asks the features again, none ticked", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        changeAt("start"),
        { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
        { on: "◆ Features", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(askedTitles(screens).slice(1)).toEqual([
      "How do you want to start?",
      "Features",
    ]);
    expect(screens[3]).toContain("› [ ] Page Builder");
    expect(result.shown).toContain("start: blank");
    expect(result.shown).toContain("features: none");
  });

  it("Website to Plugin asks nothing more: the site's questions go", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        changeAt("start"),
        {
          on: "◆ How do you want to start?",
          keys: [KEYS.down, KEYS.down, KEYS.enter],
        },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens[3] ?? "")).not.toContain("Database");
    expect(result.shown).toContain("start: plugin");
  });

  it("Plugin to Website asks each site question it brings back", async () => {
    const { result, screens } = await guidedRun(
      ["my-app", "--start", "plugin"],
      [
        { on: "◆ Set up coding tools?", keys: [KEYS.tab] },
        // A Plugin's review: name, start, agents, rules, package manager, git.
        {
          on: REVIEW,
          keys: [...Array.from({ length: 5 }, () => KEYS.up), KEYS.enter],
        },
        {
          on: "◆ How do you want to start?",
          keys: [KEYS.up, KEYS.up, KEYS.enter],
        },
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        { on: "◆ Database", keys: [KEYS.enter] },
        { on: "◆ Features", keys: [KEYS.enter] },
        { on: "◆ Where are uploaded images kept?", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(askedTitles(screens).slice(1)).toEqual([
      "How do you want to start?",
      "Where will the site run?",
      "Database",
      "Features",
      "Where are uploaded images kept?",
    ]);
    expect(result.shown).toContain("start: website");
  });
});

describe("Change on the database", () => {
  it("SQLite to PostgreSQL asks the connection string, tests it, then the review", async () => {
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        changeAt("db"),
        { on: "◆ Database", keys: [KEYS.down, KEYS.enter] },
        { on: "◆ PostgreSQL connection string", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(askedTitles(screens).slice(1)).toEqual([
      "Database",
      "PostgreSQL connection string",
    ]);
    expect(connection.calls).toEqual(["postgres://localhost:5432/my_app"]);
    expect(reviewOf(screens[4] ?? "")).toMatch(
      /PostgreSQL connection string +postgres:\/\/localhost:5432\/my_app +Change/
    );
    expect(result.shown).toContain("db: postgres");
  });
});

describe("a change that moves the database by a reset", () => {
  it("drops the old connection string, even when the rest is skipped", async () => {
    const { result, screens } = await guidedRun(
      [
        "my-app",
        "--db",
        "mysql",
        "--database-url",
        "mysql://localhost:3306/app",
      ],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        // The connection string's row puts where it runs one row higher.
        {
          on: REVIEW,
          keys: [...Array.from({ length: 9 }, () => KEYS.up), KEYS.enter],
        },
        // Vercel resets the database to PostgreSQL; Tab skips the rest.
        { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.shown).toContain("db: postgres");
    const review = reviewOf(screens.at(-1) ?? "");
    expect(review).not.toContain("mysql://");
    expect(review).toMatch(
      /PostgreSQL connection string +postgres:\/\/localhost:5432\/my_app +Change/
    );
    // The new string is tested as PostgreSQL before the review opens.
    expect(connection.dialects.at(-1)).toBe("postgresql");
    expect(connection.calls.at(-1)).toBe("postgres://localhost:5432/my_app");
  });
});

describe("a connection that fails after a change", () => {
  it("goes to the database question on Back to the database question", async () => {
    const { result, screens } = await guidedRun(
      [
        "my-app",
        "--db",
        "postgres",
        "--database-url",
        "postgres://localhost:5432/app",
      ],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        // The connection string's row, seven up from Create project.
        {
          on: REVIEW,
          keys: [...Array.from({ length: 7 }, () => KEYS.up), KEYS.enter],
        },
        {
          on: "◆ PostgreSQL connection string",
          keys: [
            ...Array.from({ length: 60 }, () => KEYS.backspace),
            ..."postgres://unreachable:5432/app",
            KEYS.enter,
          ],
        },
        // Try again, Change the connection string, Back to the database question.
        { on: "◆ What now?", keys: [KEYS.down, KEYS.down, KEYS.enter] },
        { on: "◆ Database", keys: [KEYS.enter] },
        { on: "◆ PostgreSQL connection string", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(ui.asked).toEqual([]);
    expect(askedTitles(screens).slice(-2)).toEqual([
      "Database",
      "PostgreSQL connection string",
    ]);
  });
});

describe("a flag's connection string replaced at its failed test", () => {
  it("is not tested again after Back", async () => {
    const { result } = await guidedRun(
      [
        "my-app",
        "--db",
        "postgres",
        "--database-url",
        "postgres://unreachable:5432/app",
      ],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.tab] },
        // Change the connection string, to one that connects.
        { on: "◆ What now?", keys: [KEYS.down, KEYS.enter] },
        {
          on: "◆ PostgreSQL connection string (hidden)",
          keys: [..."postgres://localhost:5432/good", KEYS.enter],
        },
        // Back from the review, to the last question, then on to the review.
        { on: REVIEW, keys: [KEYS.down, KEYS.enter] },
        { on: "◆ Add their permission rules?", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(connection.calls).toEqual([
      "postgres://unreachable:5432/app",
      "postgres://localhost:5432/good",
    ]);
  });
});

describe("a database given by flag, its connection failing in the questions", () => {
  it("opens the database question on Back to the database question", async () => {
    const { result, screens } = await guidedRun(
      ["my-app", "--db", "postgres"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        {
          on: "◆ PostgreSQL connection string",
          keys: [
            ...Array.from({ length: 60 }, () => KEYS.backspace),
            ..."postgres://unreachable:5432/app",
            KEYS.enter,
          ],
        },
        { on: "◆ What now?", keys: [KEYS.down, KEYS.down, KEYS.enter] },
        // MySQL instead, on its own local address.
        { on: "◆ Database", keys: [KEYS.down, KEYS.enter] },
        { on: "◆ MySQL connection string", keys: [KEYS.enter] },
        { on: "◆ Features", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(askedTitles(screens).slice(2, 6)).toEqual([
      "PostgreSQL connection string",
      "What now?",
      "Database",
      "MySQL connection string",
    ]);
    expect(result.shown).toContain("db: mysql");
  });
});

describe("Esc at a failed connection test", () => {
  const typeString = (url: string): string[] => [
    ...Array.from({ length: 60 }, () => KEYS.backspace),
    ...url,
    KEYS.enter,
  ];

  it("on its choices goes back to the string, as typed", async () => {
    const { result, screens } = await guidedRun(
      ["my-app", "--db", "postgres"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        {
          on: "◆ PostgreSQL connection string",
          keys: typeString("postgres://unreachable:5432/app"),
        },
        { on: "◆ What now?", keys: [KEYS.esc] },
        {
          on: "◆ PostgreSQL connection string",
          keys: typeString("postgres://localhost:5432/app"),
        },
        { on: "◆ Features", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[4]).toContain(
      `  ${maskConnectionString("postgres://unreachable:5432/app", true)}`
    );
    expect(ui.asked).toEqual([]);
    expect(connection.calls.at(-1)).toBe("postgres://localhost:5432/app");
  });

  it("on a changed string goes back to the string too", async () => {
    const { result, screens } = await guidedRun(
      ["my-app", "--db", "postgres"],
      [
        { on: "◆ How do you want to start?", keys: [KEYS.enter] },
        { on: "◆ Where will the site run?", keys: [KEYS.enter] },
        {
          on: "◆ PostgreSQL connection string",
          keys: typeString("postgres://unreachable:5432/app"),
        },
        { on: "◆ What now?", keys: [KEYS.down, KEYS.enter] },
        { on: "◆ PostgreSQL connection string (hidden)", keys: [KEYS.esc] },
        {
          on: "◆ PostgreSQL connection string",
          keys: typeString("postgres://localhost:5432/app"),
        },
        { on: "◆ Features", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(screens[5]).toContain(
      `  ${maskConnectionString("postgres://unreachable:5432/app", true)}`
    );
  });
});

describe("Change on the project name, to a folder that has files", () => {
  it("returns to the review, the name as it was, on Cancel operation", async () => {
    await mkdir(path.join(work, "taken", "src"), { recursive: true });
    const { result, screens } = await guidedRun(
      ["my-app"],
      [
        toReview,
        // The project name, ten up from Create project.
        {
          on: REVIEW,
          keys: [...Array.from({ length: 10 }, () => KEYS.up), KEYS.enter],
        },
        {
          on: "◆ Project name",
          keys: [
            ...Array.from({ length: 20 }, () => KEYS.backspace),
            ..."taken",
            KEYS.enter,
          ],
        },
        // Cancel operation.
        { on: "◆ Target directory", keys: [KEYS.enter] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]
    );
    expect(result.code, result.stderr).toBe(0);
    expect(reviewOf(screens.at(-1) ?? "")).toMatch(
      /Project name +my-app +Change/
    );
  });
});
