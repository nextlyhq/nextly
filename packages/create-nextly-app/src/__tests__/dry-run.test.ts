/**
 * `--dry-run` tests the connection, says the plan and its warnings, and
 * writes, installs and sends nothing: the folder is as it was, no package
 * manager runs, usage data is never started, and nothing leaves the machine.
 * Telemetry is the real module here, watched rather than replaced, so a run
 * that started it would be seen.
 */
import http from "node:http";
import https from "node:https";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEYS, ui } from "./clack-recorder";
import { documentOf, run } from "./flags-harness";
import { REVIEW, drive, freshTerminal, withDriver } from "./questions-harness";
import {
  type FakeRun,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async importOriginal => {
  const real = await importOriginal<typeof import("@nextlyhq/telemetry")>();
  return {
    ...real,
    openToolsUsage: vi.fn(real.openToolsUsage),
    readMachineUsage: vi.fn(real.readMachineUsage),
    saveMachineUsageOff: vi.fn(real.saveMachineUsageOff),
  };
});
const connection = vi.hoisted(() => ({
  result: { ok: true } as Record<string, unknown>,
  calls: 0,
}));
// The guided setup draws on a terminal of the test's own.
vi.mock("../prompts/guided-terminal", async () =>
  (await import("./questions-harness")).guidedTerminalModule()
);
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => {
    connection.calls += 1;
    return connection.result;
  },
}));

const telemetry = await import("@nextlyhq/telemetry");

let dir: string;
let work: string;
let fakes: FakeRun;

/** Every folder and file under `root`, relative to it. */
async function listing(root: string): Promise<string[]> {
  return (await readdir(root, { recursive: true })).map(String).sort();
}

