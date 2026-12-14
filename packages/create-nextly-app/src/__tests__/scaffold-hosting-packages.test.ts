/**
 * `--host` decides the hosting packages a new project declares. On Vercel with
 * PostgreSQL or MySQL the adapter hands its pool to `attachDatabasePool` from
 * `@vercel/functions`, which keeps a function alive until its idle connections
 * close; without the package it only warns. The real program runs from its
 * flags to the package.json it writes, with fake package managers on PATH (see
 * scaffold-harness).
 */
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { run } from "./flags-harness";
import { REVIEW, drive, freshTerminal, withDriver } from "./questions-harness";
import {
  HERMETIC,
  TEMPLATES,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  runCli,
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
// The server the connection string names is not there; what the test before
// writing does with a real or an unreachable one is connection-test*'s. The
// flags' check reads the package's entry, the guided questions' this module.
const connected = vi.hoisted(() => async () => ({
  ok: true as const,
  server: "PostgreSQL 17.2",
  database: "app",
}));
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
  testConnection: connected,
}));
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: connected,
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  freshTerminal();
  captureConsole();
  dir = await makeWorkdir("nextly-hosting-");
  work = path.join(dir, "work");
  await mkdir(work);
  await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  // A DATABASE_URL on the machine running the tests would answer for the
  // connection string.
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

async function scaffoldedDependencies(
  host: string
): Promise<{ code: number; dependencies: Record<string, string> }> {
  const code = await runCli(
    [
      "my-app",
      "--yes",
      "--start",
      "blank",
      "--host",
      host,
      "--db",
      "postgres",
      "--database-url",
      "postgresql://localhost:5432/app",
      ...HERMETIC,
    ],
    { cwd: work }
  );
  const manifest = JSON.parse(
    await readFile(path.join(work, "my-app", "package.json"), "utf-8")
  ) as { dependencies: Record<string, string> };
  return { code, dependencies: manifest.dependencies };
}

describe("--host decides the hosting packages a new project declares", () => {
  it("--host vercel with PostgreSQL declares @vercel/functions", async () => {
    const run = await scaffoldedDependencies("vercel");

    expect(run.code).toBe(0);
    expect(run.dependencies["@vercel/functions"]).toBeDefined();
  });

  it("--host server with PostgreSQL declares none", async () => {
    const run = await scaffoldedDependencies("server");

    expect(run.code).toBe(0);
    // The scaffold was written: its adapter is there, the package is not.
    expect(run.dependencies["@nextlyhq/adapter-postgres"]).toBeDefined();
    expect(run.dependencies["@vercel/functions"]).toBeUndefined();
  });
});

describe("the guided questions decide them too", () => {
  // Answered on a terminal, the host reaches the project's package.json by
  // the guided setup's own path, not through the flags'.
  it("Vercel and PostgreSQL, chosen by the questions, declare @vercel/functions", async () => {
    const driver = drive([
      // Blank is one down from Website.
      { on: "◆ How do you want to start?", keys: [KEYS.down, KEYS.enter] },
      // Vercel is one down from "Not sure yet".
      { on: "◆ Where will the site run?", keys: [KEYS.down, KEYS.enter] },
      // PostgreSQL is pre-selected on Vercel.
      { on: "◆ Database", keys: [KEYS.enter] },
      {
        on: "◆ PostgreSQL connection string",
        keys: [
          ...Array.from({ length: 60 }, () => KEYS.backspace),
          ..."postgresql://localhost:5432/app",
          KEYS.enter,
        ],
      },
      { on: "◆ Features", keys: [KEYS.enter] },
      { on: "◆ Where are uploaded images kept?", keys: [KEYS.enter] },
      { on: "◆ Set up coding tools?", keys: [KEYS.enter] },
      { on: "◆ Add their permission rules?", keys: [KEYS.enter] },
      { on: REVIEW, keys: [KEYS.enter] },
    ]);
    const made = await withDriver(
      run(["my-app", "--local-template", TEMPLATES], { cwd: work, tty: true }),
      driver
    );

    expect(made.code, made.stderr).toBe(0);
    const manifest = JSON.parse(
      await readFile(path.join(work, "my-app", "package.json"), "utf-8")
    ) as { dependencies: Record<string, string> };
    expect(manifest.dependencies["@nextlyhq/adapter-postgres"]).toBeDefined();
    expect(manifest.dependencies["@vercel/functions"]).toBeDefined();
  });
});
