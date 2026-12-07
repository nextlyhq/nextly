/**
 * create-nextly-app with no terminal: every answer comes from a flag, and a
 * run that lacks one stops before writing anything, naming the flags. The
 * real program runs in-process against a temporary folder, with fake package
 * managers on PATH (see scaffold-harness).
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scriptRunner } from "../utils/package-manager-commands";

import { ui } from "./clack-recorder";
import {
  type FakeRun,
  HERMETIC,
  LOCKFILES,
  type Manager,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  printed,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// These runs are about other things than the connection: the server they
// name is not there, so the test before writing answers "connected". What it
// does with a real or an unreachable server is connection-test*.test.ts's.
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

let dir: string;
let fakes: FakeRun;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-noninteractive-");
  fakes = await installFakeManagers(dir);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const allOutput = () => [...ui.out, ...printed].join("\n");

describe("create-nextly-app without a terminal", () => {
  it("stdin closed and no flags: nothing written, the flag named", async () => {
    vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
    // A DATABASE_URL on the machine running the tests would answer for a
    // missing --database-url.
    vi.stubEnv("DATABASE_URL", "");
    const work = path.join(dir, "work");
    await mkdir(work);

    const code = await runCli([], { cwd: work });

    expect(code).toBe(1);
    expect(ui.asked).toEqual([]);
    expect(await readdir(work)).toEqual([]);
    expect(await fakes.calls()).toEqual([]);
    const said = allOutput();
    expect(said).toContain("no terminal");
    for (const flag of [
      "a project folder",
      "--start <website|blank|plugin>",
      "--db <sqlite|postgres|mysql>",
      "--database-url",
      "--agents <claude-code,cursor,codex|none>",
    ]) {
      expect(said).toContain(flag);
    }
    // The schema approach is no longer asked, and the old names not taught.
    for (const retired of ["--approach", "--template", "--no-skills"]) {
      expect(said).not.toContain(retired);
    }
  });

  it("names only what is missing: the connection string for postgresql", async () => {
    const work = path.join(dir, "work");
    await mkdir(work);

    const code = await runCli(
      ["my-app", "-t", "blank", "-d", "postgresql", "--no-skills"],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    const said = allOutput();
    expect(said).toContain("--database-url");
    expect(said).not.toContain("--start <");
    expect(said).not.toContain("--db <");
  });

  it("names only what is missing, given in the new spellings", async () => {
    const work = path.join(dir, "work");
    await mkdir(work);

    const code = await runCli(
      ["my-app", "--start", "blank", "--db", "mysql", "--agents", "none"],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(await readdir(work)).toEqual([]);
    const said = allOutput();
    expect(said).toContain("--database-url");
    expect(said).not.toContain("--agents <");
  });

  it("names --approach for the blog template, whose question it still answers", async () => {
    const work = path.join(dir, "work");
    await mkdir(work);

    const code = await runCli(
      ["my-app", "-t", "blog", "--db", "sqlite", "--agents", "none"],
      { cwd: work }
    );

    expect(code).toBe(1);
    expect(allOutput()).toContain("--approach <code-first|visual>");
  });

  it("a preset answers everything it holds, and its defaults the rest", async () => {
    const work = path.join(dir, "work");
    await mkdir(work);
    await writeFile(
      path.join(work, "team.json"),
      JSON.stringify({ version: 1, answers: { start: "blank" } })
    );

    const code = await runCli(
      ["my-app", "--preset", "./team.json", "--dry-run"],
      { cwd: work }
    );

    expect(allOutput()).not.toContain("these answers were not given");
    expect(code).toBe(0);
    expect(await readdir(work)).toEqual(["team.json"]);
  });

  it("a folder that already holds files is refused, even with --yes", async () => {
    const work = path.join(dir, "work");
    await mkdir(path.join(work, "my-app"), { recursive: true });
    await writeFile(path.join(work, "my-app", "notes.txt"), "mine");

    const code = await runCli(["my-app", "--yes", ...HERMETIC], { cwd: work });

    expect(code).toBe(1);
    expect(ui.asked).toEqual([]);
    expect(await readdir(path.join(work, "my-app"))).toEqual(["notes.txt"]);
    expect(allOutput()).toContain('"my-app" already holds files');
  });

  for (const manager of ["npm", "pnpm", "yarn", "bun"] as Manager[]) {
    it(`stdin closed and every flag given (${manager}): no prompt, installed with ${manager}, its lockfile only`, async () => {
      // Launched through another manager, so the flag is what decides.
      vi.stubEnv(
        "npm_config_user_agent",
        manager === "npm" ? USER_AGENTS.pnpm : USER_AGENTS.npm
      );
      const work = path.join(dir, "work");
      await mkdir(work);

      const code = await runCli(
        [
          "my-app",
          "-t",
          "blank",
          "-d",
          "postgresql",
          "--database-url",
          "postgresql://localhost:5432/app",
          "--package-manager",
          manager,
          "--no-git",
          "--yes",
          ...HERMETIC,
        ],
        { cwd: work }
      );

      expect(allOutput()).not.toContain("unexpected prompt");
      expect(code).toBe(0);
      expect(ui.asked).toEqual([]);
      const project = path.join(work, "my-app");
      const installs = (await fakes.calls()).filter(
        call => call.args[0] === "install" && call.cwd === project
      );
      expect(installs.map(call => call.manager)).toEqual([manager]);
      const files = await readdir(project);
      const lockfiles = Object.values(LOCKFILES).filter(file =>
        files.includes(file)
      );
      expect(lockfiles).toEqual([LOCKFILES[manager]]);
      // Every command it prints names that manager too.
      expect(allOutput()).toContain(`${scriptRunner(manager)} dev`);
      // --no-git is parsed only: the scaffold makes no repository either way.
      expect(files).not.toContain(".git");
    });
  }

  it("an app installed with pnpm is refused --package-manager npm, untouched", async () => {
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    const manifest = JSON.stringify({
      name: "app",
      dependencies: {
        next: "^16.4.1",
        react: "^19.3.0",
        "react-dom": "^19.3.0",
      },
    });
    await writeFile(path.join(app, "package.json"), manifest);
    await writeFile(
      path.join(app, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");
    const before = (await readdir(app)).sort();

    const code = await runCli(
      [".", "--package-manager", "npm", "--yes", ...HERMETIC],
      { cwd: app }
    );

    expect(code).toBe(1);
    expect((await readdir(app)).sort()).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain("set up for pnpm");
    expect(allOutput()).toContain("--package-manager pnpm");
  });

  it("a stale lockfile beside another declared manager is refused either flag, untouched", async () => {
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    const manifest = JSON.stringify({
      name: "app",
      packageManager: "yarn@4.9.2",
      dependencies: {
        next: "^16.4.1",
        react: "^19.3.0",
        "react-dom": "^19.3.0",
      },
    });
    await writeFile(path.join(app, "package.json"), manifest);
    await writeFile(
      path.join(app, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");
    const before = (await readdir(app)).sort();

    const code = await runCli(
      [".", "--package-manager", "pnpm", "--yes", ...HERMETIC],
      { cwd: app }
    );

    expect(code).toBe(1);
    expect((await readdir(app)).sort()).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain(
      "pnpm (its lockfile) and yarn (its package.json)"
    );
  });

  it("an app with a stale lockfile beside pnpm's is refused --package-manager pnpm, untouched", async () => {
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        name: "app",
        dependencies: {
          next: "^16.4.1",
          react: "^19.3.0",
          "react-dom": "^19.3.0",
        },
      })
    );
    await writeFile(
      path.join(app, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(path.join(app, "yarn.lock"), "# stale\n");
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");
    const before = (await readdir(app)).sort();

    const code = await runCli(
      [".", "--package-manager", "pnpm", "--yes", ...HERMETIC],
      { cwd: app }
    );

    expect(code).toBe(1);
    expect((await readdir(app)).sort()).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain(
      "pnpm (its lockfile) and yarn (its lockfile)"
    );
  });

  it("a new project inside a yarn workspace is refused --package-manager npm, nothing written", async () => {
    const root = path.join(dir, "repo");
    const apps = path.join(root, "apps");
    await mkdir(apps, { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ private: true, workspaces: ["apps/*"] })
    );
    await writeFile(path.join(root, "yarn.lock"), "# yarn\n");

    const code = await runCli(
      ["site", "--package-manager", "npm", "--yes", ...HERMETIC],
      { cwd: apps }
    );

    expect(code).toBe(1);
    expect(await readdir(apps)).toEqual([]);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain("yarn (its workspace's lockfile)");
  });

  it("a workspace root declaring yarn is refused --package-manager pnpm in a member, untouched", async () => {
    const root = path.join(dir, "repo");
    const app = path.join(root, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        private: true,
        workspaces: ["app"],
        packageManager: "yarn@4.9.2",
      })
    );
    await writeFile(
      path.join(root, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\n"
    );
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        name: "app",
        dependencies: {
          next: "^16.4.1",
          react: "^19.3.0",
          "react-dom": "^19.3.0",
        },
      })
    );
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");
    const before = (await readdir(app)).sort();

    const code = await runCli(
      [".", "--package-manager", "pnpm", "--yes", ...HERMETIC],
      { cwd: app }
    );

    expect(code).toBe(1);
    expect((await readdir(app)).sort()).toEqual(before);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain("yarn (its workspace's package.json)");
  });

  it("an app whose package.json declares pnpm is refused --package-manager yarn, untouched", async () => {
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    const manifest = JSON.stringify({
      name: "app",
      packageManager: "pnpm@10.18.0",
      dependencies: {
        next: "^16.4.1",
        react: "^19.3.0",
        "react-dom": "^19.3.0",
      },
    });
    await writeFile(path.join(app, "package.json"), manifest);
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");

    const code = await runCli(
      [".", "--package-manager", "yarn", "--yes", ...HERMETIC],
      { cwd: app }
    );

    expect(code).toBe(1);
    expect(await fakes.calls()).toEqual([]);
    expect(allOutput()).toContain("set up for pnpm");
  });
});