beforeEach(async () => {
  dir = await makeWorkdir("nextly-dry-run-");
  work = path.join(dir, "work");
  await mkdir(work);
  fakes = await installFakeManagers(dir);
  // Sending would otherwise be on: the run must not depend on it being off.
  for (const name of ["DO_NOT_TRACK", "NEXTLY_TELEMETRY_DISABLED", "CI"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("DATABASE_URL", "");
  connection.result = { ok: true, server: "PostgreSQL 17.2", database: "app" };
  connection.calls = 0;
  ui.reset();
  vi.mocked(telemetry.openToolsUsage).mockClear();
  vi.mocked(telemetry.readMachineUsage).mockClear();
  vi.mocked(telemetry.saveMachineUsageOff).mockClear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** Spies on every way a request leaves the process. */
function watchNetwork() {
  return [
    vi.spyOn(globalThis, "fetch"),
    vi.spyOn(http, "request"),
    vi.spyOn(https, "request"),
  ];
}

describe("--dry-run --json in an empty folder", () => {
  it("leaves the folder as it was, runs no package manager and sends nothing", async () => {
    const network = watchNetwork();
    const before = await listing(work);
    const result = await run(["my-app", "--yes", "--dry-run", "--json"], {
      cwd: work,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.plan.start).toBe("website");
    expect(await listing(work)).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
    expect(telemetry.openToolsUsage).not.toHaveBeenCalled();
    expect(telemetry.readMachineUsage).not.toHaveBeenCalled();
    expect(telemetry.saveMachineUsageOff).not.toHaveBeenCalled();
    for (const spy of network) expect(spy).not.toHaveBeenCalled();
  });

  it("tests the connection, and writes nothing once it passes", async () => {
    const result = await run(
      [
        "my-app",
        "--yes",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://localhost:5432/app",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(connection.calls).toBe(1);
    expect(await readdir(work)).toEqual([]);
    expect(documentOf(result).result?.next).toEqual([
      "Run the same command without --dry-run to create it.",
    ]);
  });

  it("stops when the connection test fails, nothing written", async () => {
    connection.result = {
      ok: false,
      cause: "unreachable",
      message: "Can't reach the PostgreSQL server at 127.0.0.1:1.",
    };
    const result = await run(
      [
        "my-app",
        "--yes",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://127.0.0.1:1/app",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    expect(documentOf(result).ok).toBe(false);
    expect(await readdir(work)).toEqual([]);
    expect(await fakes.calls()).toEqual([]);
  });
});

/** A Next.js app at `app`, on the supported releases, with `extra` deps. */
async function existingApp(
  app: string,
  options: { router: "app" | "pages"; extra?: Record<string, string> }
): Promise<void> {
  await mkdir(path.join(app, "src", options.router), { recursive: true });
  await writeFile(
    path.join(app, "package.json"),
    JSON.stringify({
      name: "app",
      dependencies: {
        next: "^16.4.1",
        react: "^19.3.0",
        "react-dom": "^19.3.0",
        ...options.extra,
      },
    })
  );
  await writeFile(path.join(app, "next.config.ts"), "export default {};\n");
}

describe("--dry-run on a terminal", () => {
  it("tests a connection string it was given, and offers what to do when it fails", async () => {
    connection.result = {
      ok: false,
      cause: "unreachable",
      message: "Can't reach the PostgreSQL server at 127.0.0.1:1.",
    };
    freshTerminal();
    const driver = drive([
      { on: "◆ Where will the site run?", keys: [KEYS.tab] },
      // Try again, Change the connection string, Back to the database question.
      { on: "◆ What now?", keys: [KEYS.down, KEYS.down, KEYS.enter] },
      { on: "◆ Database", keys: [KEYS.ctrlC] },
    ]);
    const result = await withDriver(
      run(
        [
          "my-app",
          "--start",
          "blank",
          "--db",
          "postgres",
          "--database-url",
          "postgresql://127.0.0.1:1/app",
          "--dry-run",
        ],
        { cwd: work, tty: true }
      ),
      driver
    );
    expect(connection.calls).toBe(1);
    expect(ui.asked).toEqual([]);
    expect(result.code).toBe(130);
    expect(await readdir(work)).toEqual([]);
  });
});

describe("--dry-run after a folder conflict is answered", () => {
  // Launched through npm, into a folder holding a pnpm lockfile.
  for (const [choice, manager] of [
    ["remove", "npm"],
    ["ignore", "pnpm"],
  ] as const) {
    it(`plans the package manager the install uses: ${choice} gives ${manager}`, async () => {
      vi.stubEnv("npm_config_user_agent", "npm/10.9.0 node/v24.21.0 linux x64");
      const target = path.join(work, "my-app");
      await mkdir(target);
      await writeFile(
        path.join(target, "pnpm-lock.yaml"),
        "lockfileVersion: '9.0'\n"
      );
      freshTerminal();
      const driver = drive([
        // Cancel operation, Remove existing files, Ignore files.
        {
          on: "◆ Target directory",
          keys: [
            ...(choice === "remove" ? [KEYS.down] : [KEYS.down, KEYS.down]),
            KEYS.enter,
          ],
        },
        { on: "◆ Where will the site run?", keys: [KEYS.tab] },
        { on: REVIEW, keys: [KEYS.enter] },
      ]);
      const result = await run(
        [
          "my-app",
          "--start",
          "blank",
          "--db",
          "sqlite",
          "--agents",
          "none",
          "--no-git",
          "--dry-run",
        ],
        { cwd: work, tty: true }
      );
      await driver.done;
      expect(result.code, result.stderr).toBe(0);
      expect(result.shown).toContain(`package-manager: ${manager}`);
      expect(await readdir(target)).toEqual(["pnpm-lock.yaml"]);
    });
  }
});

describe("createNextly called with planAnswers alone", () => {
  it("makes its choices from them, asking nothing", async () => {
    const { createNextly } = await import("../create-nextly");
    let finished: { path: string } | undefined;
    await createNextly({
      cwd: work,
      projectNameFromArg: "app",
      interactive: false,
      dryRun: true,
      planAnswers: { start: "blank", db: "sqlite", agents: [] },
      onFinished: result => {
        finished = result;
      },
    });
    expect(ui.asked).toEqual([]);
    expect(finished?.path).toBe(path.join(work, "app"));
    expect(await readdir(work)).toEqual([]);
  });
});

describe("--dry-run in an existing app", () => {
  it("is refused, as the real run is, where the app has Nextly at another version", async () => {
    const app = path.join(dir, "app");
    await existingApp(app, { router: "app", extra: { nextly: "0.0.1" } });
    const before = await listing(app);
    const result = await run([".", "--yes", "--dry-run", "--json"], {
      cwd: app,
    });
    expect(result.code).toBe(1);
    expect(documentOf(result).ok).toBe(false);
    expect(await listing(app)).toEqual(before);
  });

  it("is refused, as the real run is, where the app has no App Router", async () => {
    const app = path.join(dir, "app");
    await existingApp(app, { router: "pages" });
    const result = await run([".", "--yes", "--dry-run", "--json"], {
      cwd: app,
    });
    expect(result.code).toBe(1);
    expect(documentOf(result).errors[0]?.message).toContain("App Router");
  });

  it("plans the package manager the install uses: a workspace member's is its workspace's", async () => {
    // Launched through npm, inside a Yarn workspace; the member has no
    // lockfile of its own, so the install, and the plan, use Yarn.
    vi.stubEnv("npm_config_user_agent", "npm/10.9.0 node/v24.21.0 linux x64");
    const root = path.join(dir, "repo");
    const app = path.join(root, "app");
    await existingApp(app, { router: "app" });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ private: true, workspaces: ["app"] })
    );
    await writeFile(path.join(root, "yarn.lock"), "# yarn\n");
    const result = await run([".", "--yes", "--dry-run", "--json"], {
      cwd: app,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.plan.packageManager).toBe("yarn");
  });

  it("passes for an app ready for Nextly, writing nothing", async () => {
    const app = path.join(dir, "app");
    await existingApp(app, { router: "app" });
    const before = await listing(app);
    const result = await run([".", "--yes", "--dry-run", "--json"], {
      cwd: app,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(documentOf(result).result?.path).toBe(app);
    expect(await listing(app)).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
  });
});

describe("--dry-run as text", () => {
  it("says the plan and its warnings, and that nothing was written", async () => {
    const result = await run(
      [
        "my-app",
        "--yes",
        "--host",
        "vercel",
        "--db",
        "sqlite",
        "--features",
        "seo",
        "--dry-run",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    const said = `${result.shown}\n${result.stdout}\n${result.stderr}`;
    for (const line of [
      "start: website",
      "host: vercel",
      "db: sqlite",
      "features: seo",
      "images: vercel-blob",
      "SQLite on Vercel loses data",
      "Nothing was written",
    ]) {
      expect(said).toContain(line);
    }
    expect(await readdir(work)).toEqual([]);
    expect(telemetry.openToolsUsage).not.toHaveBeenCalled();
    expect(telemetry.readMachineUsage).not.toHaveBeenCalled();
    expect(telemetry.saveMachineUsageOff).not.toHaveBeenCalled();
  });
});
