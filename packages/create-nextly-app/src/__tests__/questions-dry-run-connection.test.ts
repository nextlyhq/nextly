/**
 * A dry run on a terminal changes nothing, the database server included:
 * when the connection test finds the database missing, a real run offers to
 * create it, and a dry run does not.
 */
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS } from "./clack-recorder";
import { run } from "./flags-harness";
import { drive, freshTerminal, withDriver } from "./questions-harness";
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
// Counts each time the database would be created.
const created = vi.hoisted(() => ({ count: 0 }));
vi.mock("../connection-test/create-database", () => ({
  createDatabase: async () => {
    created.count += 1;
    return undefined;
  },
}));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: false,
    cause: "database-missing",
    message: 'The database "app" does not exist.',
    database: "app",
    canCreate: true,
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  created.count = 0;
  freshTerminal();
  dir = await makeWorkdir("nextly-dry-run-connection-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** Skips to the review, which tests the string; what "What now?" offers, then cancel. */
async function missingDatabase(extra: string[]) {
  const driver = drive([
    { on: "◆ How do you want to start?", keys: [KEYS.tab] },
    { on: "◆ What now?", keys: [KEYS.ctrlC] },
  ]);
  const result = await withDriver(
    run(
      [
        "my-app",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://localhost:5432/app",
        ...extra,
      ],
      { cwd: work, tty: true }
    ),
    driver
  );
  const shown = driver.screens[1] ?? "";
  return { result, offered: shown.slice(shown.lastIndexOf("◆ What now?")) };
}

describe("a missing database", () => {
  it("is offered to be created on a real run", async () => {
    const { result, offered } = await missingDatabase([]);
    expect(result.code).toBe(130);
    expect(offered).toContain('Create "app" on this machine');
    for (const choice of [
      "Try again",
      "Change the connection string",
      "Back to the database question",
    ]) {
      expect(offered).toContain(choice);
    }
    expect(await readdir(work)).toEqual([]);
  });

  it("is not offered to be created on a dry run", async () => {
    const { result, offered } = await missingDatabase(["--dry-run"]);
    expect(result.code).toBe(130);
    expect(offered).not.toContain("Create");
    expect(offered).toContain("Try again");
    expect(await readdir(work)).toEqual([]);
  });
});

describe("Tab at a failed connection test", () => {
  it("chooses nothing: no database is created, the choices stay open", async () => {
    const driver = drive([
      { on: "◆ How do you want to start?", keys: [KEYS.tab] },
      // Create is highlighted first; Tab must not choose it, and the same
      // choices stay open for the arrow that follows.
      { on: "◆ What now?", keys: [KEYS.tab, KEYS.down] },
      { on: "› ● Try again", keys: [KEYS.ctrlC] },
    ]);
    const result = await withDriver(
      run(
        [
          "my-app",
          "--db",
          "postgres",
          "--database-url",
          "postgresql://localhost:5432/app",
        ],
        { cwd: work, tty: true }
      ),
      driver
    );
    expect(result.code).toBe(130);
    expect(created.count).toBe(0);
    // Skip to review is not offered there.
    expect(driver.screens[1]).not.toContain("tab Skip to review");
  });
});
