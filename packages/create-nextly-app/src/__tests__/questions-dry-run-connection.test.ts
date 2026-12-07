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
import { drive, freshTerminal } from "./questions-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

// What each "What now?" offered, and the answer it gets.
const offered = vi.hoisted(() => ({ options: [] as string[][] }));
vi.mock("@clack/prompts", async () => {
  const recorder = (await import("./clack-recorder")).clack();
  return {
    ...recorder,
    select: async (prompt: { options: { value: string }[] }) => {
      offered.options.push(prompt.options.map(option => option.value));
      return "back";
    },
  };
});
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
  offered.options.length = 0;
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

/** Skips to the review, which tests the string; then cancels at the database question. */
async function missingDatabase(extra: string[]) {
  const driver = drive([
    { on: "◆ How do you want to start?", keys: [KEYS.tab] },
    { on: "◆ Database", keys: [KEYS.ctrlC] },
  ]);
  const result = await run(
    [
      "my-app",
      "--db",
      "postgres",
      "--database-url",
      "postgresql://localhost:5432/app",
      ...extra,
    ],
    { cwd: work, tty: true }
  );
  await driver.done;
  return result;
}

describe("a missing database", () => {
  it("is offered to be created on a real run", async () => {
    const result = await missingDatabase([]);
    expect(result.code).toBe(130);
    expect(offered.options).toEqual([["create", "retry", "change", "back"]]);
    expect(await readdir(work)).toEqual([]);
  });

  it("is not offered to be created on a dry run", async () => {
    const result = await missingDatabase(["--dry-run"]);
    expect(result.code).toBe(130);
    expect(offered.options).toEqual([["retry", "change", "back"]]);
    expect(await readdir(work)).toEqual([]);
  });
});
